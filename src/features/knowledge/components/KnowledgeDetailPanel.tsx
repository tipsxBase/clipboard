import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Link2,
  MessageSquarePlus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { useTimeAgo } from '@/hooks/useTimeAgo';
import type { KnowledgeBacklink, KnowledgeGroup, KnowledgeItem } from '@/types';
import {
  KnowledgeMarkdownEditor,
  type KnowledgeMarkdownEditorHandle,
} from './KnowledgeMarkdownEditor';

interface KnowledgeDetailPanelProps {
  item: KnowledgeItem | null;
  groups: KnowledgeGroup[];
  backlinks?: KnowledgeBacklink[];
  allTags?: string[];
  onRequestGroups?: () => void;
  onRequestTags?: () => void;
  onSave: (params: {
    id: number;
    title: string;
    summary?: string;
    content?: string;
    knowledge_group_id?: number;
    tags?: string[];
  }) => Promise<void>;
  onAddToChat?: () => void;
  onRequestTrash: (id: number) => void;
  onRestore: (id: number) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onNavigateToItem?: (item: number | KnowledgeItem) => void;
}

export function KnowledgeDetailPanel({
  item,
  groups,
  backlinks = [],
  allTags = [],
  onRequestGroups,
  onRequestTags,
  onSave,
  onAddToChat,
  onRequestTrash,
  onRestore,
  onDelete,
  onDirtyChange,
  onNavigateToItem,
}: KnowledgeDetailPanelProps) {
  const { t } = useTranslation();
  const { formatTimeAgo } = useTimeAgo();

  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [summaryStatus, setSummaryStatus] = useState<{ message: string; error?: boolean }>();
  const summaryRequest = useRef<symbol | null>(null);
  const summaryRevision = useRef(0);
  const [bodyDirty, setBodyDirty] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [showTagSuggestions, setShowTagSuggestions] = useState(false);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const [groupId, setGroupId] = useState<number | undefined>(undefined);
  const [metadataDirty, setMetadataDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showGroupDropdown, setShowGroupDropdown] = useState(false);
  const [showBacklinks, setShowBacklinks] = useState(false);
  const groupDropdownRef = useRef<HTMLDivElement>(null);
  const markdownEditorRef = useRef<KnowledgeMarkdownEditorHandle>(null);
  const metadataVersion = useRef(0);
  const saveInFlight = useRef(false);
  const persistedTitle = useRef(item?.title);

  const isDirty = metadataDirty || bodyDirty;
  const isArchived = item?.status === 'archived';
  // Use word_count from backend (updated on save); fallback to local estimate
  const wordCount =
    item?.word_count ?? (item?.content ?? '').trim().split(/\s+/).filter(Boolean).length;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // Sync state when item changes
  useEffect(() => {
    persistedTitle.current = item?.title;
    if (item) {
      setTitle(item.title);
      setSummary(item.summary ?? '');
      setTags(item.tags ?? []);
      setGroupId(item.knowledge_group_id);
    } else {
      setTitle('');
      setSummary('');
      setTags([]);
      setGroupId(undefined);
    }
    setShowDeleteConfirm(false);
    setBodyDirty(false);
    setMetadataDirty(false);
  }, [item?.id]);

  useEffect(() => {
    setGeneratingSummary(false);
    setSummaryStatus(undefined);
    return () => {
      summaryRequest.current = null;
    };
  }, [item?.id]);

  useEffect(() => {
    const oldTitle = persistedTitle.current;
    const nextTitle = item?.title;
    persistedTitle.current = nextTitle;
    if (oldTitle !== nextTitle && nextTitle !== undefined) {
      setTitle((current) => (current === oldTitle ? nextTitle : current));
    }
  }, [item?.title]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (groupDropdownRef.current && !groupDropdownRef.current.contains(e.target as Node)) {
        setShowGroupDropdown(false);
      }
    };
    if (showGroupDropdown) {
      document.addEventListener('mousedown', handleClick);
      return () => document.removeEventListener('mousedown', handleClick);
    }
  }, [showGroupDropdown]);

  const markDirty = () => {
    metadataVersion.current += 1;
    setMetadataDirty(true);
  };

  const generateSummary = async () => {
    if (!item || isArchived || summaryRequest.current) return;
    const editor = markdownEditorRef.current;
    const content = editor?.readForSave();
    if (content == null) {
      setSummaryStatus({ message: t('knowledge.editorNotReady'), error: true });
      return;
    }
    if (!content.trim()) {
      setSummaryStatus({ message: t('knowledge.summaryNeedsContent'), error: true });
      return;
    }
    const request = Symbol();
    const revision = summaryRevision.current;
    summaryRequest.current = request;
    setGeneratingSummary(true);
    setSummaryStatus(undefined);
    try {
      const generated = await invoke<string>('generate_knowledge_summary', { title, content });
      if (summaryRequest.current !== request) return;
      if (summaryRevision.current !== revision || editor?.readForSave() !== content) {
        setSummaryStatus({ message: t('knowledge.summaryDraftChanged') });
        return;
      }
      setSummary(generated);
      markDirty();
      setSummaryStatus({ message: t('knowledge.summaryGenerated') });
    } catch (error) {
      if (summaryRequest.current === request) {
        setSummaryStatus({
          message: t('knowledge.summaryGenerateFailed', { reason: String(error) }),
          error: true,
        });
      }
    } finally {
      if (summaryRequest.current === request) {
        summaryRequest.current = null;
        setGeneratingSummary(false);
      }
    }
  };

  const handleSave = useCallback(async () => {
    const editor = markdownEditorRef.current;
    if (!item || isArchived || !title.trim() || !editor || saveInFlight.current) return;
    const markdown = editor.readForSave();
    if (markdown === null || (!metadataDirty && markdown === (item.content ?? ''))) return;
    const savedMetadataVersion = metadataVersion.current;
    saveInFlight.current = true;
    setIsSaving(true);
    try {
      await onSave({
        id: item.id,
        title: title.trim(),
        summary: summary.trim(),
        content: markdown,
        knowledge_group_id: groupId,
        tags,
      });
      if (markdownEditorRef.current) {
        markdownEditorRef.current.confirmSaved(markdown);
        if (metadataVersion.current === savedMetadataVersion) setMetadataDirty(false);
      }
    } catch {
      // The page reports the error; leave the editor and dirty state intact for retry.
    } finally {
      saveInFlight.current = false;
      setIsSaving(false);
    }
  }, [item, isArchived, title, summary, metadataDirty, groupId, tags, onSave]);

  // Cmd+S to save
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleSave]);

  const handleRestore = async () => {
    if (!item) return;
    await onRestore(item.id);
  };

  const handleDelete = async () => {
    if (!item) return;
    await onDelete(item.id);
    setShowDeleteConfirm(false);
  };

  const selectedGroupName = groupId
    ? (groups.find((g) => g.id === groupId)?.name ?? t('knowledge.noGroup'))
    : t('knowledge.noGroup');

  if (!item) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center px-8 bg-[var(--bg-base)]">
        <div className="w-16 h-16 rounded-2xl bg-muted/20 flex items-center justify-center mb-4">
          <Sparkles className="w-8 h-8 text-muted-foreground/40" />
        </div>
        <p className="text-sm font-medium text-muted-foreground mb-1">
          {t('knowledge.noItemSelected')}
        </p>
        <p className="text-xs text-muted-foreground/60">{t('knowledge.selectGroupedDocument')}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Trash banner */}
      {isArchived && (
        <div className="flex items-center gap-2 px-5 py-2 bg-amber-500/10 border-b border-amber-500/20 text-xs text-amber-600 dark:text-amber-400 shrink-0">
          <Trash2 className="w-3.5 h-3.5 shrink-0" />
          {t('knowledge.trashView')}
        </div>
      )}

      {/* Header: title + compact properties */}
      <div className="shrink-0 px-6 pt-5 pb-0">
        {/* Title */}
        <input
          type="text"
          value={title}
          disabled={isArchived}
          onChange={(e) => {
            setTitle(e.target.value);
            markDirty();
          }}
          className={cn(
            'w-full text-2xl font-bold bg-transparent outline-none transition-colors border-b-2 pb-1 mb-3',
            isArchived
              ? 'text-muted-foreground cursor-default border-transparent'
              : 'text-foreground border-transparent focus:border-border'
          )}
          placeholder={t('knowledge.titlePlaceholder')}
        />

        {/* Properties block */}
        <div className="flex flex-col gap-1.5 pb-3">
          {/* Group + timestamps row */}
          <div className="flex items-center gap-4 text-xs text-muted-foreground flex-wrap">
            <div className="relative flex items-center gap-1" ref={groupDropdownRef}>
              <span className="text-muted-foreground/50 shrink-0">{t('knowledge.group')}:</span>
              <button
                type="button"
                disabled={isArchived}
                className={cn(
                  'flex items-center gap-0.5 transition-colors',
                  isArchived ? 'cursor-default' : 'hover:text-foreground'
                )}
                onClick={() => {
                  if (isArchived) return;
                  if (!showGroupDropdown) onRequestGroups?.();
                  setShowGroupDropdown(!showGroupDropdown);
                }}
              >
                <span>{selectedGroupName}</span>
                {!isArchived && <ChevronDown className="w-3 h-3" />}
              </button>
              {showGroupDropdown && (
                <div className="absolute top-full left-0 mt-1 z-50 bg-popover border border-border rounded-lg shadow-lg py-1 min-w-36 max-h-48 overflow-y-auto">
                  {groups.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      className="w-full flex items-center px-3 py-1.5 text-xs hover:bg-accent text-foreground"
                      onClick={() => {
                        setGroupId(g.id);
                        setShowGroupDropdown(false);
                        markDirty();
                      }}
                    >
                      {g.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <span>{t('knowledge.createdAt', { time: formatTimeAgo(item.created_at) })}</span>
            <span>{t('knowledge.savedAt', { time: formatTimeAgo(item.updated_at) })}</span>
            {item.source_clipboard_id != null && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-blue-500/10 text-blue-500 border border-blue-500/20">
                {t('knowledge.sourceClipboard')}
              </span>
            )}
          </div>

          {/* Tags row */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs text-muted-foreground/50 shrink-0">
              {t('knowledge.tags')}:
            </span>
            {tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20"
              >
                {tag}
                {!isArchived && (
                  <button
                    type="button"
                    onClick={() => {
                      setTags(tags.filter((t) => t !== tag));
                      markDirty();
                    }}
                    className="hover:text-destructive transition-colors"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </span>
            ))}
            {!isArchived && (
              <div className="relative">
                <input
                  ref={tagInputRef}
                  type="text"
                  value={tagInput}
                  onChange={(e) => {
                    setTagInput(e.target.value);
                    setShowTagSuggestions(e.target.value.trim().length > 0);
                  }}
                  onFocus={() => {
                    onRequestTags?.();
                    if (tagInput.trim()) setShowTagSuggestions(true);
                  }}
                  onBlur={() => {
                    setTimeout(() => setShowTagSuggestions(false), 150);
                  }}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ',') && tagInput.trim()) {
                      e.preventDefault();
                      const newTag = tagInput.trim().replace(/,+$/, '');
                      if (newTag && !tags.includes(newTag)) {
                        setTags([...tags, newTag]);
                        markDirty();
                      }
                      setTagInput('');
                      setShowTagSuggestions(false);
                    } else if (e.key === 'Backspace' && !tagInput && tags.length > 0) {
                      setTags(tags.slice(0, -1));
                      markDirty();
                    } else if (e.key === 'Escape') {
                      setShowTagSuggestions(false);
                    }
                  }}
                  placeholder={t('knowledge.addTag')}
                  className="text-xs bg-transparent outline-none text-muted-foreground placeholder:text-muted-foreground/40 min-w-20 max-w-32"
                />
                {showTagSuggestions &&
                  (() => {
                    const filtered = allTags.filter(
                      (t) => t.toLowerCase().includes(tagInput.toLowerCase()) && !tags.includes(t)
                    );
                    if (filtered.length === 0) return null;
                    return (
                      <div className="absolute top-full left-0 mt-1 z-50 bg-popover border border-border rounded-lg shadow-lg py-1 min-w-28 max-h-36 overflow-y-auto">
                        {filtered.map((suggestion) => (
                          <button
                            key={suggestion}
                            type="button"
                            className="w-full flex items-center px-2.5 py-1 text-xs hover:bg-accent text-foreground text-left"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              if (!tags.includes(suggestion)) {
                                setTags([...tags, suggestion]);
                                markDirty();
                              }
                              setTagInput('');
                              setShowTagSuggestions(false);
                              tagInputRef.current?.focus();
                            }}
                          >
                            {suggestion}
                          </button>
                        ))}
                      </div>
                    );
                  })()}
              </div>
            )}
          </div>

          {/* Summary row */}
          <div className="flex items-start gap-1.5">
            <span className="text-xs text-muted-foreground/50 shrink-0 pt-px">
              {t('knowledge.summaryLabel')}:
            </span>
            <textarea
              value={summary}
              aria-label={t('knowledge.summaryLabel')}
              disabled={isArchived}
              onChange={(e) => {
                summaryRevision.current += 1;
                setSummaryStatus(undefined);
                setSummary(e.target.value);
                markDirty();
              }}
              rows={2}
              className={cn(
                'flex-1 text-xs bg-transparent outline-none resize-none transition-colors leading-relaxed pt-0',
                isArchived
                  ? 'text-muted-foreground cursor-default'
                  : 'text-muted-foreground placeholder:text-muted-foreground/40 focus:text-foreground'
              )}
              placeholder={t('knowledge.summaryPlaceholder')}
            />
            {!isArchived && (
              <button
                type="button"
                aria-label={t('knowledge.generateSummary')}
                aria-busy={generatingSummary}
                title={t('knowledge.generateSummaryHint')}
                disabled={generatingSummary}
                onClick={() => void generateSummary()}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-60"
              >
                <Sparkles aria-hidden="true" className="size-3.5" />
                {t(generatingSummary ? 'knowledge.generatingSummary' : 'knowledge.generateSummary')}
              </button>
            )}
          </div>
          {summaryStatus && (
            <p
              role={summaryStatus.error ? 'alert' : 'status'}
              className={cn(
                'text-xs',
                summaryStatus.error ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {summaryStatus.message}
            </p>
          )}
        </div>
      </div>

      {/* Divider between properties and editor */}
      <div className="shrink-0 border-t border-border/50" />

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <KnowledgeMarkdownEditor
          key={item.id}
          ref={markdownEditorRef}
          initialMarkdown={item.content ?? ''}
          editable={!isArchived}
          onDirtyChange={setBodyDirty}
          onSaveShortcut={handleSave}
          onNavigateToItem={onNavigateToItem}
        />
      </div>

      {/* Backlinks — collapsible strip above status bar */}
      {backlinks.length > 0 && (
        <div className="shrink-0 border-t border-border/40 px-5 py-2">
          <button
            type="button"
            className="flex items-center gap-1.5 text-xs font-medium text-foreground/80 hover:text-foreground transition-colors"
            onClick={() => setShowBacklinks(!showBacklinks)}
          >
            <Link2 className="w-3.5 h-3.5 text-emerald-500" />
            {t('knowledge.backlinks')} ({backlinks.length})
            <ChevronDown
              className={cn(
                'w-3 h-3 ml-0.5 transition-transform',
                showBacklinks ? 'rotate-180' : ''
              )}
            />
          </button>
          {showBacklinks && (
            <div className="flex flex-col gap-1 mt-2">
              {backlinks.map((bl) => (
                <button
                  key={bl.id}
                  type="button"
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs bg-muted/20 hover:bg-muted/40 text-left transition-colors"
                  onClick={() => onNavigateToItem?.(bl.id)}
                >
                  <Link2 className="w-3 h-3 text-emerald-500 shrink-0" />
                  <span className="text-foreground">{bl.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Bottom action bar */}
      <div className="flex items-center justify-between px-5 py-2 border-t border-border/40 shrink-0 bg-[var(--bg-base)]">
        {/* Left: word count + status */}
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span>
            {t('knowledge.words')}: {wordCount}
          </span>
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                'w-1.5 h-1.5 rounded-full shrink-0',
                isDirty ? 'bg-amber-400' : 'bg-green-500'
              )}
            />
            <span>{isDirty ? t('knowledge.unsaved') : t('knowledge.saved')}</span>
          </div>
        </div>

        {/* Right: action buttons */}
        <div className="flex items-center gap-1.5">
          {!isArchived && onAddToChat && (
            <button
              type="button"
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              disabled={isDirty || isSaving}
              onClick={onAddToChat}
            >
              <MessageSquarePlus className="size-3.5" aria-hidden="true" />
              {t('chat.addSource')}
            </button>
          )}
          {isArchived ? (
            <>
              <button
                type="button"
                className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition-colors bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20"
                onClick={handleRestore}
              >
                <RotateCcw className="w-3 h-3" />
                <span>{t('knowledge.restore')}</span>
              </button>
              <button
                type="button"
                className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs transition-colors text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                disabled={isSaving}
                onClick={() => setShowDeleteConfirm(true)}
              >
                <Trash2 className="w-3 h-3" />
                <span>{t('knowledge.permanentDelete')}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs transition-colors text-muted-foreground hover:text-destructive hover:bg-destructive/10"
              disabled={isSaving}
              onClick={() => onRequestTrash(item.id)}
            >
              <Trash2 className="w-3 h-3" />
              <span>{t('knowledge.moveToTrash')}</span>
            </button>
          )}
          {!isArchived && (
            <button
              type="button"
              disabled={isSaving || !title.trim() || !isDirty}
              className={cn(
                'flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors',
                isDirty && title.trim()
                  ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                  : 'bg-muted/50 text-muted-foreground cursor-default'
              )}
              onClick={handleSave}
            >
              <Save className="w-3 h-3" />
              {isSaving ? '...' : t('knowledge.save')}
            </button>
          )}
        </div>
      </div>

      {/* Confirm overlays */}
      {showDeleteConfirm && (
        <div className="absolute inset-x-0 bottom-0 p-4 bg-background/95 backdrop-blur-sm z-50">
          <div className="flex items-center gap-3 p-3 bg-destructive/10 rounded-xl border border-destructive/20">
            <AlertTriangle className="w-4 h-4 text-destructive shrink-0" />
            <span className="text-sm text-destructive flex-1">{t('knowledge.deleteConfirm')}</span>
            <button
              type="button"
              className="text-sm text-destructive font-medium hover:underline px-2"
              onClick={handleDelete}
            >
              {t('knowledge.permanentDelete')}
            </button>
            <button
              type="button"
              className="text-sm text-muted-foreground hover:underline px-2"
              onClick={() => setShowDeleteConfirm(false)}
            >
              {t('rules.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default KnowledgeDetailPanel;

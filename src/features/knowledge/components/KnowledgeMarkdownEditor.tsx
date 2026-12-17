import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { JSONContent } from '@tiptap/core';
import { MarkdownOutline } from '../source-editor/markdown/MarkdownOutline';
import { MilkDocument } from '../source-editor/milko/MilkDocument';
import type { MilkSession } from '../source-editor/milko/frame';
import type { Preferences } from '../source-editor/milko/preferences';
import { Code, Pencil, PenTool, ListTree } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import type { KnowledgeItem } from '@/types';
import { createMarkdownCodec } from '../source-editor/markdown/createMarkdownExtensions';
import {
  enterRichMode,
  openMarkdownDraft,
  type RichSession,
} from '../source-editor/markdown/draftMode';
import type { RichSnapshotReader } from '../source-editor/markdown/draftSnapshot';
import {
  readKnowledgeMarkdown,
  type BlockedKnowledgeSave,
  type KnowledgeMarkdownRead,
} from '../source-editor/markdown/knowledgeSave';
import { RichDocument } from '../source-editor/markdown/RichDocument';
import { SourceDocument } from '../source-editor/markdown/SourceDocument';
import './knowledge-markdown-editor.css';

export interface KnowledgeMarkdownEditorHandle {
  readForSave: () => string | null;
  confirmSaved: (markdown: string) => void;
}

interface Props {
  initialMarkdown: string;
  editable: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaveShortcut?: () => void;
  onNavigateToItem?: (item: KnowledgeItem) => void;
  ref: Ref<KnowledgeMarkdownEditorHandle>;
}

type PaneContent =
  | { mode: 'rich'; document: JSONContent }
  | { mode: 'source' | 'milk'; markdown: string };
type Pane = PaneContent & { revision: number };

export function KnowledgeMarkdownEditor({
  initialMarkdown,
  editable,
  onDirtyChange: reportDirty,
  onSaveShortcut,
  onNavigateToItem,
  ref,
}: Props) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const outlineButton = useRef<HTMLButtonElement>(null);
  const [outline, setOutline] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const milk = useRef<MilkSession | null>(null);
  const preferences = useRef<Preferences | undefined>(undefined);
  const recovery = useRef<BlockedKnowledgeSave | null>(null);
  const [dirty, onDirtyChange] = useState(false);
  const [codec] = useState(createMarkdownCodec);
  const [initial] = useState(() => openMarkdownDraft(initialMarkdown, codec));
  const session = useRef<RichSession | null>(initial.mode === 'rich' ? initial : null);
  const loadedRichSource = useRef(initial.mode === 'rich' ? initial.original : null);
  const richGetter = useRef<RichSnapshotReader | null>(null);
  const sourceGetter = useRef<(() => string | null) | null>(null);
  const saved = useRef(initialMarkdown);
  const lookup = useRef(0);
  const [pane, setPane] = useState<Pane>(
    initial.mode === 'rich'
      ? { mode: 'rich', document: initial.document, revision: 0 }
      : { mode: 'source', markdown: initialMarkdown, revision: 0 }
  );
  const [notice, setNotice] = useState(initial.mode === 'source' ? initial.reason : undefined);
  const [blocked, setBlocked] = useState<BlockedKnowledgeSave | null>(null);
  useEffect(() => {
    reportDirty(dirty || drawing || !!blocked);
  }, [dirty, drawing, blocked, reportDirty]);
  const [candidate, setCandidate] = useState<string | null>(null);

  const registerRich = useCallback((getter: RichSnapshotReader | null) => {
    richGetter.current = getter;
  }, []);
  const registerSource = useCallback((getter: (() => string | null) | null) => {
    sourceGetter.current = getter;
  }, []);

  const readDraft = useCallback((): KnowledgeMarkdownRead => {
    if (session.current) {
      const current = session.current;
      const baseline =
        current.original === loadedRichSource.current ? current.canonical : undefined;
      return readKnowledgeMarkdown(codec, current, richGetter.current?.(baseline) ?? null);
    }
    if (pane.mode === 'milk') {
      const markdown = milk.current?.read();
      return markdown != null ? { markdown } : { unavailable: true };
    }
    const markdown = sourceGetter.current?.();
    return markdown != null ? { markdown } : { unavailable: true };
  }, [codec, pane.mode]);

  const refreshDirty = useCallback(() => {
    const result = readDraft();
    if ('markdown' in result) {
      setBlocked(recovery.current);
      onDirtyChange(result.markdown !== saved.current);
    } else if ('blocked' in result) {
      setBlocked(result.blocked);
      onDirtyChange(true);
    }
  }, [onDirtyChange, readDraft]);

  const onRichChange = useCallback(() => {
    setBlocked(recovery.current);
    onDirtyChange(true);
  }, [onDirtyChange]);
  const onSourceEdit = useCallback(
    (markdown: string) => {
      if (!session.current) onDirtyChange(markdown !== saved.current);
    },
    [onDirtyChange]
  );

  const readChecked = () => {
    const result = readDraft();
    if ('markdown' in result) {
      setBlocked(recovery.current);
      onDirtyChange(result.markdown !== saved.current);
      return result.markdown;
    }
    if ('blocked' in result) setBlocked(result.blocked);
    else setNotice(t('knowledge.editorNotReady'));
    return null;
  };

  useImperativeHandle(ref, () => ({
    readForSave() {
      if (candidate !== null) {
        setNotice(t('knowledge.editorResolveCandidate'));
        return null;
      }
      // A failed MilkO merge retains the last verified body for mode changes.
      // Saving still requires an explicit choice, including a failure during flush.
      const markdown = readChecked();
      return recovery.current ? null : markdown;
    },
    confirmSaved(markdown) {
      saved.current = markdown;
      // Rebase to the bytes acknowledged by the backend, not a newer in-flight edit.
      if (session.current) {
        const result = enterRichMode(markdown, codec);
        if (result.mode === 'rich') session.current = result;
      }
      setNotice(undefined);
      refreshDirty();
    },
  }));

  const open = (next: PaneContent) => {
    setNotice(undefined);
    setBlocked(recovery.current);
    setPane((old) => ({ ...next, revision: old.revision + 1 }));
  };

  const switchMode = (mode: Pane['mode']) => {
    if (pane.mode === mode || candidate !== null || drawing) return;
    const markdown = readChecked();
    if (markdown === null) return;
    if (mode === 'rich') {
      const result = enterRichMode(markdown, codec);
      if (result.mode === 'source') {
        setNotice(result.reason);
        return;
      }
      session.current = result;
      loadedRichSource.current = result.original;
      open({ mode: 'rich', document: result.document });
    } else {
      session.current = null;
      open({ mode, markdown });
    }
  };

  const inspectCandidate = () => {
    const result = readDraft();
    if ('blocked' in result) setCandidate(result.blocked.candidate);
    else if ('markdown' in result && recovery.current) {
      // Inspecting the recovery draft mounts a separate Monaco model.
      if (pane.mode === 'source') setPane({ ...pane, markdown: result.markdown });
      setCandidate(recovery.current.candidate);
    } else refreshDirty();
  };

  const adoptCandidate = () => {
    const markdown = sourceGetter.current?.();
    if (markdown == null) return;
    session.current = null;
    setCandidate(null);
    if (blocked === recovery.current) recovery.current = null;
    open({ mode: 'source', markdown });
    onDirtyChange(markdown !== saved.current);
  };

  useEffect(
    () => () => {
      lookup.current += 1;
    },
    []
  );
  const openWikiLink = useCallback(
    async (target: string) => {
      if (!onNavigateToItem) return;
      const request = ++lookup.current;
      try {
        const items = await invoke<KnowledgeItem[]>('list_knowledge_items', {
          query: target,
        });
        if (request !== lookup.current) return;
        const matches = items.filter(
          (item) => item.status === 'active' && item.title.trim() === target.trim()
        );
        if (matches.length === 1) onNavigateToItem(matches[0]);
        else
          setNotice(
            t(matches.length ? 'knowledge.wikiLinkAmbiguous' : 'knowledge.wikiLinkMissing')
          );
      } catch {
        if (request === lookup.current) setNotice(t('knowledge.wikiLinkFailed'));
      }
    },
    [onNavigateToItem, t]
  );

  const sourceMarkdown = candidate ?? (pane.mode === 'source' ? pane.markdown : null);
  const richVisible = pane.mode === 'rich' && candidate === null;
  const richModeLabel = t('knowledge.modeRich');
  const sourceModeLabel = t('knowledge.modeRaw');
  const modeControls = (
    <>
      {richVisible && (
        <Button
          type="button"
          ref={outlineButton}
          variant={outline ? 'secondary' : 'ghost'}
          size="icon-sm"
          title={t('knowledge.outline')}
          aria-label={t('knowledge.outline')}
          aria-expanded={outline}
          onClick={() => setOutline((value) => !value)}
        >
          <ListTree aria-hidden="true" />
        </Button>
      )}
      <TooltipProvider delayDuration={250}>
        <div
          className="knowledge-markdown-mode"
          role="group"
          aria-label={t('knowledge.editorMode')}
        >
          {(
            [
              ['milk', 'MilkO Markdown', PenTool],
              ['source', sourceModeLabel, Code],
              ['rich', richModeLabel, Pencil],
            ] as const
          ).map(([mode, label, Icon]) => {
            const pressed = candidate !== null ? mode === 'source' : mode === pane.mode;
            return (
              <Tooltip key={mode}>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant={pressed ? 'secondary' : 'ghost'}
                    aria-label={label}
                    title={drawing && mode !== 'rich' ? '请先完成或取消当前绘图' : label}
                    aria-pressed={pressed}
                    disabled={candidate !== null || (drawing && mode !== 'rich')}
                    onClick={() => switchMode(mode)}
                  >
                    <Icon aria-hidden="true" className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {label}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </TooltipProvider>
    </>
  );
  return (
    <section className="knowledge-markdown-editor" aria-label={t('knowledge.editorBody')}>
      <div ref={host} className="knowledge-markdown-main">
        {!richVisible && <div className="clipo-document-tools">{modeControls}</div>}
        {notice && (
          <p className="clipo-editor-notice" role="status">
            {notice}
          </p>
        )}
        {blocked && candidate === null && (
          <div className="clipo-editor-notice">
            <p role="status">
              {blocked === recovery.current &&
              blocked.reason.startsWith('The rich-text change would rewrite Markdown outside')
                ? t('knowledge.editorMilkRecovery')
                : blocked.reason}{' '}
              {t('knowledge.editorOriginalKept')}
            </p>
            <Button size="sm" variant="outline" onClick={inspectCandidate}>
              {t('knowledge.editorInspectCandidate')}
            </Button>
            {blocked === recovery.current && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  recovery.current = null;
                  setBlocked(null);
                  refreshDirty();
                }}
              >
                保留当前正文并放弃候选
              </Button>
            )}
          </div>
        )}
        {candidate !== null && (
          <div className="clipo-editor-notice">
            <p>{t('knowledge.editorCandidateUnsaved')}</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setCandidate(null);
                setNotice(undefined);
              }}
            >
              {pane.mode === 'milk'
                ? '返回 MilkO'
                : pane.mode === 'source'
                  ? sourceModeLabel
                  : t('knowledge.editorBackToRich')}
            </Button>
            <Button size="sm" variant="ghost" onClick={adoptCandidate}>
              {t('knowledge.editorAdoptCandidate')}
            </Button>
          </div>
        )}
        {pane.mode === 'rich' && (
          <div className="knowledge-markdown-rich-pane" hidden={candidate !== null}>
            <RichDocument
              key={pane.revision}
              initialDocument={pane.document}
              codec={codec}
              editable={editable}
              modeControls={richVisible ? modeControls : undefined}
              onChange={onRichChange}
              onDrawingChange={setDrawing}
              onNotice={setNotice}
              onOpenWikiLink={openWikiLink}
              registerFlush={registerRich}
            />
          </div>
        )}
        {pane.mode === 'milk' && (
          <div className="milk-pane" hidden={candidate !== null}>
            <MilkDocument
              key={pane.revision}
              markdown={pane.markdown}
              editable={editable}
              preferences={preferences}
              onLinkError={setNotice}
              save={onSaveShortcut}
              register={(value) => {
                milk.current = value;
                if (value) setNotice(undefined);
              }}
              pending={() => onDirtyChange(true)}
              change={(markdown) => onDirtyChange(!!recovery.current || markdown !== saved.current)}
              recover={(value, reason) => {
                recovery.current = { status: 'blocked', candidate: value, reason };
                setBlocked(recovery.current);
                onDirtyChange(true);
              }}
              failed={(markdown) => {
                open({ mode: 'source', markdown });
                setNotice('MilkO 加载失败，已保留原文并切换到源码。');
              }}
            />
          </div>
        )}
        {sourceMarkdown !== null && (
          <div className="knowledge-markdown-scroll">
            <SourceDocument
              key={candidate !== null ? 'candidate' : pane.revision}
              initialMarkdown={sourceMarkdown}
              editable={editable}
              onEdit={onSourceEdit}
              onPasteNotice={setNotice}
              registerFlush={registerSource}
            />
          </div>
        )}
      </div>
      <MarkdownOutline
        host={host}
        visible={richVisible && outline}
        close={() => {
          setOutline(false);
          outlineButton.current?.focus();
        }}
      />
    </section>
  );
}

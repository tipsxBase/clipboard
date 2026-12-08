import { useCallback, useState, useEffect, useRef } from 'react';
import { useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { Power, ArrowUpDown, MessageSquarePlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useToast } from '@/hooks/useToast';
import { parseSourceId, type StagedChatSource } from '@/features/chat/chatSources';
import { useChatSources } from '@/features/chat/useChatSources';
import type { ClipboardItem } from '@/types';
import { useClipboard } from '@/hooks/useClipboard';
import type { WorkspaceOutletContext } from '@/components/root-layout/workspaceContext';
import { useUpdater } from '@/hooks/useUpdater';
import { useRules } from '@/hooks/useRules';
import { useClipboardToKnowledgeStore } from '@/stores/clipboardToKnowledgeStore';
import { ClipboardList } from '../components/ClipboardList';
import { ClipboardListHeader } from '../components/ClipboardListHeader';
import { ClipboardSidebar } from '../components/ClipboardSidebar';
import { CollectionSelectorModal } from '../components/CollectionSelectorModal';
import { ItemEditorDialog } from '@/components/ItemEditorDialog';
import { PreviewModal } from '../components/PreviewModal';
import { isClipboardHistoryShortcut } from '../clipboardKeyboard';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

export function ClipboardPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const sourceId = parseSourceId(params.get('clipboard'));
  const { showToast } = useToast();

  // 直接调用 hooks
  const clipboard = useClipboard();
  const { settings, sidebarCollapsed } = useOutletContext<WorkspaceOutletContext>();
  const updater = useUpdater();
  const rules = useRules();

  // 跨路由通信 store
  const { setPendingContent } = useClipboardToKnowledgeStore();

  // 本地状态 - 内部管理
  const [menuOpenIds, setMenuOpenIds] = useState<Set<number>>(new Set());

  // 编辑器对话框状态
  const [editingItem, setEditingItem] = useState<ClipboardItem | null>(null);
  const [editNoteOnly, setEditNoteOnly] = useState(false);
  const [showItemEditor, setShowItemEditor] = useState(false);

  // 收藏集选择器状态
  const [itemToAddToCollection, setItemToAddToCollection] = useState<ClipboardItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null);
  const [deleteStatus, setDeleteStatus] = useState<'ready' | 'pending' | 'failed'>('ready');
  const deletePending = useRef(false);

  // Refs for tracking and keyboard handler
  const lastFocusRefreshAtRef = useRef(0);
  const FOCUS_REFRESH_THROTTLE_MS = 600;
  const clipboardRef = useRef(clipboard);
  const searchRef = useRef<HTMLInputElement>(null);
  const settingsRef = useRef(settings);

  // Keep refs updated
  useEffect(() => {
    clipboardRef.current = clipboard;
  }, [clipboard]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const { setPreviewItem } = clipboard;
  useEffect(() => {
    if (sourceId === null) return;
    let active = true;
    void invoke<ClipboardItem | null>('get_item_by_id', { id: sourceId }).then(
      (item) => {
        if (!active) return;
        if (item?.kind === 'text' && !item.is_sensitive) setPreviewItem(item);
        else showToast(t('chat.sourceUnavailable'));
      },
      () => {
        if (active) showToast(t('chat.sourceUnavailable'));
      }
    );
    return () => {
      active = false;
    };
  }, [setPreviewItem, showToast, sourceId, t]);

  // 编辑器操作
  const handleOpenEditor = useCallback((item: ClipboardItem | null, noteOnly = false) => {
    setEditingItem(item);
    setEditNoteOnly(noteOnly);
    setShowItemEditor(true);
  }, []);

  const handleCloseEditor = useCallback(() => {
    setShowItemEditor(false);
    setEditingItem(null);
    setEditNoteOnly(false);
  }, []);

  const handleSaveEditor = useCallback(
    async (data: {
      content: string;
      dataType: string;
      note?: string;
      id?: number;
      html_content?: string;
    }) => {
      if (editingItem?.id) {
        await clipboard.updateItemContent(
          editingItem.id,
          data.content,
          data.dataType,
          data.note,
          data.html_content
        );
      } else {
        await clipboard.addSnippet(data.content, data.note);
      }
    },
    [clipboard, editingItem?.id]
  );

  // ============================================
  // 生命周期监听
  // ============================================
  useEffect(() => {
    let clipboardUnlisten: (() => void) | null = null;
    let focusUnlisten: (() => void) | null = null;
    let mounted = true;

    const setup = async () => {
      // Load initial data
      await clipboard.loadCollections();
      await clipboard.loadHistory(true);

      if (!mounted) return;

      // Setup clipboard-update listener
      const unsubscribeClipboard = await clipboard.setupClipboardListeners();
      if (!mounted) {
        unsubscribeClipboard();
        return;
      }
      clipboardUnlisten = unsubscribeClipboard;

      // Focus refresh throttling
      const unsubscribeFocus = await listen('tauri://focus', () => {
        const now = Date.now();
        if (now - lastFocusRefreshAtRef.current < FOCUS_REFRESH_THROTTLE_MS) return;
        lastFocusRefreshAtRef.current = now;
        const current = clipboardRef.current;
        void current.loadCollections();
        void current.loadHistory(true, { preserveExisting: true });
      });
      if (mounted) focusUnlisten = unsubscribeFocus;
      else unsubscribeFocus();
    };

    void setup().catch(console.error);

    return () => {
      mounted = false;
      clipboardUnlisten?.();
      focusUnlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ============================================
  // 键盘导航
  // ============================================
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        !e.defaultPrevented &&
        !e.isComposing &&
        !e.altKey &&
        !e.shiftKey &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'f'
      ) {
        if (!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) {
          e.preventDefault();
          searchRef.current?.focus();
          searchRef.current?.select();
        }
        return;
      }
      if (!isClipboardHistoryShortcut(e)) return;

      const clip = clipboardRef.current;
      const sett = settingsRef.current;
      const len = clip.filteredHistory.length;
      if (len === 0 && e.key !== 'Escape') return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        clip.setSelectedIndex(Math.min(clip.selectedIndex + 1, len - 1));
        clip.scrollToSelected();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        clip.setSelectedIndex(Math.max(clip.selectedIndex - 1, 0));
        clip.scrollToSelected();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (clip.selectedIds.length > 0) {
          clip.pasteStack();
        } else if (clip.filteredHistory[clip.selectedIndex]) {
          clip.pasteItem(clip.filteredHistory[clip.selectedIndex], false);
        }
      } else if (e.key === ' ') {
        e.preventDefault();
        if (clip.previewItem) clip.setPreviewItem(null);
        else if (clip.filteredHistory[clip.selectedIndex])
          clip.setPreviewItem(clip.filteredHistory[clip.selectedIndex]);
      } else if (e.key === 'Escape') {
        if (clip.previewItem) clip.setPreviewItem(null);
        else if (sett.showSettings) sett.setShowSettings(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // ============================================
  // 其他回调
  // ============================================
  const handleItemClick = useCallback(
    (item: ClipboardItem, e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey) {
        clipboard.toggleSelection(item);
      } else {
        clipboard.pasteItem(item, false);
      }
    },
    [clipboard]
  );

  const handleScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const target = e.currentTarget;
      const nearBottom = target.scrollHeight - target.scrollTop - target.clientHeight < 100;
      if (nearBottom && !clipboard.isLoading) clipboard.loadMore();
    },
    [clipboard]
  );

  const handleMenuOpen = useCallback((id: number, isOpen: boolean) => {
    setMenuOpenIds((prev) => {
      const next = new Set(prev);
      if (isOpen) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const handleItemActionDone = useCallback(async () => {
    await clipboard.loadCollections();
    await clipboard.loadHistory(true);
    await rules.loadRules();
  }, [clipboard, rules]);

  // 收藏集操作
  const handleAddToCollection = useCallback((item: ClipboardItem) => {
    setItemToAddToCollection(item);
  }, []);

  const handleSelectCollection = useCallback(
    async (collectionId: number) => {
      if (itemToAddToCollection?.id) {
        await clipboard.setItemCollection(itemToAddToCollection.id, collectionId);
        setItemToAddToCollection(null);
        await handleItemActionDone();
      }
    },
    [clipboard, handleItemActionDone, itemToAddToCollection?.id]
  );

  const handleRemoveFromCollection = useCallback(async () => {
    if (itemToAddToCollection?.id) {
      await clipboard.setItemCollection(itemToAddToCollection.id, null);
      setItemToAddToCollection(null);
      await handleItemActionDone();
    }
  }, [clipboard, handleItemActionDone, itemToAddToCollection?.id]);

  const handleSaveToKnowledge = useCallback(
    (item: ClipboardItem) => {
      setPendingContent(item.content ?? '');
      navigate('/knowledge');
    },
    [setPendingContent, navigate]
  );

  const selected = clipboard.selectedIds.flatMap((id) =>
    clipboard.history.filter((item) => item.id === id && item.kind === 'text' && !item.is_sensitive)
  );
  const addToChat = (items: ClipboardItem[]) => {
    const sources: StagedChatSource[] = [];
    for (const item of items) {
      if (item.id && item.kind === 'text' && !item.is_sensitive) {
        sources.push({
          kind: 'clipboard',
          id: item.id,
          title: item.note?.trim() || item.content?.slice(0, 80),
        });
      }
    }
    if (!sources.length) return;
    if (useChatSources.getState().add(sources)) void navigate('/chat');
    else showToast(t('chat.sourceLimit'));
  };

  return (
    <>
      <div className="flex h-full min-h-0">
        <ClipboardSidebar
          clipboard={clipboard}
          isPaused={settings.isPaused}
          onTogglePause={settings.togglePause}
          collapsed={sidebarCollapsed}
        />
        <div className="workspace-content flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <ClipboardListHeader
            clipboard={clipboard}
            searchRef={searchRef}
            onNewSnippet={() => handleOpenEditor(null)}
            clearPinned={!!settings.config.clear_pinned_on_clear}
            clearCollected={!!settings.config.clear_collected_on_clear}
            showPaused={sidebarCollapsed && settings.isPaused}
            onResume={settings.togglePause}
          />
          {/* Clipboard List */}
          <div className="flex-1 flex overflow-hidden">
            <ClipboardList
              items={clipboard.filteredHistory}
              selectedIndex={clipboard.selectedIndex}
              compactMode={settings.config.compact_mode}
              searchQuery={clipboard.searchQuery}
              searchRegex={clipboard.searchRegex}
              searchCaseSensitive={clipboard.searchCaseSensitive}
              collections={clipboard.collections}
              currentCollectionView={clipboard.currentCollectionView}
              onItemClick={handleItemClick}
              onItemMouseEnter={clipboard.setSelectedIndex}
              onTogglePin={clipboard.togglePin}
              onToggleSnippet={clipboard.toggleSnippet}
              onToggleSensitive={clipboard.toggleSensitive}
              onPreview={clipboard.setPreviewItem}
              onDelete={(id) => {
                setDeleteStatus('ready');
                setDeleteTarget(id);
              }}
              onEdit={(item) => handleOpenEditor(item)}
              onEditNote={(item) => handleOpenEditor(item, true)}
              onAddToCollection={handleAddToCollection}
              onMenuOpen={handleMenuOpen}
              menuOpenIds={menuOpenIds}
              onActionDone={handleItemActionDone}
              onScroll={handleScroll}
              isLoading={clipboard.isLoading}
              onSaveToKnowledge={handleSaveToKnowledge}
              onAddToChat={(item) => addToChat([item])}
            />
          </div>

          {/* Footer */}
          <div className="px-3 py-1.5 bg-card border-t border-border flex justify-between items-center text-[10px] text-muted-foreground font-medium">
            <div className="flex items-center gap-2">
              {selected.length > 0 && (
                <button
                  type="button"
                  className="flex items-center gap-1 text-primary hover:underline"
                  onClick={() => addToChat(selected)}
                >
                  <MessageSquarePlus className="size-3.5" aria-hidden="true" />
                  {t('chat.addSelectedSources')} ({selected.length})
                </button>
              )}
              <span>
                <span className="bg-muted px-1 rounded">↑↓</span> {t('actions.navigate')}
              </span>
              <span>
                <span className="bg-muted px-1 rounded">↵</span> {t('actions.paste')}
              </span>
              <span>
                <span className="bg-muted px-1 rounded">Space</span> {t('actions.preview')}
              </span>
            </div>

            <div className="flex items-center gap-1">
              {updater.isReadyToRestart && (
                <button
                  onClick={() => updater.openUpdateDialog()}
                  className="flex items-center gap-1 px-1.5 rounded-full bg-orange-500/10 text-orange-600 hover:bg-orange-500/20 transition-colors cursor-pointer animate-pulse"
                >
                  <Power className="w-3 h-3" />
                  <span>{t('updater.restartRequired')}</span>
                </button>
              )}
              {updater.updateInfo && !updater.isReadyToRestart && (
                <button
                  onClick={() => updater.openUpdateDialog()}
                  className="flex items-center gap-1 px-1.5 rounded-full bg-green-500/10 text-green-600 hover:bg-green-500/20 transition-colors cursor-pointer"
                >
                  <span>v{updater.updateInfo.current_version}</span>
                  <ArrowUpDown className="w-3 h-3" />
                </button>
              )}
              {!updater.updateInfo && <span className="opacity-60">v{updater.currentVersion}</span>}
            </div>

            <div className="flex items-center gap-1">
              <span>{settings.config.shortcut}</span>
            </div>
          </div>
        </div>
      </div>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deletePending.current) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteDialog.title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteDialog.description')}</AlertDialogDescription>
          </AlertDialogHeader>
          {deleteStatus === 'failed' && (
            <p role="alert" className="text-sm text-destructive">
              {t('deleteDialog.failed')}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteStatus === 'pending'}>
              {t('deleteDialog.cancelText')}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteStatus === 'pending'}
              onClick={async (event) => {
                event.preventDefault();
                if (deleteTarget === null || deletePending.current) return;
                deletePending.current = true;
                setDeleteStatus('pending');
                try {
                  if (await clipboard.deleteItem(deleteTarget)) {
                    setDeleteStatus('ready');
                    setDeleteTarget(null);
                  } else {
                    setDeleteStatus('failed');
                  }
                } finally {
                  deletePending.current = false;
                }
              }}
            >
              {t('actions.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Preview Modal */}
      <PreviewModal
        previewItem={clipboard.previewItem}
        previewContent={clipboard.previewContent}
        onClose={() => clipboard.setPreviewItem(null)}
        onPaste={(item) => clipboard.pasteItem(item, false)}
        onOcr={clipboard.ocrImage}
        onActionDone={handleItemActionDone}
      />

      {/* Item Editor Dialog */}
      <ItemEditorDialog
        open={showItemEditor}
        item={editingItem}
        noteOnly={editNoteOnly}
        onSave={handleSaveEditor}
        onClose={handleCloseEditor}
      />

      {/* Collection Selector Modal */}
      <CollectionSelectorModal
        open={itemToAddToCollection !== null}
        onOpenChange={(open) => {
          if (!open) setItemToAddToCollection(null);
        }}
        item={itemToAddToCollection}
        collections={clipboard.collections}
        onSelect={handleSelectCollection}
        onRemove={handleRemoveFromCollection}
      />
    </>
  );
}

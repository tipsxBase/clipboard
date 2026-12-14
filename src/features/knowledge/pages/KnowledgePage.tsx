import { useEffect, useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import type { WorkspaceOutletContext } from '@/components/root-layout/workspaceContext';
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
import { KnowledgeDetailPanel } from '../components/KnowledgeDetailPanel';
import { KnowledgeResizeHandle } from '../components/KnowledgeResizeHandle';
import { KnowledgeSidebar } from '../components/KnowledgeSidebar';
import { KnowledgeGroupPicker } from '../components/KnowledgeGroupPicker';
import { useKnowledge } from '../hooks/useKnowledge';
import { useKnowledgeDatabaseSearch } from '../hooks/useKnowledgeDatabaseSearch';
import { useToast } from '@/hooks/useToast';
import { cn } from '@/lib/utils';
import { useClipboardToKnowledgeStore } from '@/stores/clipboardToKnowledgeStore';
import type { KnowledgeBacklink } from '@/types';
import { parseSourceId } from '@/features/chat/chatSources';
import { useChatSources } from '@/features/chat/useChatSources';

const EMPTY_GROUPS: ReadonlySet<number> = new Set();

export function KnowledgePage() {
  const shell = useOutletContext<WorkspaceOutletContext>();
  const sidebarCollapsed = shell?.sidebarCollapsed ?? false;
  const { t } = useTranslation();
  const { showToast } = useToast();
  const kb = useKnowledge();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const sourceId = parseSourceId(params.get('source'));
  const { openItem } = kb;
  useEffect(() => {
    if (sourceId === null) return;
    let active = true;
    void openItem(sourceId, true).catch(() => {
      if (active) showToast(t('chat.sourceUnavailable'));
    });
    return () => {
      active = false;
    };
  }, [openItem, showToast, sourceId, t]);

  const [backlinks, setBacklinks] = useState<KnowledgeBacklink[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<number> | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isDraftDirty, setIsDraftDirty] = useState(false);
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const [trashTarget, setTrashTarget] = useState<{ id: number; title: string } | null>(null);
  const [trashing, setTrashing] = useState(false);
  const [trashFailed, setTrashFailed] = useState(false);
  const trashInFlight = useRef(false);
  const trashOpener = useRef<HTMLElement | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const pendingClipboard = useClipboardToKnowledgeStore((store) => store.pendingContent);
  const groupIdToOpen = kb.groups[0]?.id;
  const expandedGroups = useMemo(
    () => expanded ?? (groupIdToOpen === undefined ? EMPTY_GROUPS : new Set([groupIdToOpen])),
    [expanded, groupIdToOpen]
  );
  const showGroup = (groupId: number) =>
    setExpanded((previous) => new Set([...(previous ?? expandedGroups), groupId]));
  const toggleGroup = (groupId: number) =>
    setExpanded((previous) => {
      const next = new Set(previous ?? expandedGroups);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  const leaveWorkspace = useBlocker(
    ({ currentLocation, nextLocation }) =>
      isDraftDirty && currentLocation.pathname !== nextLocation.pathname
  );

  const { loadGroups, loadGroupArticles, loadAllGroups, getBacklinks } = kb;
  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  const trimmedQuery = searchQuery.trim();
  const search = useKnowledgeDatabaseSearch(trimmedQuery, kb.revision);
  const hits = search.page?.items;
  const matchedGroups = useMemo(
    () => [...new Map((hits ?? []).map(({ group }) => [group.id, group])).values()],
    [hits]
  );
  const visibleItems = useMemo(
    () =>
      trimmedQuery
        ? (hits ?? []).map(({ entry }) => entry)
        : [...kb.groupArticles.values()].flatMap(({ items }) => items),
    [trimmedQuery, hits, kb.groupArticles]
  );
  useEffect(() => {
    if (!trimmedQuery) {
      for (const group of kb.groups) {
        if (expandedGroups.has(group.id)) void loadGroupArticles(group.id, 'initial');
      }
    }
  }, [trimmedQuery, expandedGroups, kb.groups, loadGroupArticles]);

  useEffect(() => {
    if (pendingClipboard !== null) void loadAllGroups();
  }, [pendingClipboard, loadAllGroups]);

  const selectedId = kb.selectedItem?.id;
  const selectedGroupId = kb.selectedItem?.knowledge_group_id;
  const knowsSelectedGroup = kb.groups.some(({ id }) => id === selectedGroupId);
  useEffect(() => {
    // Backlinks can open an article in a group beyond the loaded tree pages.
    if (selectedGroupId != null && !knowsSelectedGroup && kb.allGroups === null)
      void loadAllGroups();
  }, [selectedGroupId, knowsSelectedGroup, kb.allGroups, loadAllGroups]);
  useEffect(() => {
    setBacklinks([]);
    if (selectedId === undefined) return;
    let active = true;
    void getBacklinks(selectedId).then((links) => {
      if (active) setBacklinks(links);
    });
    return () => {
      active = false;
    };
  }, [selectedId, getBacklinks]);

  const handleImport = async (groupId: number) => {
    if (pendingClipboard !== null) {
      const note = await kb.createItem({
        title:
          pendingClipboard.slice(0, 50).replace(/\n/g, ' ').trim() || t('knowledge.newKnowledge'),
        content: pendingClipboard,
        knowledge_group_id: groupId,
        source_kind: 'clipboard',
      });
      const store = useClipboardToKnowledgeStore.getState();
      if (store.pendingContent === pendingClipboard) store.setPendingContent(null);
      const destination = kb.allGroups?.find((group) => group.id === groupId);
      if (destination) kb.revealGroup(destination);
      showGroup(groupId);
      setSearchQuery('');
      if (!isDraftDirty) kb.setSelectedItem(note);
    }
  };

  const requestArticleChange = (action: () => void) => {
    if (isDraftDirty) setDiscardAction(() => action);
    else action();
  };
  const openArticle = (id: number) => {
    if (selectedId === id) return;
    requestArticleChange(() => {
      const hit = hits?.find(({ entry }) => entry.id === id);
      if (hit) kb.revealGroup(hit.group);
      void kb.openItem(id).catch(() => showToast(t('knowledge.openFailed')));
    });
  };

  const handleNewKnowledge = async (groupId: number) => {
    try {
      const item = await kb.createItem({
        title: t('knowledge.newKnowledge'),
        knowledge_group_id: groupId,
      });
      showGroup(groupId);
      setSearchQuery('');
      kb.setSelectedItem(item);
    } catch {
      showToast(t('knowledge.saveFailed'));
    }
  };

  const handleSave = useCallback(
    async (params: {
      id: number;
      title: string;
      summary?: string;
      content?: string;
      knowledge_group_id?: number;
      tags?: string[];
    }) => {
      try {
        await kb.updateItem(params);
      } catch (e) {
        showToast(t('knowledge.saveFailed'));
        throw e;
      }
    },
    [kb, t, showToast]
  );

  const requestTrash = (id: number) => {
    const article =
      kb.selectedItem?.id === id ? kb.selectedItem : visibleItems.find((entry) => entry.id === id);
    if (!article || trashInFlight.current) return;
    trashOpener.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTrashFailed(false);
    setTrashTarget({ id: article.id, title: article.title });
  };

  const confirmTrash = async () => {
    if (!trashTarget || trashInFlight.current) return;
    trashInFlight.current = true;
    setTrashing(true);
    setTrashFailed(false);
    try {
      await kb.archiveItem(trashTarget.id);
      setTrashTarget(null);
    } catch {
      setTrashFailed(true);
    } finally {
      trashInFlight.current = false;
      setTrashing(false);
    }
  };

  const handleRestore = useCallback(
    async (id: number) => {
      try {
        await kb.restoreItem(id);
      } catch {
        showToast(t('knowledge.restoreFailed'));
      }
    },
    [kb, t, showToast]
  );

  const handleDelete = useCallback(
    async (id: number) => {
      try {
        await kb.deleteItem(id);
      } catch {
        showToast(t('knowledge.deleteFailed'));
      }
    },
    [kb, t, showToast]
  );

  return (
    <div className="relative flex h-full overflow-hidden bg-[var(--bg-base)]">
      <aside
        id="workspace-sidebar"
        ref={sidebarRef}
        aria-label={t('knowledge.tabKnowledge')}
        hidden={sidebarCollapsed}
        className={cn(
          'workspace-module-sidebar shrink-0 flex-col overflow-hidden border-r border-border/60',
          sidebarCollapsed ? 'hidden' : 'flex'
        )}
      >
        <KnowledgeSidebar
          groups={trimmedQuery ? matchedGroups : kb.groups}
          items={visibleItems}
          groupsPage={kb.groupsPage}
          groupArticles={kb.groupArticles}
          searchPage={search.page}
          onMoreGroups={() => void kb.loadMoreGroups()}
          onMoreArticles={(id) =>
            void kb.loadGroupArticles(id, kb.groupArticles.get(id)?.failed ? 'refresh' : 'more')
          }
          onMoreSearch={() => void search.loadMore()}
          onRetrySearch={() => void search.retry()}
          selectedId={selectedId}
          expandedGroups={expandedGroups}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onToggleGroup={toggleGroup}
          onOpenArticle={openArticle}
          hasDirtyDraft={isDraftDirty}
          onRenameArticle={kb.renameItem}
          onTrashArticle={requestTrash}
          onCreateGroup={async (name) => {
            const group = await kb.createGroup(name);
            showGroup(group.id);
            setSearchQuery('');
          }}
          onDeleteGroup={kb.deleteGroup}
          onUpdateGroup={kb.updateGroup}
          onDailyCreated={(group, id) => {
            kb.revealGroup(group);
            showGroup(group.id);
            setSearchQuery('');
            void kb.refreshItems();
            showToast(t('plugins.created'));
            if (!isDraftDirty) openArticle(id);
          }}
          onAddDocument={(group) =>
            requestArticleChange(() => {
              void handleNewKnowledge(group.id);
            })
          }
        />
      </aside>

      {/* Resize handle */}
      {!sidebarCollapsed && shell?.resizeKnowledgeSidebar && (
        <KnowledgeResizeHandle onResize={shell.resizeKnowledgeSidebar} />
      )}

      {/* Detail panel */}
      <div className="workspace-content flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-elevated)]">
        {pendingClipboard !== null && (
          <KnowledgeGroupPicker
            groups={kb.allGroups ?? kb.groups}
            onChoose={handleImport}
            onCancel={() => {
              useClipboardToKnowledgeStore.getState().setPendingContent(null);
            }}
          />
        )}
        <div className="min-h-0 flex-1">
          <KnowledgeDetailPanel
            key={kb.selectedItem?.id ?? 'empty'}
            item={kb.selectedItem}
            groups={kb.allGroups ?? kb.groups}
            backlinks={backlinks}
            allTags={kb.allTags}
            onRequestGroups={kb.loadAllGroups}
            onRequestTags={kb.loadAllTags}
            onSave={handleSave}
            onRequestTrash={requestTrash}
            onRestore={handleRestore}
            onDelete={handleDelete}
            onDirtyChange={setIsDraftDirty}
            onAddToChat={() => {
              const article = kb.selectedItem;
              if (!article || article.status !== 'active') return;
              if (
                useChatSources
                  .getState()
                  .add([{ kind: 'knowledge', id: article.id, title: article.title }])
              ) {
                void navigate('/chat');
              } else {
                showToast(t('chat.sourceLimit'));
              }
            }}
            onNavigateToItem={(item) => openArticle(typeof item === 'number' ? item : item.id)}
          />
        </div>
      </div>

      <AlertDialog
        open={trashTarget !== null}
        onOpenChange={(open) => {
          if (!open && !trashInFlight.current) setTrashTarget(null);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const opener = trashOpener.current;
            if (opener?.isConnected && opener !== document.body) opener.focus();
            else
              sidebarRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
            trashOpener.current = null;
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t('knowledge.moveToTrash')}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {t(
                isDraftDirty && selectedId === trashTarget?.id
                  ? 'knowledge.moveDirtyToTrashConfirm'
                  : 'knowledge.moveToTrashConfirm',
                { title: trashTarget?.title }
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {trashFailed && (
            <p role="alert" className="text-sm text-destructive">
              {t('knowledge.moveToTrashFailed')}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={trashing}>{t('settings.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={trashing}
              onClick={(event) => {
                event.preventDefault();
                void confirmTrash();
              }}
            >
              {t('knowledge.moveToTrash')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={leaveWorkspace.state === 'blocked' || discardAction !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDiscardAction(null);
            if (leaveWorkspace.state === 'blocked') leaveWorkspace.reset();
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('knowledge.unsaved')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                discardAction
                  ? 'knowledge.switchUnsavedDescription'
                  : 'knowledge.leaveUnsavedDescription'
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('settings.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(event) => {
                event.preventDefault();
                if (leaveWorkspace.state === 'blocked') leaveWorkspace.proceed();
                else if (discardAction) {
                  setDiscardAction(null);
                  discardAction();
                }
              }}
            >
              {t('knowledge.discardChanges')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

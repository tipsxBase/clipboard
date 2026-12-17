import { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { KnowledgeBacklink, KnowledgeEntry, KnowledgeGroup, KnowledgeItem } from '@/types';
import { useKnowledgePages, type PageState } from './useKnowledgePages';

export interface UseKnowledgeReturn {
  groups: KnowledgeGroup[];
  groupsPage: PageState<KnowledgeGroup> | undefined;
  groupArticles: ReadonlyMap<number, PageState<KnowledgeEntry>>;
  allGroups: KnowledgeGroup[] | null;
  allTags: string[];
  revision: number;
  selectedItem: KnowledgeItem | null;

  setSelectedItem: (item: KnowledgeItem | null) => void;
  openItem: (id: number, activeOnly?: boolean) => Promise<void>;

  refreshItems: () => Promise<void>;
  loadGroups: () => Promise<void>;
  loadMoreGroups: () => Promise<void>;
  loadGroupArticles: ReturnType<typeof useKnowledgePages>['loadGroupArticles'];
  loadAllGroups: () => Promise<void>;
  loadAllTags: () => Promise<void>;
  revealGroup: (group: KnowledgeGroup) => void;

  createGroup: (name: string, icon?: string, color?: string) => Promise<KnowledgeGroup>;
  updateGroup: (id: number, name: string, icon?: string, color?: string) => Promise<void>;
  deleteGroup: (id: number) => Promise<void>;

  createItem: (params: {
    title: string;
    summary?: string;
    content?: string;
    knowledge_group_id: number;
    source_kind?: string;
    tags?: string[];
    source_clipboard_id?: number;
  }) => Promise<KnowledgeItem>;

  updateItem: (params: {
    id: number;
    title: string;
    summary?: string;
    content?: string;
    knowledge_group_id?: number;
    status?: string;
    tags?: string[];
  }) => Promise<void>;

  archiveItem: (id: number) => Promise<void>;
  renameItem: (id: number, title: string) => Promise<void>;
  restoreItem: (id: number) => Promise<void>;
  deleteItem: (id: number) => Promise<void>;

  createFromClipboard: (clipboardItemId: number, groupId: number) => Promise<KnowledgeItem | null>;

  getBacklinks: (itemId: number) => Promise<KnowledgeBacklink[]>;
}

export function useKnowledge(): UseKnowledgeReturn {
  const {
    groupsPage,
    groupArticles,
    loadGroups,
    loadGroupArticles,
    refreshGroupArticles,
    dropGroup,
  } = useKnowledgePages();
  const [revealedGroups, setRevealedGroups] = useState<KnowledgeGroup[]>([]);
  const [allGroups, setAllGroups] = useState<KnowledgeGroup[] | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const groupChoicesRequested = useRef(false);
  const tagsRequested = useRef(false);
  const groups = useMemo(() => {
    const paged = groupsPage?.items ?? [];
    const ids = new Set(paged.map((group) => group.id));
    return [...paged, ...revealedGroups.filter((group) => !ids.has(group.id))];
  }, [groupsPage, revealedGroups]);
  const [selectedItem, setSelectedItem] = useState<KnowledgeItem | null>(null);
  const pendingUpdates = useRef(new Map<number, Promise<KnowledgeItem>>());
  const changingMetadata = useRef(new Set<number>());
  const selectionRequest = useRef(0);
  const requestedArticle = useRef<number | undefined>(undefined);

  const selectItem = useCallback((item: KnowledgeItem | null) => {
    const request = ++selectionRequest.current;
    requestedArticle.current = item?.id;
    const pending = item && pendingUpdates.current.get(item.id);
    if (!pending) {
      setSelectedItem(item);
      return;
    }
    // Reopening a note mid-save must not mount the stale list snapshot.
    const selectIfRequested = (latest: KnowledgeItem | null) => {
      if (request === selectionRequest.current) setSelectedItem(latest);
    };
    void pending.then(selectIfRequested, () => selectIfRequested(item));
  }, []);

  const openItem = useCallback(async (id: number, activeOnly = false) => {
    const request = ++selectionRequest.current;
    requestedArticle.current = id;
    const item = await (pendingUpdates.current.get(id) ??
      invoke<KnowledgeItem | null>('get_knowledge_item', { id }));
    if (activeOnly && (!item || item.status !== 'active')) throw new Error('Article unavailable');
    if (request === selectionRequest.current && item) setSelectedItem(item);
  }, []);

  const forgetArticle = useCallback((id: number) => {
    if (requestedArticle.current === id) {
      requestedArticle.current = undefined;
      ++selectionRequest.current;
    }
    setSelectedItem((selected) => (selected?.id === id ? null : selected));
  }, []);

  const revealGroup = useCallback((group: KnowledgeGroup) => {
    setRevealedGroups((previous) =>
      previous.some(({ id }) => id === group.id)
        ? previous.map((entry) => (entry.id === group.id ? group : entry))
        : [...previous, group]
    );
  }, []);

  const loadMoreGroups = useCallback(
    () => loadGroups(groupsPage?.failed ? 'refresh' : 'more'),
    [groupsPage?.failed, loadGroups]
  );
  const loadAllGroups = useCallback(async () => {
    groupChoicesRequested.current = true;
    try {
      setAllGroups(await invoke<KnowledgeGroup[]>('get_knowledge_groups'));
    } catch (e) {
      console.error('Failed to load knowledge group choices:', e);
    }
  }, []);

  const loadAllTags = useCallback(async () => {
    tagsRequested.current = true;
    try {
      setAllTags(await invoke<string[]>('list_knowledge_tags'));
    } catch (e) {
      console.error('Failed to load knowledge tags:', e);
    }
  }, []);
  const loadItems = useCallback(async () => {
    setRevision((value) => value + 1);
    await Promise.all([refreshGroupArticles(), tagsRequested.current ? loadAllTags() : undefined]);
  }, [refreshGroupArticles, loadAllTags]);
  const refreshGroups = useCallback(async () => {
    setRevision((value) => value + 1);
    await Promise.all([
      loadGroups('refresh'),
      groupChoicesRequested.current ? loadAllGroups() : undefined,
    ]);
  }, [loadGroups, loadAllGroups]);

  useEffect(() => {
    const unlisten = listen('sync-changed', () => {
      void refreshGroups();
      void loadItems();
    }).catch((error) => {
      console.error('Failed to listen for sync changes:', error);
    });
    return () => {
      void unlisten.then((cleanup) => {
        if (typeof cleanup === 'function') cleanup();
      });
    };
  }, [refreshGroups, loadItems]);

  useEffect(() => {
    const unlisten = listen('knowledge-chat-note-changed', () => {
      void loadItems();
    }).catch((error) => {
      console.error('Failed to listen for knowledge changes:', error);
    });
    return () => {
      void unlisten.then((cleanup) => {
        if (typeof cleanup === 'function') cleanup();
      });
    };
  }, [loadItems]);

  useEffect(() => {
    const unlisten = listen<number[]>('knowledge-trash-expired', ({ payload }) => {
      for (const id of payload) forgetArticle(id);
      void loadItems();
    }).catch((error) => {
      console.error('Failed to listen for trash expiration:', error);
    });
    return () => {
      void unlisten.then((cleanup) => {
        if (typeof cleanup === 'function') cleanup();
      });
    };
  }, [forgetArticle, loadItems]);

  const createGroup = useCallback(
    async (name: string, icon?: string, color?: string): Promise<KnowledgeGroup> => {
      const group = await invoke<KnowledgeGroup>('create_knowledge_group', {
        name,
        icon: icon ?? 'folder',
        color: color ?? '',
      });
      await refreshGroups();
      revealGroup(group);
      return group;
    },
    [refreshGroups, revealGroup]
  );

  const updateGroup = useCallback(
    async (id: number, name: string, icon?: string, color?: string) => {
      await invoke('update_knowledge_group', { id, name, icon, color });
      setRevealedGroups((previous) =>
        previous.map((group) =>
          group.id === id
            ? { ...group, name, icon: icon ?? group.icon, color: color ?? group.color }
            : group
        )
      );
      await refreshGroups();
    },
    [refreshGroups]
  );

  const deleteGroup = useCallback(
    async (id: number) => {
      await invoke('delete_knowledge_group', { id });
      dropGroup(id);
      setRevealedGroups((previous) => previous.filter((group) => group.id !== id));
      await refreshGroups();
    },
    [refreshGroups, dropGroup]
  );

  const createItem = useCallback(
    async (params: {
      title: string;
      summary?: string;
      content?: string;
      knowledge_group_id: number;
      source_kind?: string;
      tags?: string[];
      source_clipboard_id?: number;
    }): Promise<KnowledgeItem> => {
      const item = await invoke<KnowledgeItem>('create_knowledge_item', {
        title: params.title,
        summary: params.summary ?? '',
        content: params.content ?? '',
        knowledgeGroupId: params.knowledge_group_id,
        sourceKind: params.source_kind ?? 'manual',
        tags: params.tags ?? [],
        sourceClipboardId: params.source_clipboard_id ?? null,
      });
      await loadItems();
      return item;
    },
    [loadItems]
  );

  const updateItem = useCallback(
    async (params: {
      id: number;
      title: string;
      summary?: string;
      content?: string;
      knowledge_group_id?: number;
      status?: string;
      tags?: string[];
    }) => {
      if (changingMetadata.current.has(params.id)) throw new Error('Article operation in progress');
      const pending = invoke<KnowledgeItem | null>('update_knowledge_item', {
        id: params.id,
        title: params.title,
        summary: params.summary ?? '',
        content: params.content ?? '',
        knowledgeGroupId: params.knowledge_group_id ?? null,
        sourceKind: 'manual',
        status: params.status ?? 'active',
        tags: params.tags ?? [],
      }).then((updated) => {
        if (!updated) throw new Error('Knowledge item no longer exists');
        return updated;
      });
      pendingUpdates.current.set(params.id, pending);
      try {
        const updated = await pending;
        setSelectedItem((selected) => (selected?.id === params.id ? updated : selected));
        await loadItems();
      } finally {
        if (pendingUpdates.current.get(params.id) === pending) {
          pendingUpdates.current.delete(params.id);
        }
      }
    },
    [loadItems]
  );

  const runArticleAction = useCallback(
    async (id: number, action: () => Promise<void>) => {
      if (changingMetadata.current.has(id)) throw new Error('Article operation in progress');
      changingMetadata.current.add(id);
      try {
        await pendingUpdates.current.get(id);
        await action();
        await loadItems();
      } finally {
        changingMetadata.current.delete(id);
      }
    },
    [loadItems]
  );

  const renameItem = useCallback(
    (id: number, title: string) =>
      runArticleAction(id, async () => {
        const result = await invoke<Pick<KnowledgeItem, 'title' | 'updated_at'> | null>(
          'rename_knowledge_item',
          { id, title }
        );
        if (!result) throw new Error('Knowledge item no longer exists');
        setSelectedItem((selected) =>
          selected?.id === id ? { ...selected, ...result } : selected
        );
      }),
    [runArticleAction]
  );

  const setTrashed = useCallback(
    (id: number, trashed: boolean) =>
      runArticleAction(id, async () => {
        const found = await invoke<boolean>('set_knowledge_item_trashed', { id, trashed });
        if (!found) throw new Error('Knowledge item no longer exists');
        forgetArticle(id);
      }),
    [runArticleAction, forgetArticle]
  );
  const archiveItem = useCallback((id: number) => setTrashed(id, true), [setTrashed]);
  const restoreItem = useCallback((id: number) => setTrashed(id, false), [setTrashed]);

  const deleteItem = useCallback(
    (id: number) =>
      runArticleAction(id, async () => {
        await invoke('delete_knowledge_item', { id });
        forgetArticle(id);
      }),
    [runArticleAction, forgetArticle]
  );

  const createFromClipboard = useCallback(
    async (clipboardItemId: number, groupId: number): Promise<KnowledgeItem | null> => {
      try {
        const seed = await invoke<{
          title: string;
          content: string;
          source_kind: string;
          knowledge_group_id?: number;
        }>('prepare_knowledge_seed_from_history', {
          id: clipboardItemId,
          knowledgeGroupId: groupId,
        });
        const item = await invoke<KnowledgeItem>('create_knowledge_item', {
          title: seed.title,
          summary: '',
          content: seed.content,
          knowledgeGroupId: groupId,
          sourceKind: seed.source_kind,
          tags: [],
          sourceClipboardId: clipboardItemId,
        });
        await loadItems();
        return item;
      } catch (e) {
        console.error('Failed to create from clipboard:', e);
        return null;
      }
    },
    [loadItems]
  );

  const getBacklinks = useCallback(async (itemId: number): Promise<KnowledgeBacklink[]> => {
    try {
      return await invoke<KnowledgeBacklink[]>('get_knowledge_backlinks', { itemId });
    } catch (e) {
      console.error('get_knowledge_backlinks failed:', e);
      return [];
    }
  }, []);

  return {
    groups,
    groupsPage,
    groupArticles,
    allGroups,
    allTags,
    revision,
    selectedItem,

    setSelectedItem: selectItem,
    openItem,

    refreshItems: loadItems,
    loadGroups,
    loadMoreGroups,
    loadGroupArticles,
    loadAllGroups,
    loadAllTags,
    revealGroup,

    createGroup,
    updateGroup,
    deleteGroup,

    createItem,
    updateItem,
    renameItem,
    archiveItem,
    restoreItem,
    deleteItem,

    createFromClipboard,
    getBacklinks,
  };
}

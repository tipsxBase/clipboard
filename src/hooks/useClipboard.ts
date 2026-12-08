import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useTranslation } from 'react-i18next';
import { useToast } from '@/hooks/useToast';
import type { ClipboardItem, Collection, CollectionView } from '@/types';

type ActiveFilter =
  | 'all'
  | 'text'
  | 'image'
  | 'sensitive'
  | 'url'
  | 'email'
  | 'code'
  | 'phone'
  | 'file'
  | 'snippet';

const PAGE_SIZE = 50;

export function useClipboard(surface: 'workspace' | 'popup' = 'workspace') {
  const isPopup = surface === 'popup';
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [history, setHistory] = useState<ClipboardItem[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [activeFilter, setActiveFilter] = useState<ActiveFilter>('all');
  const [currentCollectionView, setCurrentCollectionView] = useState<CollectionView>('history');
  const [activeCollectionId, setActiveCollectionId] = useState<number | null>(null);
  const [sourceApp, setSourceApp] = useState<string | null>(null);
  const [timeRange, setTimeRange] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<ClipboardItem | null>(null);
  const [previewContent, setPreviewContent] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const currentPageRef = useRef(1);
  const isLoadingRef = useRef(false);
  const historyRequestId = useRef(0);
  const didMountFiltersRef = useRef(false);

  const filteredHistory = useMemo(() => history, [history]);

  const collectionScope = useMemo<string | null>(() => {
    if (currentCollectionView === 'all_collections') return 'all_collections';
    if (currentCollectionView === 'collection_detail') return 'collection_detail';
    return null;
  }, [currentCollectionView]);

  const setCollectionView = useCallback(
    (view: CollectionView, collectionId: number | null = null) => {
      setCurrentCollectionView(view);
      setActiveCollectionId(view === 'collection_detail' ? collectionId : null);
      if (currentCollectionView === 'history' && view !== 'history') {
        setActiveFilter((filter) => (filter === 'snippet' ? 'all' : filter));
      }
    },
    [currentCollectionView]
  );

  const openHistoryView = useCallback(() => {
    setCollectionView('history');
    setActiveFilter((filter) => (filter === 'snippet' ? 'all' : filter));
  }, [setCollectionView]);

  const openSnippetsView = useCallback(() => {
    setCollectionView('history');
    setActiveFilter('snippet');
  }, [setCollectionView]);

  const openAllCollectionsView = useCallback(
    () => setCollectionView('all_collections'),
    [setCollectionView]
  );

  const openCollectionView = useCallback(
    (collectionId: number) => setCollectionView('collection_detail', collectionId),
    [setCollectionView]
  );

  const loadCollections = useCallback(async () => {
    try {
      const nextCollections = await invoke<Collection[]>('get_collections');
      setCollections(nextCollections);
      // Check if current collection still exists - use functional update to avoid dependency
      setActiveCollectionId((currentId) => {
        if (
          currentId !== null &&
          !nextCollections.some((collection) => collection.id === currentId)
        ) {
          setCurrentCollectionView('all_collections');
          return null;
        }
        return currentId;
      });
    } catch (error) {
      console.error('Failed to load collections:', error);
    }
  }, []);

  const loadHistory = useCallback(
    async (reset = false, options?: { preserveExisting?: boolean; page?: number }) => {
      if (!reset && isLoadingRef.current) return;
      // A new first-page query or invalidation must supersede any older response.
      const requestId = ++historyRequestId.current;
      isLoadingRef.current = true;
      setIsLoading(true);

      try {
        const preserveExisting = options?.preserveExisting ?? false;
        const nextPage = options?.page ?? (reset ? 1 : currentPageRef.current);

        if (reset) {
          currentPageRef.current = 1;
          setCurrentPage(1);
          if (!preserveExisting) {
            setHistory([]);
          }
          setHasMore(true);
        }

        const newItems = await invoke<ClipboardItem[]>('get_history', {
          page: nextPage,
          pageSize: PAGE_SIZE,
          query: searchQuery || null,
          searchRegex,
          searchCaseSensitive,
          collectionScope,
          collectionId: activeCollectionId,
          activeFilter: activeFilter === 'all' ? null : activeFilter,
          sourceApp,
          timeRange,
          sortMode,
        });

        if (requestId !== historyRequestId.current) return;
        if (!reset) {
          currentPageRef.current = nextPage;
          setCurrentPage(nextPage);
        }
        setHasMore(newItems.length >= PAGE_SIZE);
        setHistory((current) => (reset ? newItems : [...current, ...newItems]));
        setSelectedIndex((index) => (index >= newItems.length && reset ? 0 : index));
        if (isPopup) return;

        const nextTotalCount = await invoke<number>('get_history_count', {
          query: searchQuery || null,
          searchRegex,
          searchCaseSensitive,
          collectionScope,
          collectionId: activeCollectionId,
          activeFilter: activeFilter === 'all' ? null : activeFilter,
          sourceApp,
          timeRange,
        });

        if (requestId !== historyRequestId.current) return;
        setTotalCount(nextTotalCount);
      } catch (error) {
        console.error('Failed to load history:', error);
      } finally {
        if (requestId === historyRequestId.current) {
          isLoadingRef.current = false;
          setIsLoading(false);
        }
      }
    },
    [
      activeCollectionId,
      activeFilter,
      collectionScope,
      isPopup,
      searchCaseSensitive,
      searchQuery,
      searchRegex,
      sortMode,
      sourceApp,
      timeRange,
    ]
  );

  const loadCurrentHistory = useRef(loadHistory);
  useEffect(() => {
    loadCurrentHistory.current = loadHistory;
  }, [loadHistory]);

  useEffect(() => {
    if (!didMountFiltersRef.current) {
      didMountFiltersRef.current = true;
      return;
    }

    setSelectedIndex(0);
    void loadHistory(true);
  }, [loadHistory]);

  useEffect(() => {
    // get_history already returns the full record; the quick panel previews this snapshot.
    if (isPopup) return;
    let disposed = false;

    async function loadPreviewContent(item: ClipboardItem) {
      if (item.kind === 'text' && item.id) {
        setPreviewContent(item.content);
        try {
          const fullContent = await invoke<string>('get_item_content', { id: item.id });
          if (!disposed) {
            setPreviewItem((current) => {
              if (current?.id === item.id) {
                setPreviewContent(fullContent);
              }
              return current;
            });
          }
        } catch (error) {
          console.error('Failed to fetch full content for preview:', error);
        }
      } else {
        setPreviewContent('');
      }
    }

    if (!previewItem) {
      setPreviewContent('');
      return;
    }

    void loadPreviewContent(previewItem);

    return () => {
      disposed = true;
    };
  }, [isPopup, previewItem]);

  const loadMore = useCallback(async () => {
    if (!hasMore || isLoadingRef.current) return;
    await loadHistory(false, { page: currentPageRef.current + 1 });
  }, [hasMore, loadHistory]);

  const toggleSelection = useCallback((item: ClipboardItem) => {
    if (!item.id) return;
    setSelectedIds((ids) =>
      ids.includes(item.id!) ? ids.filter((id) => id !== item.id) : [...ids, item.id!]
    );
  }, []);

  const clearSelection = useCallback(() => setSelectedIds([]), []);

  const pasteItem = useCallback(
    async (item: ClipboardItem, hideWindow = true) => {
      try {
        setPreviewItem(null);

        const window = hideWindow ? getCurrentWindow() : null;
        if (window && window.label !== 'popup') {
          await window.hide();
        }

        let content = item.content;
        if (item.kind === 'text' && item.id) {
          try {
            content = await invoke<string>('get_item_content', { id: item.id });
          } catch (error) {
            console.error('Failed to fetch full content, using preview:', error);
          }
        }

        await invoke('set_clipboard_item', {
          content,
          kind: item.kind,
          id: item.id,
          htmlContent: item.html_content,
        });
        if (window?.label === 'popup') {
          await invoke('dismiss_clipboard_popup');
        }
        // Note: clipboard-update event will trigger loadHistory automatically
        // so we don't need to call it manually here
        showToast(t('toast.copied'));
      } catch (error) {
        console.error('Failed to set clipboard item:', error);
      }
    },
    [showToast, t]
  );

  const pasteStack = useCallback(async () => {
    if (selectedIds.length === 0) return;

    const itemsToPaste = selectedIds
      .map((id) => history.find((item) => item.id === id))
      .filter((item): item is ClipboardItem => !!item);

    if (itemsToPaste.length === 0) return;

    const [first, ...rest] = itemsToPaste;

    try {
      await invoke('set_paste_stack', { items: rest });
      await pasteItem(first);
      clearSelection();
      if (rest.length > 0) {
        showToast(t('toast.pasteStackStarted', { count: rest.length }));
      }
    } catch (error) {
      console.error('Failed to start paste stack:', error);
    }
  }, [clearSelection, history, pasteItem, selectedIds, showToast, t]);

  const deleteItem = useCallback(
    async (id: number) => {
      try {
        await invoke('delete_item', { id });
      } catch (error) {
        console.error('Failed to delete item:', error);
        return false;
      }

      setHistory((items) => items.filter((item) => item.id !== id));
      setSelectedIds((ids) => ids.filter((selectedId) => selectedId !== id));
      setPreviewItem((item) => (item?.id === id ? null : item));
      setTotalCount((count) => Math.max(0, count - 1));
      // Deletion shifts database page boundaries. Refresh before loading another page.
      await Promise.all([loadCollections(), loadHistory(true, { preserveExisting: true })]);
      showToast(t('toast.deleted'));
      return true;
    },
    [loadCollections, loadHistory, showToast, t]
  );

  const updateItemContent = useCallback(
    async (id: number, content: string, dataType: string, note?: string, html_content?: string) => {
      try {
        await invoke('update_clipboard_item_content', {
          id,
          content,
          dataType,
          note,
          htmlContent: html_content || null,
        });
        await loadHistory(true);
        showToast(t('collections.itemUpdated'));
      } catch (error) {
        console.error('Failed to update item content:', error);
        throw error;
      }
    },
    [loadHistory, showToast, t]
  );

  const addSnippet = useCallback(
    async (content: string, note?: string) => {
      await invoke('create_clipboard_snippet', { content, note });
      await loadHistory(true);
      showToast(t('toast.snippetAdded'));
    },
    [loadHistory, showToast, t]
  );

  const toggleSensitive = useCallback(
    async (index: number) => {
      const item = filteredHistory[index];
      if (!item?.id) return;

      try {
        const newState = await invoke<boolean>('toggle_sensitive', { id: item.id });
        // Update local state only - no need to reload full history
        setHistory((items) =>
          items.map((historyItem) =>
            historyItem.id === item.id ? { ...historyItem, is_sensitive: newState } : historyItem
          )
        );
        showToast(newState ? t('toast.markedSensitive') : t('toast.unmarkedSensitive'));
      } catch (error) {
        console.error('Failed to toggle sensitive:', error);
      }
    },
    [filteredHistory, showToast, t]
  );

  const togglePin = useCallback(
    async (index: number) => {
      const item = filteredHistory[index];
      if (!item?.id) return;

      try {
        const newState = await invoke<boolean>('toggle_pin', { id: item.id });
        if (isPopup) {
          // A new order changes page boundaries. Discard the old offsets.
          await loadCurrentHistory.current(true);
          showToast(newState ? t('toast.pinned') : t('toast.unpinned'));
          return;
        }
        // Update local state and reorder - pinned items should be at top
        setHistory((items) => {
          const updatedItems = items.map((historyItem) =>
            historyItem.id === item.id ? { ...historyItem, is_pinned: newState } : historyItem
          );
          // Reorder: pinned items first, then by timestamp
          return updatedItems.sort((a, b) => {
            if (a.is_pinned && !b.is_pinned) return -1;
            if (!a.is_pinned && b.is_pinned) return 1;
            return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
          });
        });
        showToast(newState ? t('toast.pinned') : t('toast.unpinned'));
      } catch (error) {
        console.error('Failed to toggle pin:', error);
      }
    },
    [filteredHistory, isPopup, showToast, t]
  );

  const toggleSnippet = useCallback(
    async (id: number) => {
      try {
        const newState = await invoke<boolean>('toggle_snippet', { id });
        if (activeFilter === 'snippet' && !newState) {
          await loadHistory(true);
        } else {
          setHistory((items) =>
            items.map((item) => (item.id === id ? { ...item, is_snippet: newState } : item))
          );
        }
        showToast(newState ? t('toast.snippetAdded') : t('toast.snippetRemoved'));
      } catch (error) {
        console.error('Failed to toggle snippet:', error);
      }
    },
    [activeFilter, loadHistory, showToast, t]
  );

  const clearHistory = useCallback(async () => {
    try {
      await invoke('clear_history');
      await loadCollections();
      await loadCurrentHistory.current(true);
      showToast(t('toast.historyCleared'));
      return true;
    } catch (error) {
      console.error('Failed to clear history:', error);
      return false;
    }
  }, [loadCollections, showToast, t]);

  const createCollection = useCallback(
    async (name: string) => {
      try {
        const collection = await invoke<Collection>('create_collection', { name });
        await loadCollections();
        showToast(t('collections.created'));
        return collection;
      } catch (error) {
        console.error('Failed to create collection:', error);
        showToast(t('collections.createFailed'));
        return null;
      }
    },
    [loadCollections, showToast, t]
  );

  const deleteCollection = useCallback(
    async (id: number) => {
      try {
        await invoke('delete_collection', { id });
        if (currentCollectionView === 'collection_detail' && activeCollectionId === id) {
          openAllCollectionsView();
        }
        await loadCollections();
        await loadHistory(true);
        showToast(t('collections.deleted'));
        return true;
        return true;
      } catch (error) {
        console.error('Failed to delete collection:', error);
        showToast(t('collections.deleteFailed'));
        return false;
        return false;
      }
    },
    [
      activeCollectionId,
      currentCollectionView,
      loadCollections,
      loadHistory,
      openAllCollectionsView,
      showToast,
      t,
    ]
  );

  const updateCollection = useCallback(
    async (id: number, name: string, icon?: string, color?: string) => {
      try {
        await invoke('update_collection', { id, name, icon, color });
        await loadCollections();
        showToast(t('collections.updated'));
        return true;
        return true;
      } catch (error) {
        console.error('Failed to update collection:', error);
        showToast(t('collections.updateFailed'));
        return false;
        return false;
      }
    },
    [loadCollections, showToast, t]
  );

  const setItemCollection = useCallback(
    async (itemId: number, collectionId: number | null) => {
      try {
        await invoke('set_item_collection', { itemId, collectionId });
        // Update local state - update the item's collection_id
        setHistory((items) =>
          items.map((item) =>
            item.id === itemId ? { ...item, collection_id: collectionId } : item
          )
        );
        await loadCollections(); // Update collection counts
        showToast(t('collections.itemUpdated'));
      } catch (error) {
        console.error('Failed to set item collection:', error);
        showToast(`${t('collections.updateFailed')}: ${error}`);
      }
    },
    [loadCollections, showToast, t]
  );

  const ocrImage = useCallback(
    async (item: ClipboardItem, canApply: () => boolean = () => true) => {
      if (item.kind !== 'image') return;

      try {
        const text = await invoke<string>('ocr_image', { imagePath: item.content });
        if (!canApply()) return;
        if (text) {
          await invoke('set_clipboard_item', {
            content: text,
            kind: 'text',
            id: null,
            htmlContent: null,
            screenshotId: item.id ?? null,
          });
          if (!canApply()) return;
          // clipboard-update event will trigger loadHistory automatically
          showToast(t('toast.ocrSuccess'));
          setPreviewItem({
            content: text,
            kind: 'text',
            timestamp: new Date().toISOString(),
            is_sensitive: item.is_sensitive,
            data_type: 'text',
            screenshot_id: item.id,
          });
        } else {
          showToast(t('toast.ocrEmpty'));
        }
      } catch (error) {
        console.error('OCR failed:', error);
        if (canApply()) showToast(t('toast.ocrFailed'));
      }
    },
    [showToast, t]
  );

  const getImageSrc = useCallback((content: string) => {
    if (content.startsWith('/') || content.match(/^[a-zA-Z]:\\/)) {
      return convertFileSrc(content);
    }
    return `data:image/png;base64,${content}`;
  }, []);

  const scrollToSelected = useCallback(() => {
    requestAnimationFrame(() => {
      document.querySelector('.selected-item')?.scrollIntoView?.({ block: 'nearest' });
    });
  }, []);

  const setupClipboardListeners = useCallback(
    async (refreshUpdates = false, onHistoryCleared?: () => void) => {
      const unlistenCleared = await listen('clipboard-history-cleared', () => {
        onHistoryCleared?.();
        setPreviewItem(null);
        setSelectedIds([]);
        setSelectedIndex(0);
        setTotalCount(0);
        void loadCollections();
        void loadCurrentHistory.current(true);
      });

      try {
        const unlisten: UnlistenFn = await listen<ClipboardItem | null>(
          'clipboard-update',
          ({ payload: item }) => {
            void loadCollections();
            if (refreshUpdates || !item) {
              void loadCurrentHistory.current(true, { preserveExisting: true });
              return;
            }

            setHistory((current) => {
              const others = current.filter(({ id }) => id !== item.id);
              if (item.is_pinned) return [item, ...others];
              return [
                ...others.filter(({ is_pinned }) => is_pinned),
                item,
                ...others.filter(({ is_pinned }) => !is_pinned),
              ];
            });
            setTotalCount((count) => count + 1);
          }
        );

        return () => {
          unlisten();
          unlistenCleared();
        };
      } catch (error) {
        unlistenCleared();
        throw error;
      }
    },
    [loadCollections]
  );

  return {
    history,
    collections,
    totalCount,
    searchQuery,
    setSearchQuery,
    searchRegex,
    setSearchRegex,
    searchCaseSensitive,
    setSearchCaseSensitive,
    selectedIndex,
    setSelectedIndex,
    activeFilter,
    setActiveFilter,
    currentCollectionView,
    activeCollectionId,
    sourceApp,
    setSourceApp,
    currentPage,
    hasMore,
    isLoading,
    timeRange,
    setTimeRange,
    sortMode,
    setSortMode,
    previewItem,
    setPreviewItem,
    previewContent,
    selectedIds,
    setSelectedIds,
    filteredHistory,
    collectionScope,
    setCollectionView,
    openHistoryView,
    openSnippetsView,
    openAllCollectionsView,
    openCollectionView,
    loadHistory,
    loadMore,
    pasteItem,
    deleteItem,
    updateItemContent,
    addSnippet,
    toggleSensitive,
    togglePin,
    toggleSnippet,
    clearHistory,
    getImageSrc,
    scrollToSelected,
    setupClipboardListeners,
    loadCollections,
    createCollection,
    deleteCollection,
    updateCollection,
    setItemCollection,
    ocrImage,
    toggleSelection,
    clearSelection,
    pasteStack,
  };
}

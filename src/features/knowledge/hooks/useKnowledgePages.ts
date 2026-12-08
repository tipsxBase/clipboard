import { useCallback, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { KnowledgeEntry, KnowledgeGroup, KnowledgePageResult } from '@/types';

export const KNOWLEDGE_PAGE_SIZE = 5;

export interface PageState<T> extends KnowledgePageResult<T> {
  loaded: boolean;
  pending: boolean;
  failed: boolean;
}
type PageMode = 'initial' | 'more' | 'refresh';

const emptyPage = <T>(): PageState<T> => ({
  items: [],
  has_more: false,
  loaded: false,
  pending: false,
  failed: false,
});

function usePages<K, T>(
  fetchPage: (key: K, offset: number, limit: number) => Promise<KnowledgePageResult<T>>
) {
  const cache = useRef(new Map<K, PageState<T>>());
  const requests = useRef(new Map<K, symbol>());
  const [pages, setPages] = useState<ReadonlyMap<K, PageState<T>>>(() => new Map());
  const put = useCallback((key: K, page: PageState<T>) => {
    cache.current.set(key, page);
    setPages(new Map(cache.current));
  }, []);

  const load = useCallback(
    async (key: K, mode: PageMode) => {
      const previous = cache.current.get(key) ?? emptyPage<T>();
      if (mode === 'initial' && (previous.pending || previous.loaded || previous.failed)) return;
      if (mode === 'more' && (previous.pending || (previous.loaded && !previous.has_more))) return;
      const append = mode === 'more' && previous.loaded;
      const offset = append ? previous.items.length : 0;
      // Mutations refresh the loaded prefix, without discarding pages the user expanded.
      const limit =
        mode === 'refresh'
          ? Math.max(KNOWLEDGE_PAGE_SIZE, previous.items.length)
          : KNOWLEDGE_PAGE_SIZE;
      const request = Symbol();
      requests.current.set(key, request);
      put(key, { ...previous, pending: true, failed: false });
      try {
        const result = await fetchPage(key, offset, limit);
        if (requests.current.get(key) === request) {
          put(key, {
            items: append ? [...previous.items, ...result.items] : result.items,
            has_more: result.has_more,
            loaded: true,
            pending: false,
            failed: false,
          });
        }
      } catch {
        if (requests.current.get(key) === request)
          put(key, { ...previous, pending: false, failed: true });
      }
    },
    [fetchPage, put]
  );

  const refreshLoaded = useCallback(async () => {
    await Promise.all(Array.from(cache.current.keys(), (key) => load(key, 'refresh')));
  }, [load]);

  const drop = useCallback((key: K) => {
    requests.current.delete(key);
    cache.current.delete(key);
    setPages(new Map(cache.current));
  }, []);

  return { pages, load, refreshLoaded, drop };
}

const loadGroupsPage = (_key: string, offset: number, limit: number) =>
  invoke<KnowledgePageResult<KnowledgeGroup>>('list_knowledge_groups_page', { offset, limit });
const loadGroupEntries = (groupId: number, offset: number, limit: number) =>
  invoke<KnowledgePageResult<KnowledgeEntry>>('list_knowledge_entries_page', {
    groupId,
    offset,
    limit,
  });

export function useKnowledgePages() {
  const { pages: groups, load: loadGroupPage } = usePages(loadGroupsPage);
  const branches = usePages(loadGroupEntries);
  const loadGroups = useCallback(
    (mode: PageMode = 'initial') => loadGroupPage('groups', mode),
    [loadGroupPage]
  );
  return {
    groupsPage: groups.get('groups'),
    groupArticles: branches.pages,
    loadGroups,
    loadGroupArticles: branches.load,
    refreshGroupArticles: branches.refreshLoaded,
    dropGroup: branches.drop,
  };
}

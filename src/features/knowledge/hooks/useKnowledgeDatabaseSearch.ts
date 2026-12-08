import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { KnowledgePageResult, KnowledgeSidebarSearchHit } from '@/types';
import { KNOWLEDGE_PAGE_SIZE } from './useKnowledgePages';

interface SearchPage extends KnowledgePageResult<KnowledgeSidebarSearchHit> {
  query: string;
  loaded: boolean;
  pending: boolean;
  failed: boolean;
}

export function useKnowledgeDatabaseSearch(query: string, revision: number) {
  const [page, setPage] = useState<SearchPage>();
  const current = useRef<SearchPage | undefined>(undefined);
  const requestId = useRef(0);
  const invalidate = useCallback(() => {
    ++requestId.current;
  }, []);
  const publish = useCallback((next: SearchPage) => {
    current.current = next;
    setPage(next);
  }, []);

  const requestPage = useCallback(
    async (query: string, more: boolean) => {
      const previous = current.current?.query === query ? current.current : undefined;
      if (more && previous?.pending) return;
      const append = !!(more && previous?.loaded);
      const id = ++requestId.current;
      const items = previous?.items ?? [];
      publish({
        query,
        items,
        loaded: previous?.loaded ?? false,
        has_more: previous?.has_more ?? false,
        pending: true,
        failed: false,
      });
      try {
        const result = await invoke<KnowledgePageResult<KnowledgeSidebarSearchHit>>(
          'search_knowledge_sidebar',
          {
            query,
            offset: append ? items.length : 0,
            limit: append ? KNOWLEDGE_PAGE_SIZE : Math.max(KNOWLEDGE_PAGE_SIZE, items.length),
          }
        );
        if (requestId.current === id)
          publish({
            query,
            items: append ? [...items, ...result.items] : result.items,
            has_more: result.has_more,
            loaded: true,
            pending: false,
            failed: false,
          });
      } catch {
        if (requestId.current === id)
          publish({
            query,
            items,
            loaded: previous?.loaded ?? false,
            has_more: previous?.has_more ?? false,
            pending: false,
            failed: true,
          });
      }
    },
    [publish]
  );

  useEffect(() => {
    if (!query) {
      current.current = undefined;
      return;
    }
    const timer = window.setTimeout((): void => {
      void requestPage(query, false);
    }, 120);
    return () => {
      window.clearTimeout(timer);
      invalidate();
    };
  }, [query, revision, requestPage, invalidate]);

  return {
    page: query && page?.query === query ? page : undefined,
    loadMore: () => requestPage(query, true),
    retry: () => requestPage(query, false),
  };
}

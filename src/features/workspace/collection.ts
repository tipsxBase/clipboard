import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface Activity {
  title: string;
  icon: 'pencil-ruler' | 'panels-top-left' | 'calendar' | 'network';
}

export interface Contributions {
  activity?: Activity;
  view: { type: 'collection' | 'standalone' };
}

export interface Summary {
  key: string;
  revision: string;
  summary: string;
}

export type Sort = 'recent' | 'oldest' | 'title';
export interface Page {
  items: Summary[];
  total: number;
  selected: string | null;
}

// Only trusted adapters bind the runtime id. No CRUD call accepts a namespace.
export function collectionClient(
  id: string,
  emptyValue: () => string,
  flush: () => Promise<boolean>
) {
  const request = <T>(op: string, fields: object) =>
    invoke<T>('collection_request', { id, request: { op, ...fields } });
  return {
    list: (query: string, sort: Sort, offset: number, limit: number) =>
      request<Page>('list', { query, sort, offset, limit }),
    get: (key: string) => request<Summary & { value: string }>('get', { key }),
    create: (summary: string) => request<Summary>('create', { summary, value: emptyValue() }),
    update: ({ key, revision, summary }: Summary, value: string) =>
      request<Summary>('update', { key, revision, summary, value }),
    rename: ({ key, revision }: Summary, summary: string) =>
      request<Summary>('rename', { key, revision, summary }),
    duplicate: ({ key, revision }: Summary, summary: string) =>
      request<Summary>('duplicate', { key, revision, summary }),
    delete: ({ key, revision }: Summary) => request<null>('delete', { key, revision }),
    select: (key: string | null) => invoke<boolean>('collection_select', { id, key }),
    flush,
    watch: (refresh: () => void) =>
      listen<string>('collection-changed', ({ payload }) => {
        if (payload === id) refresh();
      }),
  };
}

// The shared sidebar never replaces record contents directly.
export type CollectionClient = Omit<ReturnType<typeof collectionClient>, 'update'>;

import { invoke } from '@tauri-apps/api/core';
import { createStore } from 'zustand';
import type { ViewEvent, ViewResult } from '../../../plugin-sdk/workspace';
import type { LocalPlugin } from '../plugins/localStore';
import type { CollectionClient, Page, Summary } from './collection';

type Frame = ViewResult<unknown> & { record?: Summary };
export interface Snapshot {
  frame?: Frame;
  values: Record<string, string>;
  pending: boolean;
  failure?: { action: string | null; reason: string };
}

// Keys and revisions stay in this trusted adapter. Only Rust can reconstruct
// the stored state and commit the result of an authorized sandbox action.
export function scriptSession({ id, name, digest, contributes }: LocalPlugin) {
  const store = createStore<Snapshot>(() => ({ values: {}, pending: false }));
  const collection =
    contributes?.view.type === 'collection'
      ? createStore<CollectionClient | null>(() => null)
      : undefined;
  const watchers = new Set<() => void>();
  let started = false;
  let disposed = false;
  const current = () => store.getState().frame?.record;
  const idle = () => !disposed && !store.getState().pending;

  function request<T>(op: string, data: object) {
    if (disposed) throw Error('stale');
    return invoke<T>('plugin_view_collection', { id, digest, request: { op, ...data } });
  }

  const api: CollectionClient = {
    async list(query, sort, offset, limit) {
      const page = await request<Omit<Page, 'selected'>>('list', { query, sort, offset, limit });
      return { ...page, selected: current()?.key ?? null };
    },
    get: (key) => request<Summary & { value: string }>('get', { key }),
    create: (summary) => request<Summary>('create', { summary, value: 'null' }),
    rename: ({ key, revision }, summary) => request<Summary>('rename', { key, revision, summary }),
    duplicate: ({ key, revision }, summary) =>
      request<Summary>('duplicate', { key, revision, summary }),
    delete: ({ key, revision }) => request<null>('delete', { key, revision }),
    async select(key) {
      if (!idle()) return false;
      if (key === null) {
        store.setState({ pending: false, values: {} }, true);
        return true;
      }
      return send(null, key);
    },
    flush: async () => idle(),
    async watch(refresh) {
      watchers.add(refresh);
      return () => {
        watchers.delete(refresh);
      };
    },
  };

  async function send(action: string | null, select?: string) {
    if (!idle()) return false;
    const { frame, values } = store.getState();
    store.setState({ pending: true, failure: undefined });
    try {
      let key = select ?? frame?.record?.key;
      if (collection && !key) {
        const page = await api.list('', 'recent', 0, 1);
        if (disposed) return false;
        key = (page.total === 0 ? await api.create(name) : page.items[0]).key;
      }
      if (disposed) return false;
      const event: ViewEvent<unknown> = {
        state: collection ? null : (frame?.state ?? null),
        action,
        values: action === null ? {} : values,
      };
      const result = await invoke<Frame>('plugin_view_event', {
        id,
        digest,
        event,
        ...(collection && {
          record: { key, revision: action === null ? null : frame?.record?.revision },
        }),
      });
      if (disposed) return false;
      if (collection && (!result.record || result.record.key !== key)) throw Error('invalid');
      const next = Object.fromEntries(
        result.blocks.flatMap((b) => (b.type === 'field' ? [[b.key, b.value]] : []))
      );
      store.setState({ frame: result, values: next, pending: false });
      if (collection && !collection.getState()) collection.setState(api, true);
      watchers.forEach((refresh) => refresh());
      return true;
    } catch (error) {
      if (disposed) return false;
      // When routing fails, the sidebar reconciles the URL with the prior
      // selection. Do not turn retry into an action on the wrong record.
      if (select && select !== current()?.key) store.setState({ pending: false });
      else store.setState({ pending: false, failure: { action, reason: String(error) } });
      return false;
    }
  }
  return {
    store,
    collection,
    send,
    attach() {
      if (!started) {
        started = true;
        void send(null);
      }
      return () => {};
    },
    canClose: idle,
    dispose() {
      disposed = true;
      watchers.clear();
      collection?.setState(null, true);
      store.setState({ values: {}, pending: false }, true);
    },
  };
}

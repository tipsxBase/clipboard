import type { ReactNode } from 'react';
import type { Activity, CollectionClient } from './collection';
import type { StoreApi } from 'zustand/vanilla';
import { createStore } from 'zustand/vanilla';

// Internal host adapters only. Plugin code must never run in the React document.
// Sessions retain their own data across detach/attach; only one surface is attached.
export interface ViewSession {
  panel?: ReactNode;
  collection?: StoreApi<CollectionClient | null>;
  attach: (surface: HTMLElement) => () => void;
  canClose?: () => boolean | Promise<boolean>;
  dispose: () => void;
}

export interface ViewDefinition {
  installation: string;
  activity?: Activity;
  view: string;
  resource?: string;
  title: string;
  create: () => ViewSession;
}

// Revocation can precede React cleanup. Detach native content before disposal.
function managedSession(session: ViewSession): ViewSession {
  let detach: (() => void) | undefined;
  let disposed = false;
  return {
    panel: session.panel,
    collection: session.collection,
    attach(surface) {
      if (disposed || detach) throw new Error('Inactive or already mounted view');
      const release = session.attach(surface);
      detach = release;
      return () => {
        if (detach !== release) return;
        detach = undefined;
        release();
      };
    },
    canClose: () => session.canClose?.() ?? true,
    dispose() {
      if (disposed) return;
      disposed = true;
      const release = detach;
      detach = undefined;
      try {
        release?.();
      } finally {
        session.dispose();
      }
    },
  };
}

interface Entry extends ViewDefinition {
  id: string;
  session?: ViewSession;
}

interface Snapshot {
  entries: readonly Entry[];
  recent: readonly string[];
}

export const viewPath = (id: string) => '/extensions/' + encodeURIComponent(id);

export function createWorkspace() {
  const store = createStore<Snapshot>(() => ({ entries: [], recent: [] }));
  const closing = new Set<string>();
  const find = (id: string) => store.getState().entries.find((entry) => entry.id === id);
  let source = '/';

  function remove(entry: Entry, revoke: boolean) {
    // Rotate the route even for an ordinary close. Old history cannot reopen a
    // session or refer to another installation that reused the same local name.
    const { session, ...definition } = entry;
    store.setState(({ entries, recent }) => ({
      entries: revoke
        ? entries.filter((item) => item !== entry)
        : entries.map((item) =>
            item === entry ? { ...definition, id: crypto.randomUUID() } : item
          ),
      recent: recent.filter((id) => id !== entry.id),
    }));
    session?.dispose();
  }

  function register(definition: ViewDefinition) {
    const { installation, view, resource } = definition;
    if (!installation.trim() || !view.trim() || !definition.title.trim())
      throw new Error('Invalid workspace view');
    const matches = (item: Entry) =>
      item.installation === installation && item.view === view && item.resource === resource;
    if (store.getState().entries.some(matches)) throw new Error('Duplicate workspace view');
    const id = crypto.randomUUID();
    store.setState(({ entries }) => ({ entries: [...entries, { ...definition, id }] }));
    let disposed = false;
    return {
      get path() {
        const current = !disposed && store.getState().entries.find(matches);
        return current ? viewPath(current.id) : null;
      },
      unregister() {
        if (disposed) return;
        disposed = true;
        const current = store.getState().entries.find(matches);
        if (current) remove(current, true);
      },
    };
  }

  // Called only after React Router has committed navigation and any blocker has allowed it.
  function activate(id: string) {
    const entry = find(id);
    if (!entry || store.getState().recent[0] === id) return;
    const session = entry.session ?? managedSession(entry.create());
    if (find(id) !== entry) {
      if (!entry.session) session.dispose();
      return;
    }
    store.setState(({ entries, recent }) => ({
      entries: entries.map((item) => (item === entry ? { ...entry, session } : item)),
      recent: [id, ...recent.filter((key) => key !== id)],
    }));
  }

  async function close(id: string) {
    const entry = find(id);
    if (!entry?.session || closing.has(id)) return false;
    closing.add(id);
    try {
      if (entry.session.canClose && !(await entry.session.canClose())) return false;
      const current = find(id);
      if (!current || current.session !== entry.session) return false;
      remove(current, false);
      return true;
    } finally {
      closing.delete(id);
    }
  }

  return {
    store,
    register,
    activate,
    close,
    rememberModule(path: string) {
      if (['/', '/knowledge', '/knowledge/trash', '/chat', '/plugins'].includes(path)) source = path;
    },
    get source() {
      return source;
    },
  };
}

export const workspace = createWorkspace();

import type { Contributions } from '../workspace/collection';
import { Channel, invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { offline, verifySource } from '../../../plugin-sdk/market';
import type { RegistryEntry } from '../../../plugin-sdk/catalog';
import { validateEntry, type PackageEntry } from '../../../plugin-sdk/signed';
import bundled from '../../../website/static/plugins/index.json';

const initial = offline(bundled);
export const catalog = initial.rows;
const files = import.meta.glob('../../../website/static/plugins/*.js', {
  query: '?raw',
  import: 'default',
});
export type CatalogEntry = RegistryEntry | PackageEntry;
export interface LocalPlugin {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  digest: string;
  versions: string[];
  contributes?: Contributions;
}
type Request =
  | { action: 'enable'; id: string; digest: string }
  | { action: 'disable' | 'uninstall'; id: string }
  | { action: 'switch'; id: string; version: string }
  | { action: 'install'; source: string };

export async function marketSource(row: RegistryEntry) {
  const load = files['../../../website/static/plugins/' + row.url];
  if (!load) throw Error('missing');
  return verifySource(row, (await load()) as string);
}

interface Store {
  market: { rows: CatalogEntry[]; online: boolean; views: PackageEntry[] };
  refreshFailed: boolean;
  refreshing: boolean;
  refreshMarket: (cached?: boolean) => Promise<void>;
  entries: LocalPlugin[];
  busy: boolean;
  download: { id: string; percent: number } | null;
  error: string | null;
  update: (input?: Request | CatalogEntry) => Promise<void>;
}

export const useLocalPlugins = create<Store>((set, get) => ({
  market: { rows: initial.rows, online: false, views: [] },
  refreshFailed: false,
  refreshing: false,
  async refreshMarket(cached = false) {
    if (get().refreshing || (!cached && get().busy)) return;
    set({ refreshing: true, refreshFailed: false });
    try {
      const entries = await invoke<PackageEntry[] | null>('plugin_market', { cached });
      if (!entries && cached) return;
      if (!Array.isArray(entries)) throw Error('invalid');
      for (const row of entries) validateEntry(row);
      const views = entries.filter((row) => row.publisher === 'clipo');
      const rows = entries.filter((row) => row.publisher !== 'clipo');
      set({ market: { views, rows, online: true } });
    } catch {
      set({ refreshFailed: true });
    } finally {
      set({ refreshing: false });
    }
  },
  entries: [],
  busy: false,
  download: null,
  error: null,
  async update(input) {
    if (get().busy || (get().refreshing && input && 'sha256' in input)) return;
    set({ busy: true, error: null });
    try {
      let action: Request | null = null;
      if (input) {
        if ('sha256' in input && 'contentSha256' in input) {
          if (!get().market.rows.includes(input)) throw Error('integrity');
          const progress = new Channel<number>();
          set({ download: { id: input.id, percent: 0 } });
          progress.onmessage = (percent) => {
            if (get().download?.id === input.id) set({ download: { id: input.id, percent } });
          };
          const entries = await invoke<LocalPlugin[]>('download_text_plugin', {
            progress,
            id: input.id,
            version: input.version,
          });
          set({ entries });
          return;
        }
        action =
          'sha256' in input ? { action: 'install', source: await marketSource(input) } : input;
      }
      const entries = await invoke<LocalPlugin[]>('local_plugins', { action });
      set({ entries });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const key = ['unsupported', 'conflict', 'manifest', 'size', 'integrity', 'network'].includes(
        reason
      )
        ? reason
        : 'failed';
      let entries: LocalPlugin[] = [];
      if (input && key !== 'unsupported') {
        try {
          entries = await invoke<LocalPlugin[]>('local_plugins', { action: null });
        } catch {
          // An unavailable installation list revokes access.
        }
      }
      set({ error: key, entries });
    } finally {
      set({ busy: false, download: null });
    }
  },
}));

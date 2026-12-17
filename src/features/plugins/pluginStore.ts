import { Channel, invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';

export type PluginStatus = 'available' | 'disabled' | 'enabled' | 'invalid' | 'missing';
export type PluginChange = 'install' | 'enable' | 'disable' | 'uninstall';

interface EditorInfo {
  status: PluginStatus;
  version: string | null;
  fallback: string | null;
}

interface PluginState {
  version: string | null;
  fallback: string | null;
  status: PluginStatus | null;
  error: boolean;
  busy: boolean;
  refresh: () => Promise<void>;
  importView: (rollback?: boolean) => Promise<void>;
  progress: number | null;
  download: (version: string) => Promise<void>;
  change: (action: PluginChange, file?: File) => Promise<void>;
}

const pluginStore = (plugin?: 'daily' | 'canvas' | 'drawio') =>
  create<PluginState>((set, get) => ({
    status: null,
    version: null,
    fallback: null,
    error: false,
    busy: false,
    async refresh() {
      if (get().busy) return;
      set({ busy: true });
      try {
        if (plugin === 'canvas' || plugin === 'drawio') {
          const release = await invoke<EditorInfo>('editor_release', { plugin });
          set({ ...release, error: false });
          return;
        }
        const status = await invoke<PluginStatus>('plugin_status', plugin ? { plugin } : {});
        set({ status, error: false });
      } catch {
        set({ status: null, error: true });
      } finally {
        set({ busy: false });
      }
    },
    progress: null,
    async download(version) {
      const { busy, status, version: current } = get();
      if (
        busy ||
        (plugin !== 'canvas' && plugin !== 'drawio') ||
        !(
          status === 'available' ||
          status === 'missing' ||
          (status === 'disabled' && current !== version)
        )
      )
        return;
      set({ busy: true, error: false, progress: 0 });
      try {
        const progress = new Channel<number>();
        progress.onmessage = (value) => {
          if (get().progress !== null) set({ progress: value });
        };
        const result = await invoke<EditorInfo>('download_plugin_view', {
          plugin,
          version,
          progress,
        });
        set({ ...result, error: false });
      } catch {
        set({ error: true });
      } finally {
        set({ busy: false, progress: null });
      }
    },
    async importView(rollback = false) {
      if (get().busy || (plugin !== 'canvas' && plugin !== 'drawio')) return;
      set({ busy: true });
      try {
        const release = await invoke<EditorInfo>(
          rollback ? 'rollback_plugin_view' : 'import_plugin_view',
          { plugin }
        );
        set({ ...release, error: false });
      } catch {
        set({ error: true });
      } finally {
        set({ busy: false });
      }
    },
    async change(action, file) {
      if ((plugin === 'canvas' || plugin === 'drawio') && action === 'install') return;
      if (get().busy) return;
      set({ busy: true });
      try {
        if (file && file.size > 256 * 1024) throw new Error('size');
        // Preserve the BOM and reject malformed UTF-8 so local byte equality survives IPC.
        const local = file
          ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
              await file.arrayBuffer()
            )
          : null;
        const status = await invoke<PluginStatus>('plugin_change', {
          action,
          local,
          ...(plugin && { plugin }),
        });
        set({
          status,
          error: false,
          ...((action === 'uninstall' || action === 'install') && {
            version: null,
            fallback: null,
          }),
        });
      } catch {
        set({ error: true });
      } finally {
        set({ busy: false });
      }
    },
  }));

export const usePluginStore = pluginStore();
export const useDailyStore = pluginStore('daily');
export const pluginStores = {
  json: usePluginStore,
  daily: useDailyStore,
  canvas: pluginStore('canvas'),
  drawio: pluginStore('drawio'),
};

import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';

export type PluginStatus = 'available' | 'disabled' | 'enabled' | 'invalid';
export type PluginChange = 'install' | 'enable' | 'disable' | 'uninstall';

interface PluginState {
  status: PluginStatus | null;
  error: boolean;
  busy: boolean;
  refresh: () => Promise<void>;
  change: (action: PluginChange, file?: File) => Promise<void>;
}

const pluginStore = (plugin?: 'daily') =>
  create<PluginState>((set, get) => ({
    status: null,
    error: false,
    busy: false,
    async refresh() {
      if (get().busy) return;
      set({ busy: true });
      try {
        const status = await invoke<PluginStatus>('plugin_status', plugin ? { plugin } : {});
        set({ status, error: false });
      } catch {
        set({ status: null, error: true });
      } finally {
        set({ busy: false });
      }
    },
    async change(action, file) {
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
        set({ status, error: false });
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
};

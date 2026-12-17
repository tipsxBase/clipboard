import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'checkFailed'
  | 'downloading'
  | 'verifying'
  | 'downloadFailed'
  | 'ready'
  | 'installing'
  | 'installFailed';

export interface UpdateStatus {
  revision: number;
  phase: UpdatePhase;
  version: string | null;
  downloaded: number;
  total: number | null;
  percent: number;
}

const initial: UpdateStatus = {
  revision: -1,
  phase: 'idle',
  version: null,
  downloaded: 0,
  total: null,
  percent: 0,
};

export type UpdatePrompt = 'download' | 'install';

export function useUpdater() {
  const [status, setStatus] = useState(initial);
  const [prompt, setPrompt] = useState<UpdatePrompt | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pending = useRef(false);
  const { phase, version } = status;

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    const apply = (next: UpdateStatus) => {
      if (disposed || !next) return;
      // The snapshot can arrive after a newer event, including after a WebView reload.
      setStatus((prev) => (next.revision > prev.revision ? next : prev));
    };
    async function subscribe() {
      const cleanup = await listen<UpdateStatus>('app-update-status', ({ payload }) =>
        apply(payload)
      );
      if (disposed) return cleanup();
      unlisten = cleanup;
      apply(await invoke<UpdateStatus>('app_update_status'));
    }
    void subscribe().catch((error) => console.error('Update subscription failed', error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    setPrompt(phase === 'ready' ? 'install' : null);
    setNotice(
      phase === 'current'
        ? 'updater.noUpdateAvailable'
        : phase === 'checkFailed' || phase === 'downloadFailed' || phase === 'installFailed'
          ? 'updater.' + phase
          : null
    );
  }, [phase, version]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function request(action: 'check' | UpdatePrompt) {
    if (pending.current) return;
    pending.current = true;
    setNotice(null);
    try {
      if (action === 'check') await invoke('check_app_update');
      else
        await invoke(action === 'download' ? 'download_app_update' : 'install_app_update', {
          version,
        });
    } catch {
      // A command can fail before the backend has emitted a status (e.g. IPC failure).
      // Don't undo a newer transition if this request was stale.
      const failed = `${action}Failed` as const;
      setStatus((prev) => (prev.revision === status.revision ? { ...prev, phase: failed } : prev));
      setNotice('updater.' + failed);
    } finally {
      pending.current = false;
    }
  }

  function activate() {
    switch (phase) {
      case 'idle':
      case 'current':
      case 'checkFailed':
        void request('check');
        break;
      case 'available':
      case 'downloadFailed':
        setPrompt('download');
        break;
      case 'ready':
      case 'installFailed':
        setPrompt('install');
        break;
    }
  }

  function confirm() {
    setPrompt(null);
    if (!version) return;
    if (prompt === 'download' && (phase === 'available' || phase === 'downloadFailed')) {
      void request('download');
    }
    if (prompt === 'install' && (phase === 'ready' || phase === 'installFailed')) {
      void request('install');
    }
  }

  return { status, prompt, notice, activate, confirm, dismiss: () => setPrompt(null) };
}

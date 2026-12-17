import { createStore } from 'zustand/vanilla';
import { collectionClient, type CollectionClient } from './collection';
import { invoke } from '@tauri-apps/api/core';
import type { ViewSession } from './registry';

function bounds(surface: HTMLElement) {
  if (
    !surface.isConnected ||
    document.hidden ||
    document.querySelector('[role="dialog"], [role="alertdialog"], [data-board-blocked="true"]')
  )
    return null;
  const rect = surface.getBoundingClientRect();
  const x = Math.max(0, Math.ceil(rect.left));
  const y = Math.max(0, Math.ceil(rect.top));
  const width = Math.floor(Math.min(innerWidth, rect.right)) - x;
  const height = Math.floor(Math.min(innerHeight, rect.bottom)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

const emptyRecords = {
  drawio: () =>
    '<mxfile><diagram name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>',
  canvas: () => JSON.stringify({ type: 'excalidraw', version: 2, elements: [], files: {} }),
};
export type EditorPlugin = keyof typeof emptyRecords;

export function boardSession(
  failed: string,
  retry: string,
  managed = false,
  plugin: EditorPlugin = 'canvas'
): ViewSession {
  const collection = managed ? createStore<CollectionClient | null>(() => null) : undefined;
  let surface: HTMLElement | undefined;
  let id: string | undefined;
  let ready = false;
  let sequence = 0;
  let error = false;
  let previous: string | undefined;

  function close() {
    const current = id;
    id = undefined;
    ready = false;
    collection?.setState(null, true);
    previous = undefined;
    if (current) void invoke('board_close', { id: current }).catch(console.error);
  }

  function showError() {
    if (!surface) return;
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    message.textContent = failed;
    const button = document.createElement('button');
    button.className = 'text-primary underline';
    button.textContent = retry;
    button.onclick = () => {
      error = false;
      surface?.replaceChildren();
      open();
    };
    surface.replaceChildren(message, button);
  }

  function fail(current: string) {
    if (current !== id) return;
    close();
    error = true;
    showError();
  }

  function layout() {
    if (!id || !ready) return;
    const rect = surface ? bounds(surface) : null;
    const key = JSON.stringify(rect);
    if (key === previous) return;
    previous = key;
    const current = id;
    void invoke('board_layout', { id, sequence: ++sequence, bounds: rect }).catch(() =>
      fail(current)
    );
  }

  function open() {
    if (error) return showError();
    if (id) return layout();
    const current = crypto.randomUUID();
    id = current;
    void invoke('board_open', { id, plugin })
      .then(() => {
        if (current !== id) {
          // A close can arrive before the asynchronous Rust command reserves its slot.
          void invoke('board_close', { id: current }).catch(console.error);
          return;
        }
        ready = true;
        collection?.setState(
          collectionClient(current, emptyRecords[plugin], () =>
            invoke<boolean>('board_flush', { id: current })
          ),
          true
        );
        layout();
      })
      .catch(() => fail(current));
  }

  return {
    collection,
    attach(target) {
      surface = target;
      const resize = new ResizeObserver(layout);
      resize.observe(target);
      const dialogs = new MutationObserver(layout);
      dialogs.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-board-blocked', 'role'],
      });
      window.addEventListener('resize', layout);
      window.addEventListener('scroll', layout, true);
      document.addEventListener('visibilitychange', layout);
      window.addEventListener('pagehide', close);
      open();
      return () => {
        resize.disconnect();
        dialogs.disconnect();
        window.removeEventListener('resize', layout);
        window.removeEventListener('scroll', layout, true);
        document.removeEventListener('visibilitychange', layout);
        window.removeEventListener('pagehide', close);
        surface = undefined;
        layout();
      };
    },
    async canClose() {
      if (!ready || !id) return true;
      return invoke<boolean>('board_flush', { id });
    },
    dispose: close,
  };
}

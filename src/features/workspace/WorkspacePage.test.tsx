// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { useLocalPlugins, type LocalPlugin } from '../plugins/localStore';
import { registerStandaloneViews } from './StandaloneView';
import { manifest, render as checklist } from '../../../plugin-sdk/checklist';
import { createStore } from 'zustand/vanilla';
import type { CollectionClient } from './collection';
import { StrictMode, act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider, useBlocker } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PluginsPage } from '@/features/plugins/PluginSettings';
import { WorkspaceRail } from '@/components/WorkspaceRail';
import { WorkspacePage } from './WorkspacePage';
import { workspace, type ViewDefinition } from './registry';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: { title: string }) => key + (args?.title ?? ''),
  }),
}));

function DirtyNote() {
  const guard = useBlocker(true);
  return guard.state === 'blocked' ? (
    <button onClick={guard.reset}>Stay</button>
  ) : (
    <span>Draft</span>
  );
}

let root: ReturnType<typeof createRoot>;
let router: ReturnType<typeof createMemoryRouter>;
const cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  workspace.rememberModule('/chat');
});
afterEach(async () => {
  await act(async () => root.unmount());
  router?.dispose();
  cleanups.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function register(title: string, canClose = (): boolean | Promise<boolean> => true) {
  const dispose = vi.fn();
  const detach = vi.fn();
  const create = vi.fn(() => ({
    attach(el: HTMLElement) {
      el.textContent = title;
      return detach;
    },
    dispose,
    canClose,
  }));
  const definition: ViewDefinition = {
    installation: 'installer',
    view: 'board',
    resource: 'private/' + title,
    title,
    create,
  };
  const handle = workspace.register(definition);
  cleanups.push(handle.unregister);
  return { handle, create, dispose, detach, definition, path: handle.path! };
}

function Shell({ resizeSidebar }: { resizeSidebar: (delta: number) => void }) {
  const [sidebarCollapsed, setCollapsed] = useState(false);
  return (
    <>
      <WorkspaceRail />
      <button id="toggle" onClick={() => setCollapsed(!sidebarCollapsed)} />
      <Outlet context={{ sidebarCollapsed, resizeSidebar }} />
    </>
  );
}

async function render(path: string, resizeSidebar = vi.fn()) {
  router = createMemoryRouter(
    [
      {
        path: '/',
        element: <Shell resizeSidebar={resizeSidebar} />,
        children: [
          { path: 'chat', element: <span>Chat</span> },
          { path: 'plugins', element: <PluginsPage /> },
          { path: 'knowledge', element: <DirtyNote /> },
          { path: 'extensions/:instanceId?', element: <WorkspacePage /> },
        ],
      },
    ],
    { initialEntries: [path] }
  );
  await act(async () =>
    root.render(
      <StrictMode>
        <RouterProvider router={router} />
      </StrictMode>
    )
  );
}
async function click(selector: string) {
  const element = document.querySelector<HTMLElement>(selector)!;
  expect(element).toBeTruthy();
  await act(async () => element.click());
}
const close = (title: string) => click('[aria-label="workspace.close' + title + '"]');
const active = () => document.querySelector('[role="region"]')?.textContent;

it('does not create an extension entry when nothing is installed', async () => {
  await render('/chat');
  expect(document.querySelector('a[href="/extensions"]')).toBeNull();
});

it('keeps a blocked draft and never creates a session on cancelled navigation', async () => {
  const a = register('A');
  await render('/knowledge');
  await act(async () => router.navigate(a.path));
  expect(document.body.textContent).toContain('Stay');
  await click('button');
  expect(router.state.location.pathname).toBe('/knowledge');
  expect(active()).toBeUndefined();
  expect(a.create).not.toHaveBeenCalled();
  expect(workspace.store.getState().recent).toEqual([]);
});

it('shares a session across history, handles close refusal, MRU and last close', async () => {
  let allow = false;
  const a = register('A', () => allow),
    b = register('B');
  expect(() => workspace.register(a.definition)).toThrow(/Duplicate/);
  expect(a.path).not.toContain('private');
  await render('/chat');
  await click('a[href="/plugins"]');
  expect(document.querySelector('.workspace-rail a[href="/extensions"]')).toBeNull();
  expect(a.create).not.toHaveBeenCalled();
  await click('a[href="' + a.path + '"]');
  await act(async () => router.navigate(b.path));
  await act(async () => router.navigate(-1));
  expect(active()).toBe('A');
  await act(async () => router.navigate(1));
  expect(active()).toBe('B');
  expect(a.create).toHaveBeenCalledOnce();
  await close('B');
  expect(active()).toBe('A');
  expect(b.dispose).toHaveBeenCalledOnce();
  expect(b.handle.path).not.toBe(b.path);
  await close('A');
  expect(active()).toBe('A');
  allow = true;
  await close('A');
  expect(router.state.location.pathname).toBe('/chat');
  expect(a.dispose).toHaveBeenCalledOnce();
});

it('does not steal focus after a delayed close and invalidates revoked routes', async () => {
  let resolve!: (allowed: boolean) => void;
  const a = register(
    'A',
    () =>
      new Promise<boolean>((done) => {
        resolve = done;
      })
  );
  const b = register('B');
  await render(a.path);
  await close('A');
  await act(async () => router.navigate(b.path));
  await act(async () => resolve(true));
  expect(active()).toBe('B');
  expect(a.dispose).toHaveBeenCalledOnce();
  await act(async () => b.handle.unregister());
  expect(b.dispose).toHaveBeenCalledOnce();
  expect(b.handle.path).toBeNull();
  expect(document.body.textContent).toContain('workspace.unavailable');
  await act(async () => router.navigate(-1));
  expect(document.body.textContent).toContain('workspace.unavailable');
  expect(a.create).toHaveBeenCalledOnce();
  await click('section a[href="/chat"]');
  expect(router.state.location.pathname).toBe('/chat');
});

it('releases the attached surface exactly once before disposal even during a close prompt', async () => {
  let finish!: (allow: boolean) => void;
  const guard = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      })
  );
  const tab = register('Review', guard);
  await render(tab.path);
  await close('Review');
  await close('Review');
  expect(guard).toHaveBeenCalledOnce();
  const count = tab.detach.mock.calls.length;
  await act(async () => tab.handle.unregister());
  expect(tab.detach).toHaveBeenCalledTimes(count + 1);
  expect(tab.detach.mock.invocationCallOrder[count]).toBeLessThan(
    tab.dispose.mock.invocationCallOrder[0]
  );
  await act(async () => finish(true));
  expect(tab.dispose).toHaveBeenCalledOnce();
  expect(router.state.location.pathname).toBe(tab.path);
  expect(active()).toBeUndefined();
});

it('keeps unavailable history inert after re-registration under the same name', async () => {
  const old = register('Board');
  await render(old.path);
  await act(async () => old.handle.unregister());
  let next!: ReturnType<typeof register>;
  await act(async () => {
    next = register('Board');
  });
  expect(next.path).not.toBe(old.path);
  expect(next.create).not.toHaveBeenCalled();
  await act(async () => router.navigate(next.path));
  expect(active()).toBe('Board');
  expect(next.create).toHaveBeenCalledOnce();
  await act(async () => router.navigate(-1));
  expect(active()).toBeUndefined();
  expect(old.create).toHaveBeenCalledOnce();
});

function registerCollection() {
  let selected = 'a';
  let refresh = () => {};
  const dispose = vi.fn();
  const rows = [
    { key: 'a', revision: 'v1', summary: 'Alpha' },
    { key: 'b', revision: 'v2', summary: 'Beta' },
  ];
  const api = {
    list: vi.fn(async () => ({ items: rows, total: rows.length, selected })),
    watch: vi.fn(async (fn: () => void) => {
      refresh = fn;
      return dispose;
    }),
    select: vi.fn(async (key: string) => {
      selected = key;
      return true;
    }),
    flush: vi.fn(async () => true),
    create: vi.fn(),
    get: vi.fn(),
    update: vi.fn(),
    duplicate: vi.fn(),
    rename: vi.fn(),
    delete: vi.fn(async () => null),
  };
  const collection = createStore<CollectionClient | null>(() => api);
  const handle = workspace.register({
    installation: 'test',
    view: 'draw',
    activity: { title: 'Drawing', icon: 'pencil-ruler' },
    title: 'Drawing',
    create: () => ({ collection, attach: () => () => {}, dispose: vi.fn() }),
  });
  cleanups.push(handle.unregister);
  return { api, handle, dispose, notify: () => refresh() };
}

it('uses the activity title as the tooltip for a plugin rail icon', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
  const { handle } = registerCollection();
  await render(handle.path!);
  const icon = document.querySelector<HTMLElement>('.workspace-rail a[aria-label="Drawing"]')!;
  expect(icon.hasAttribute('title')).toBe(false);
  await act(async () => {
    icon.dispatchEvent(
      Object.assign(new MouseEvent('pointermove', { bubbles: true }), { pointerType: 'mouse' })
    );
    // Radix schedules hover opening even when the delay is zero.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Drawing');
});

it('keeps the editor mounted when the shared sidebar resizes or collapses', async () => {
  const { handle } = registerCollection();
  const resize = vi.fn();
  await render(handle.path!, resize);
  const sidebar = document.querySelector<HTMLElement>('#workspace-sidebar')!;
  const content = document.querySelector('.workspace-content')!;
  const surface = content.querySelector('[role="region"]');
  expect(surface).toBeTruthy();
  expect(sidebar.parentElement).toBe(content.parentElement);
  const actions = sidebar.querySelector('h2')!.parentElement!.querySelectorAll('button');
  expect(actions).toHaveLength(1);
  expect(actions[0].textContent).toBe('workspace.create');
  const divider = sidebar.nextElementSibling as HTMLElement;
  divider.setPointerCapture = vi.fn();
  const pointer = (type: string, clientX: number) =>
    divider.dispatchEvent(
      Object.assign(new MouseEvent(type, { bubbles: true, clientX }), {
        isPrimary: true,
        pointerId: 1,
      })
    );
  pointer('pointerdown', 240);
  pointer('pointermove', 270);
  pointer('pointerup', 270);
  expect(resize).toHaveBeenCalledWith(30);
  await click('#toggle');
  expect(sidebar.hidden).toBe(true);
  expect(sidebar.nextElementSibling).toBe(content);
  await click('#toggle');
  expect(sidebar.hidden).toBe(false);
  expect(document.querySelector('[role="region"]')).toBe(surface);
  expect(sidebar.querySelector('li [aria-current]')?.textContent).toBe('Alpha');
});

it('opens collections directly and removes the activity and subscription on revocation', async () => {
  const { handle, api, dispose, notify } = registerCollection();
  await render('/chat');
  expect(document.querySelector('a[href="/extensions"]')).toBeNull();
  await click('a[aria-label="Drawing"]');
  expect(document.querySelector('a[aria-label="Drawing"]')?.getAttribute('aria-current')).toBe(
    'page'
  );
  expect(document.querySelector('li [aria-current]')?.textContent).toBe('Alpha');
  expect(api.list).toHaveBeenLastCalledWith('', 'recent', 0, 25);
  api.list.mockClear();
  await act(async () => notify());
  expect(api.list).toHaveBeenCalledOnce();
  await act(async () => handle.unregister());
  expect(dispose).toHaveBeenCalled();
  expect(document.querySelector('a[aria-label="Drawing"]')).toBeNull();
  expect(document.body.textContent).toContain('workspace.unavailable');
});

it('guards row switches, restores history, and leaves the old record on save failure', async () => {
  const { handle, api } = registerCollection();
  await render(handle.path!);
  await click('li:nth-child(2) button');
  expect(api.select).toHaveBeenCalledWith('b');
  expect(router.state.location.search).toBe('?record=b');
  await act(async () => router.navigate(-1));
  expect(api.select).toHaveBeenLastCalledWith('a');
  api.select.mockResolvedValueOnce(false);
  await click('li:nth-child(2) button');
  expect(router.state.location.search).toBe('?record=a');
  expect(document.body.textContent).toContain('workspace.switchFailed');
});

it('deletes only the explicitly confirmed revision after flushing the editor', async () => {
  const { handle, api } = registerCollection();
  await render(handle.path!);
  await click('[aria-label="workspace.delete Beta"]');
  expect(api.delete).not.toHaveBeenCalled();
  await click('[role="dialog"] button[type="submit"]');
  expect(api.delete).toHaveBeenCalledWith({ key: 'b', revision: 'v2', summary: 'Beta' });
  expect(api.flush.mock.invocationCallOrder[0]).toBeLessThan(
    api.delete.mock.invocationCallOrder[0]
  );
});

it('reconciles back navigation while a selection is in flight', async () => {
  const { handle, api } = registerCollection();
  await render(handle.path!);
  let finish!: (ok: boolean) => void;
  api.select.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await click('li:nth-child(2) button');
  await act(async () => router.navigate(-1));
  await act(async () => finish(true));
  expect(api.select.mock.calls.map(([key]) => key)).toEqual(['b', 'a']);
  expect(document.querySelector<HTMLButtonElement>('li button')!.disabled).toBe(false);
});

it('keeps ordinary extensions grouped alongside a separately registered activity', async () => {
  registerCollection();
  const regular = register('Simple');
  await render('/extensions');
  expect(document.querySelector('a[aria-label="Drawing"]')).toBeTruthy();
  expect(document.querySelector('a[href="/extensions"]')).toBeTruthy();
  expect(document.querySelector('section a[href="' + regular.path + '"]')).toBeTruthy();
  expect(document.querySelector('section')?.textContent).not.toContain('Drawing');
});

function mountLocalView(activity = true, persistent = false) {
  const { id, name, version, contributes } = manifest;
  const item: LocalPlugin = {
    id,
    name,
    version,
    versions: [version],
    enabled: true,
    digest: 'v1',
    contributes: {
      activity: activity ? contributes.activity : undefined,
      view: { type: persistent ? 'collection' : 'standalone' },
    },
  };
  const previous = useLocalPlugins.getState();
  useLocalPlugins.setState({ entries: [item] });
  const unregister = registerStandaloneViews();
  cleanups.push(() => {
    unregister();
    useLocalPlugins.setState(previous);
    vi.mocked(invoke).mockReset();
  });
  return item;
}

it('opens authorized standalone views lazily and retains a form across navigation and unrelated changes', async () => {
  const item = mountLocalView();
  const mock = vi.mocked(invoke);
  mock.mockImplementation(
    async (_, args) =>
      checklist((args as { event: Parameters<typeof checklist>[0] }).event) as never
  );
  await render('/chat');
  expect(mock).not.toHaveBeenCalled();
  const open = () => click('a[aria-label="任务清单"]');
  await open();
  expect(mock).toHaveBeenCalledExactlyOnceWith('plugin_view_event', {
    id: item.id,
    digest: 'v1',
    event: { state: null, action: null, values: {} },
  });
  const field = () =>
    document.querySelector<HTMLInputElement>('form input[type="text"],form input:not([type])')!;
  const title = '<b>read notes</b>';
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), title);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(mock).toHaveBeenCalledTimes(1);
  await act(async () => router.navigate('/chat'));
  await act(async () =>
    useLocalPlugins.setState({
      entries: [{ ...item }, { ...item, id: 'another.disabled', enabled: false }],
    })
  );
  await open();
  expect(field().value).toBe(title);
  await click('form button[type=submit]');
  expect(active()).toContain(title);
  expect(document.querySelector('form b')).toBeNull();
  await click('form input[type=checkbox]');
  expect(active()).toContain('已完成 1 / 1');
  await close(item.name);
  await open();
  expect(active()).not.toContain(title);
  expect(mock).toHaveBeenLastCalledWith('plugin_view_event', {
    id: item.id,
    digest: 'v1',
    event: { state: null, action: null, values: {} },
  });
});

it('groups a view without an activity, retries a failed event and ignores replies after revocation', async () => {
  const item = mountLocalView(false);
  let finish!: (value: unknown) => void;
  const mock = vi
    .mocked(invoke)
    .mockRejectedValueOnce('execution_failed')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
  await render('/extensions');
  await click('a[href^="/extensions/"]');
  expect(active()).toContain('plugins.standaloneFailed');
  await click('[role=alert] button');
  expect(mock).toHaveBeenCalledTimes(2);
  await act(async () => useLocalPlugins.setState({ entries: [{ ...item, enabled: false }] }));
  await act(async () => finish({ state: null, blocks: [{ type: 'text', text: 'stale' }] }));
  expect(active()).toBeUndefined();
  expect(document.body.textContent).not.toContain('stale');
  expect(workspace.store.getState().entries).toHaveLength(0);
});

it('uses the shared collection sidebar and commits only actions against the displayed revision', async () => {
  const item = mountLocalView(true, true);
  const rows: {
    key: string;
    summary: string;
    revision: string;
    tasks: Parameters<typeof checklist>[0]['state'];
  }[] = [];
  let revision = 0;
  let fail = '';
  const mock = vi.mocked(invoke);
  mock.mockImplementation(async (command, args) => {
    const { request, event, record, id, digest } = args as {
      request?: { op: string; summary: string; value: string };
      event: Parameters<typeof checklist>[0];
      record: { key: string; revision: string | null };
      id: string;
      digest: string;
    };
    expect({ id, digest }).toEqual({ id: item.id, digest: item.digest });
    if (command === 'plugin_view_collection' && request) {
      if (request.op === 'list')
        return {
          items: rows.map(({ key, summary, revision }) => ({ key, summary, revision })),
          total: rows.length,
        } as never;
      expect(request.op).toBe('create');
      expect(request.value).toBe('null');
      const row: (typeof rows)[number] = {
        key: 'k' + rows.length,
        revision: String(++revision),
        summary: request.summary,
        tasks: null,
      };
      rows.push(row);
      return row as never;
    }
    expect(command).toBe('plugin_view_event');
    expect(event.state).toBeNull();
    const row = rows.find((r) => r.key === record.key)!;
    if (fail) throw fail;
    if (event.action !== null) expect(record.revision).toBe(row.revision);
    else expect(record.revision).toBeNull();
    const reply = checklist({ ...event, state: row.tasks });
    if (event.action !== null) {
      row.tasks = reply.state;
      row.revision = String(++revision);
    }
    return {
      ...reply,
      record: { key: row.key, summary: row.summary, revision: row.revision },
    } as never;
  });
  await render('/chat');
  const open = () => click('a[aria-label="任务清单"]');
  await open();
  expect(rows).toHaveLength(1);
  expect(document.querySelector('#workspace-sidebar li [aria-current]')?.textContent).toBe(
    item.name
  );
  const type = async (selector: string, value: string) => {
    const el = document.querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  await type('[role=region] input', 'first task');
  expect(rows[0].tasks).toBeNull();
  fail = 'quota';
  await click('[role=region] button[type=submit]');
  expect(active()).toContain('workspace.quota');
  expect(rows[0].tasks).toBeNull();
  fail = '';
  await click('[role=region] [role=alert] button');
  expect(active()).toContain('plugins.recordSaved');
  expect(rows[0].tasks).toEqual([{ title: 'first task', done: false }]);
  await click('[role=region] input[type=checkbox]');
  expect(rows[0].tasks?.[0].done).toBe(true);
  await click('#workspace-sidebar button');
  await type('[role=dialog] input', 'Second');
  await click('[role=dialog] button[type=submit]');
  expect(rows).toHaveLength(2);
  expect(active()).toContain('Second');
  expect(active()).not.toContain('first task');
  await click('#workspace-sidebar li:first-child button');
  expect(active()).toContain('已完成 1 / 1');
  fail = 'conflict';
  await click('[role=region] input[type=checkbox]');
  expect(active()).toContain('workspace.conflict');
  fail = '';
  await click('[role=region] [role=alert] button');
  expect(active()).toContain('已完成 1 / 1');
  await act(async () => useLocalPlugins.setState({ entries: [] }));
  await act(async () => router.navigate('/chat'));
  await act(async () => useLocalPlugins.setState({ entries: [item] }));
  await open();
  expect(rows).toHaveLength(2);
  expect(active()).toContain('first task');
});

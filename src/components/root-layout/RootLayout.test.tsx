// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen, type EventCallback } from '@tauri-apps/api/event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { RootLayout } from './index';
import { workspace } from '@/features/workspace/registry';
import { createStore } from 'zustand/vanilla';
import type { CollectionClient } from '@/features/workspace/collection';
import openCodeLicense from '../../../licenses/OpenCode-MIT.txt?raw';

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
});
vi.mock('@tauri-apps/api/core', async (original) => ({
  ...(await original<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ isMaximized: async () => false, onResized: async () => () => {} }),
}));
vi.mock('@tauri-apps/plugin-autostart', () => ({ isEnabled: async () => false }));
vi.mock('@/i18n/react', () => ({ default: { changeLanguage: async () => {} } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let savedDays: number | undefined;
let rejectWrite: boolean;
const listeners = new Map<string, EventCallback<unknown>>();
const emit = (event: string, payload?: unknown) =>
  act(async () => listeners.get(event)?.({ event, id: 0, payload }));
const updateDialog = () => document.querySelector('[role="dialog"]');
const railUpdate = () =>
  container.querySelector<HTMLButtonElement>('.workspace-rail [data-update-phase]')!;
const clickUpdate = () => act(async () => railUpdate().click());
const update = (revision: number, phase: string, extra = {}) =>
  emit('app-update-status', {
    revision,
    phase,
    version: '0.8.1',
    downloaded: 0,
    total: null,
    percent: 0,
    ...extra,
  });
const updateButton = (label: string) =>
  [...(updateDialog()?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent === label
  )!;
const field = () => document.querySelector<HTMLInputElement>('#knowledge-trash-retention-days')!;
const saveButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>('main footer button')].find(
    (button) => button.textContent === 'settings.save'
  )!;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  savedDays = undefined;
  rejectWrite = false;
  listeners.clear();
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    listeners.set(event, handler as EventCallback<unknown>);
    return () => listeners.delete(event);
  });
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === 'rail_tooltip') return true;
      if (command === 'app_update_status') return { revision: 0, phase: 'idle', version: null };
      if (command === 'get_config') {
        return {
          shortcut: 'CommandOrControl+Shift+V',
          max_history_size: 20,
          language: 'en',
          theme: 'light',
          knowledge_trash_retention_days: savedDays,
        };
      }
      if (command === 'save_config') {
        if (rejectWrite) throw new Error('Write failed');
        if (args && 'knowledgeTrashRetentionDays' in args)
          savedDays = Number(args.knowledgeTrashRetentionDays);
        return;
      }
      if (command === 'get_rules' || command === 'local_plugins') return [];
      if (command === 'plugin_market') return null;
      if (command === 'plugin_status') return 'available';
      if (command === 'editor_release') return { status: 'available', versions: [] };
      if (command === 'check_screen_recording_permission') return true;
      return false;
    });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const router = createMemoryRouter([
    {
      path: '/',
      element: <RootLayout />,
      children: [
        { path: 'extensions/:instanceId' },
        { path: 'settings/:section', element: <SettingsPage /> },
      ],
    },
  ]);
  await act(async () => root.render(<RouterProvider router={router} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const openSettings = () =>
  act(async () => {
    container.querySelector<HTMLButtonElement>('button[aria-label="actions.settings"]')!.click();
  });
const category = (section: string) =>
  act(async () =>
    container.querySelector<HTMLAnchorElement>('a[href="/settings/' + section + '"]')!.click()
  );
const enterDays = (value: string) =>
  act(async () => {
    const input = field();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

it('prevents file drops from navigating the workspace', () => {
  const main = container.querySelector('main')!;
  const drop = (types: string[]) => {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types } });
    return main.dispatchEvent(event);
  };

  expect(drop(['Files'])).toBe(false);
  expect(drop(['text/plain'])).toBe(true);
});

it('keeps automatic checks silent and reports no updates for a manual check', async () => {
  expect(railUpdate().getAttribute('aria-label')).toBe('updater.check');
  await update(1, 'checking');
  await update(2, 'idle');
  expect(container.querySelector('[role="status"]')).toBeNull();
  await clickUpdate();
  expect(invoke).toHaveBeenCalledWith('check_app_update');
  await update(3, 'checking');
  expect(railUpdate().getAttribute('aria-disabled')).toBe('true');
  await clickUpdate();
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'check_app_update')).toHaveLength(
    1
  );
  await update(4, 'current');
  expect(container.querySelector('[role="status"]')?.textContent).toBe('updater.noUpdateAvailable');
  expect(railUpdate().getAttribute('aria-label')).toBe('updater.check');
  expect(updateDialog()).toBeNull();
});

it('only shows the download hint on hover after a manual check', async () => {
  stubTooltipObserver();
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  await clickUpdate();
  await update(1, 'checking');
  await update(2, 'available');
  vi.mocked(invoke).mockClear();
  vi.useFakeTimers();
  try {
    await act(async () => {
      railUpdate().dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('rail_tooltip', {
      hint: expect.objectContaining({ text: 'updater.downloadNow', updatePhase: 'available' }),
    });
    expect(railUpdate().dataset.updatePhase).toBe('available');
    expect(updateDialog()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('requires confirmation, keeps the workspace usable, and only installs after explicit consent', async () => {
  await update(1, 'available');
  expect(railUpdate().getAttribute('aria-label')).toBe('updater.downloadNow');
  expect(updateDialog()).toBeNull();
  await clickUpdate();
  expect(updateDialog()?.textContent).toContain('updater.downloadTitle');
  await act(async () => updateButton('updater.cancel').click());
  expect(invoke).not.toHaveBeenCalledWith('download_app_update', expect.anything());
  await clickUpdate();
  await act(async () => updateButton('updater.confirmDownload').click());
  expect(invoke).toHaveBeenCalledWith('download_app_update', { version: '0.8.1' });
  await update(2, 'downloading');
  expect(updateDialog()).toBeNull();
  expect(container.querySelector('[data-board-blocked]')?.getAttribute('data-board-blocked')).toBe(
    'false'
  );
  const ring = () => railUpdate().querySelector('[role="progressbar"]')!;
  expect(ring().getAttribute('aria-valuenow')).toBeNull();
  await update(3, 'downloading', { downloaded: 16384 });
  expect(railUpdate().getAttribute('aria-label')).toContain('16 KB');
  await update(4, 'downloading', { downloaded: 32768, total: 104857600 });
  expect(railUpdate().getAttribute('aria-label')).toContain('32 KB / 100.0 MB · <1%');
  await update(5, 'downloading', { downloaded: 26214400, total: 104857600, percent: 25 });
  expect(ring().getAttribute('aria-valuenow')).toBe('25');
  expect(ring().querySelector('[stroke-dashoffset]')?.getAttribute('stroke-dashoffset')).toBe('75');
  await update(2, 'available');
  await clickUpdate();
  expect(updateDialog()).toBeNull();
  expect(
    vi.mocked(invoke).mock.calls.filter(([name]) => name === 'download_app_update')
  ).toHaveLength(1);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="knowledge.collapseSidebar"]')!
      .click()
  );
  expect(container.querySelector('[data-sidebar="collapsed"]')).not.toBeNull();
  await update(6, 'verifying');
  expect(updateDialog()).toBeNull();
  await update(7, 'ready');
  expect(updateDialog()?.textContent).toContain('updater.readyTitle');
  await act(async () => updateButton('updater.later').click());
  expect(updateDialog()).toBeNull();
  expect(railUpdate().getAttribute('aria-label')).toBe('updater.installUpdate');
  await update(8, 'ready');
  expect(updateDialog()).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith('install_app_update', expect.anything());
  await clickUpdate();
  await act(async () => updateButton('updater.installRestart').click());
  expect(invoke).toHaveBeenCalledWith('install_app_update', { version: '0.8.1' });
});

it('offers a retry even if the command fails before reporting its first chunk', async () => {
  await update(1, 'available');
  await clickUpdate();
  vi.mocked(invoke).mockRejectedValueOnce(new Error('Request failed'));
  await act(async () => updateButton('updater.confirmDownload').click());
  expect(railUpdate().getAttribute('data-update-phase')).toBe('downloadFailed');
  expect(updateDialog()).toBeNull();
  await clickUpdate();
  expect(updateDialog()?.textContent).toContain('updater.downloadTitle');
});

it('retries the failed step and never silently starts another download', async () => {
  await update(1, 'checkFailed');
  await clickUpdate();
  expect(invoke).toHaveBeenCalledWith('check_app_update');
  await update(2, 'available');
  await clickUpdate();
  await act(async () => updateButton('updater.confirmDownload').click());
  await update(3, 'downloadFailed');
  expect(railUpdate().getAttribute('aria-label')).toBe('updater.downloadFailed');
  await clickUpdate();
  expect(
    vi.mocked(invoke).mock.calls.filter(([name]) => name === 'download_app_update')
  ).toHaveLength(1);
  await act(async () => updateButton('updater.confirmDownload').click());
  await update(4, 'downloading');
  expect(railUpdate().getAttribute('aria-label')).toBe('updater.preparingDownload');
  await update(5, 'ready');
  await act(async () =>
    updateDialog()!.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!.click()
  );
  expect(updateDialog()).toBeNull();
  await update(6, 'installFailed');
  expect(railUpdate().getAttribute('aria-label')).toBe('updater.installFailed');
  await clickUpdate();
  await act(async () => updateButton('updater.installRestart').click());
  expect(invoke).toHaveBeenCalledWith('install_app_update', { version: '0.8.1' });
  expect(
    vi.mocked(invoke).mock.calls.filter(([name]) => name === 'download_app_update')
  ).toHaveLength(2);
});

function stubTooltipObserver() {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
}

it.each(['canvas', 'drawio'])(
  'anchors native hints to each icon with the %s sidebar expanded or collapsed',
  async (editor) => {
    stubTooltipObserver();
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    let handle!: ReturnType<typeof workspace.register>;
    await act(async () => {
      handle = workspace.register({
        installation: 'clipo.' + editor,
        view: 'board',
        title: editor,
        activity: { title: editor, icon: 'network' },
        create: () => ({
          collection: createStore<CollectionClient | null>(() => null),
          attach: () => () => {},
          dispose: vi.fn(),
        }),
      });
      workspace.activate(workspace.store.getState().entries.find((e) => e.title === editor)!.id);
    });
    const button = (label: string) =>
      container.querySelector<HTMLElement>('[aria-label="' + label + '"]')!;
    try {
      await act(async () => button(editor).click());
      for (const toggle of ['knowledge.collapseSidebar', 'knowledge.expandSidebar']) {
        await act(async () => button(toggle).click());
        for (const label of [
          editor,
          'knowledge.tabClipboard',
          'plugins.title',
          'actions.settings',
          'updater.check',
        ]) {
          const icon = button(label);
          icon.getBoundingClientRect = () => new DOMRect(6, 120, 36, 36);
          await act(async () => icon.focus());
          expect(invoke).toHaveBeenLastCalledWith('rail_tooltip', {
            hint: {
              text: label,
              updatePhase: label === 'updater.check' ? 'idle' : undefined,
              right: 42,
              center: 138,
              viewportWidth: window.innerWidth,
              viewportHeight: window.innerHeight,
              dark: false,
            },
          });
          expect(container.querySelector('header')?.textContent).toBe(
            toggle === 'knowledge.collapseSidebar' ? editor : ''
          );
          expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(label);
          await act(async () => icon.blur());
          expect(invoke).toHaveBeenLastCalledWith('rail_tooltip', { hint: null });
        }
      }
      expect(invoke).not.toHaveBeenCalledWith('board_layout', expect.anything());
    } finally {
      await act(async () => handle.unregister());
    }
  }
);

it('drops superseded native hints and clears the last one on blur', async () => {
  stubTooltipObserver();
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  const [first, second, third] = container.querySelectorAll<HTMLElement>('.workspace-rail nav a');
  let settle!: (shown: boolean) => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      settle = resolve;
    })
  );
  await act(async () => first.focus());
  await act(async () => second.focus());
  await act(async () => third.focus());
  await act(async () => settle(true));
  const calls = () => vi.mocked(invoke).mock.calls.filter(([name]) => name === 'rail_tooltip');
  expect(calls()).toHaveLength(2);
  expect(calls()[1][1]).toMatchObject({ hint: { text: third.getAttribute('aria-label') } });
  await act(async () => {
    window.dispatchEvent(new Event('blur'));
  });
  expect(invoke).toHaveBeenLastCalledWith('rail_tooltip', { hint: null });
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

it('shows a single accessible tooltip for each rail icon without a native title', async () => {
  stubTooltipObserver();
  const controls = container.querySelectorAll<HTMLElement>('.workspace-rail :is(a, button)');
  expect(controls).toHaveLength(6);
  for (const control of controls) {
    expect(control.hasAttribute('title')).toBe(false);
    await act(async () => control.focus());
    const tips = document.querySelectorAll('[role="tooltip"]');
    expect(tips).toHaveLength(1);
    expect(tips[0].textContent).toBe(control.getAttribute('aria-label'));
    expect(control.getAttribute('aria-describedby')).toBe(tips[0].id);
    await act(async () => control.blur());
  }
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

it('groups plugins, settings and updates in order at the bottom of the rail', async () => {
  const settings = container.querySelector('button[aria-label="actions.settings"]')!;
  const plugins = settings.previousElementSibling!;
  expect(plugins.getAttribute('href')).toBe('/plugins');
  expect(plugins.previousElementSibling?.tagName).toBe('NAV');
  expect(settings.nextElementSibling?.querySelector('[data-update-phase]')).toBe(railUpdate());
  expect(railUpdate().parentElement?.nextElementSibling).toBeNull();
  await openSettings();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(container.querySelector('#settings-heading')?.textContent).toBe('settings.general');
  expect(container.querySelectorAll('#workspace-sidebar nav a')).toHaveLength(10);
  expect(saveButton()).toBeUndefined();
});

it('shows 30 days by default and sends the edited retention through Settings', async () => {
  await openSettings();
  await category('knowledge');
  expect(field()?.value).toBe('30');
  await enterDays('7');
  await act(async () => saveButton().click());
  expect(invoke).toHaveBeenCalledWith(
    'save_config',
    expect.objectContaining({
      knowledgeTrashRetentionDays: 7,
    })
  );
  expect(saveButton()).toBeUndefined();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="actions.goBack"]')!.click()
  );
  expect(field()).toBeNull();
  await openSettings();
  await category('knowledge');
  expect(field().value).toBe('7');
});

it('blocks invalid retention and preserves the new value when writing fails', async () => {
  await openSettings();
  await category('knowledge');
  for (const invalid of ['', '0', '366', '7.5']) {
    await enterDays(invalid);
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(saveButton().disabled).toBe(true);
  }
  expect(invoke).not.toHaveBeenCalledWith('save_config', expect.anything());
  rejectWrite = true;
  await enterDays('365');
  await act(async () => saveButton().click());
  expect(field().value).toBe('365');
  const alerts = Array.from(document.querySelectorAll('main [role="alert"]'));
  expect(alerts.map((alert) => alert.textContent)).toContain('toast.settingsSaveErrorWrite failed');
});

it('shows the full OpenCode notice under About Clipo and Third-party licenses', async () => {
  await openSettings();
  await category('about');
  const about = container.querySelector('main');
  const disclosure = about?.querySelector<HTMLDetailsElement>('details');
  expect(disclosure?.querySelector('summary')?.textContent).toBe('settings.thirdPartyLicenses');
  await act(async () => disclosure!.querySelector('summary')!.click());
  expect(disclosure?.open).toBe(true);
  expect(disclosure?.querySelector('pre')?.textContent).toBe(openCodeLicense);
});

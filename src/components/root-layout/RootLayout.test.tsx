// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen, type EventCallback } from '@tauri-apps/api/event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RootLayout } from './index';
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
const updateDialog = () => document.querySelector('[role="alertdialog"]');
const updateButton = (label: string) =>
  [...(updateDialog()?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent === label
  )!;
const field = () => document.querySelector<HTMLInputElement>('#knowledge-trash-retention-days')!;
const saveButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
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
  const router = createMemoryRouter([{ path: '/', element: <RootLayout /> }]);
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

it('opens the update dialog from the tray and keeps it open through retry and installation', async () => {
  const release = { current_version: '0.6.1', version: '0.6.3' };
  await emit('update-available', release);
  expect(updateDialog()?.textContent).toContain('v0.6.3');
  vi.mocked(invoke).mockRejectedValueOnce(new Error('Download interrupted'));
  await act(async () => updateButton('updater.downloadNow').click());
  expect(updateDialog()?.textContent).toContain('Download interrupted');

  await act(async () => updateButton('updater.retry').click());
  await emit('update-progress', { percent: 50 });
  await emit('update-available', release);
  expect(updateDialog()?.textContent).toContain('50%');
  await emit('update-installing');
  expect(updateDialog()?.textContent).toContain('updater.installing');
  await emit('update-installed');
  expect(updateDialog()?.textContent).toContain('updater.readyToRestart');
  await act(async () => updateButton('updater.restartNow').click());

  expect(
    vi.mocked(invoke).mock.calls.filter(([name]) => name === 'download_and_install_update')
  ).toHaveLength(2);
  expect(invoke).toHaveBeenCalledWith('restart_app');
});

it('shows 30 days by default and sends the edited retention through Settings', async () => {
  await openSettings();
  expect(field()?.value).toBe('30');
  await enterDays('7');
  await act(async () => saveButton().click());
  expect(invoke).toHaveBeenCalledWith(
    'save_config',
    expect.objectContaining({
      knowledgeTrashRetentionDays: 7,
    })
  );
  expect(field()).toBeNull();
  await openSettings();
  expect(field().value).toBe('7');
});

it('blocks invalid retention and preserves the new value when writing fails', async () => {
  await openSettings();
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
  const alerts = Array.from(document.querySelectorAll('[role="dialog"] [role="alert"]'));
  expect(alerts.map((alert) => alert.textContent)).toContain('toast.settingsSaveErrorWrite failed');
});

it('shows the full OpenCode notice under About Clipo and Third-party licenses', async () => {
  await openSettings();
  const aboutButton = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
  ).find((button) => button.textContent === 'settings.aboutClipo');
  expect(aboutButton).toBeDefined();
  await act(async () => aboutButton!.click());
  const about = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find(
    (dialog) =>
      dialog.querySelector('[data-slot="dialog-title"]')?.textContent === 'settings.aboutClipo'
  );
  const disclosure = about?.querySelector<HTMLDetailsElement>('details');
  expect(disclosure?.querySelector('summary')?.textContent).toBe('settings.thirdPartyLicenses');
  await act(async () => disclosure!.querySelector('summary')!.click());
  expect(disclosure?.open).toBe(true);
  expect(disclosure?.querySelector('pre')?.textContent).toBe(openCodeLicense);
});

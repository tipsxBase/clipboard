// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage';

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false }),
  });
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/i18n/react', () => ({ default: {} }));
vi.mock('@/hooks/useRules', () => ({
  useRules: () => ({ rules: [] as never[], loadRules: vi.fn() }),
}));
vi.mock('@/features/sync/SyncSettings', () => ({ SyncSettings: () => <input id="sync-draft" /> }));

it('keeps drafts across categories and guards navigation back to the original workspace', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const settings = {
    config: { shortcut: 'Cmd+V', max_history_size: 20 },
    refreshAutoStart: vi.fn(),
    stopRecordingShortcut: vi.fn(),
    stopRecordingScreenshotShortcut: vi.fn(),
  };
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: <Outlet context={{ settings }} />,
        children: [
          { path: 'settings/:section', element: <SettingsPage /> },
          { path: 'chat', element: <div>Chat</div> },
        ],
      },
    ],
    { initialEntries: ['/chat?id=7', '/settings/sync'] }
  );
  const click = (selector: string) =>
    act(async () => document.querySelector<HTMLElement>(selector)!.click());
  const select = (section: string) =>
    click('#workspace-sidebar a[href="/settings/' + section + '"]');
  const field = () => document.querySelector<HTMLInputElement>('#knowledge-trash-retention-days')!;
  try {
    await act(async () => root.render(<RouterProvider router={router} />));
    document.querySelector<HTMLInputElement>('#sync-draft')!.value = 'unfinished';
    for (const section of [
      'general',
      'appearance',
      'shortcuts',
      'screenshot',
      'clipboard',
      'ai',
      'automation',
      'about',
      'knowledge',
    ]) {
      await select(section);
      expect(router.state.location.pathname).toBe('/settings/' + section);
      expect(document.querySelector('#settings-heading')).toBeTruthy();
    }
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        field(),
        '366'
      );
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await select('sync');
    expect(document.querySelector<HTMLInputElement>('#sync-draft')!.value).toBe('unfinished');
    expect(document.querySelector('footer button[disabled]')?.textContent).toBe('settings.save');
    await click('footer a');
    expect(field().value).toBe('366');
    await act(async () => {
      await router.navigate(-1);
    });
    await click('[data-slot="alert-dialog-cancel"]');
    expect(field().value).toBe('366');
    await act(async () => {
      await router.navigate(-1);
    });
    await click('[data-slot="alert-dialog-action"]');
    expect(router.state.location).toMatchObject({ pathname: '/chat', search: '?id=7' });
  } finally {
    await act(async () => root.unmount());
    router.dispose();
    host.remove();
    vi.unstubAllGlobals();
  }
});

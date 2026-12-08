// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { WindowChrome } from './WindowChrome';
import { WorkspaceRail } from '../WorkspaceRail';

const nativeWindow = vi.hoisted(() => ({
  isMaximized: vi.fn(async () => false),
  onResized: vi.fn(async () => () => {}),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => nativeWindow }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let mount: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const openSettings = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  openSettings.mockClear();
  nativeWindow.isMaximized.mockClear();
  nativeWindow.onResized.mockClear();
  vi.mocked(invoke).mockReset().mockResolvedValue(null);
  mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount);
});

afterEach(async () => {
  await act(async () => root.unmount());
  mount.remove();
  vi.unstubAllGlobals();
});

async function openShell() {
  function Shell() {
    const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
    return (
      <>
        <WindowChrome
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
          workspaceLabel="当前模块"
        />
        <WorkspaceRail onOpenSettings={openSettings} />
        <Outlet />
      </>
    );
  }

  const router = createMemoryRouter([
    {
      element: <Shell />,
      children: [
        { path: '/', element: <h1>Clipboard</h1> },
        { path: '/knowledge', element: <h1>Knowledge</h1> },
        { path: '/chat', element: <h1>Chat</h1> },
      ],
    },
  ]);
  await act(async () => root.render(<RouterProvider router={router} />));
  return router;
}

const button = (label: string) =>
  mount.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

it('only enables valid directions and drops the forward branch after a new navigation', async () => {
  const router = await openShell();
  const back = () => button('actions.goBack');
  const forward = () => button('actions.goForward');
  const knowledge = () => mount.querySelector<HTMLAnchorElement>('a[href="/knowledge"]')!;

  expect(back().disabled).toBe(true);
  expect(forward().disabled).toBe(true);
  await act(async () => knowledge().click());
  expect(back().disabled).toBe(false);
  expect(forward().disabled).toBe(true);
  await act(async () => back().click());
  expect(router.state.location.pathname).toBe('/');
  expect(forward().disabled).toBe(false);
  await act(async () => forward().click());
  expect(router.state.location.pathname).toBe('/knowledge');
  await act(async () => back().click());
  await act(async () => knowledge().click());
  expect(forward().disabled).toBe(true);
});

it('moves Settings to the end of the icon rail and exposes the collapse state', async () => {
  await openShell();
  expect(mount.querySelector('header button[aria-label="actions.settings"]')).toBeNull();
  const settings = button('actions.settings');
  expect(settings.parentElement?.lastElementChild).toBe(settings);
  await act(async () => settings.click());
  expect(openSettings).toHaveBeenCalledOnce();

  expect(button('knowledge.collapseSidebar').getAttribute('aria-expanded')).toBe('true');
  expect(mount.querySelector('header')?.textContent).not.toContain('当前模块');
  await act(async () => button('knowledge.collapseSidebar').click());
  expect(button('knowledge.expandSidebar').getAttribute('aria-expanded')).toBe('false');
  expect(mount.querySelector('header')?.textContent).toContain('当前模块');
});

it.each(['Macintosh', 'Windows NT 10.0'])(
  'does not duplicate the native %s buttons',
  async (platform) => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(platform);
    try {
      await openShell();
      const labels = Array.from(mount.querySelectorAll('header button'), (control) =>
        control.getAttribute('aria-label')
      );
      expect(labels).toEqual(['knowledge.collapseSidebar', 'actions.goBack', 'actions.goForward']);
    } finally {
      userAgent.mockRestore();
    }
  }
);

it('does not query zoom state on macOS, where querying a frameless window can resize it', async () => {
  const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  try {
    await openShell();
    expect(nativeWindow.isMaximized).not.toHaveBeenCalled();
  } finally {
    userAgent.mockRestore();
  }
});

it.each([23, 19])(
  'aligns macOS workspace buttons to the native center at %d pt',
  async (center) => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
    vi.mocked(invoke).mockResolvedValue(center);
    try {
      await openShell();
      await act(async () => {
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('main_window_controls_center'));
      });
      expect(
        mount.querySelector('header')?.style.getPropertyValue('--workspace-native-control-center')
      ).toBe(`${center}px`);
    } finally {
      userAgent.mockRestore();
    }
  }
);

it('opens Chat from the workspace rail and marks the active menu item', async () => {
  const router = await openShell();
  const chat = mount.querySelector<HTMLAnchorElement>('a[href="/chat"]');
  expect(chat).not.toBeNull();
  await act(async () => chat?.click());
  expect(router.state.location.pathname).toBe('/chat');
  expect(chat?.getAttribute('aria-current')).toBe('page');
});

it('delegates macOS title-bar dragging and double clicks without marking buttons as drag regions', async () => {
  const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
  try {
    await openShell();
    const drag = () => mount.querySelector('.workspace-window-drag[data-tauri-drag-region]');
    expect(drag()).not.toBeNull();
    await act(async () => button('knowledge.collapseSidebar').click());
    expect(drag()).not.toBeNull();
    expect(mount.querySelector('button[data-tauri-drag-region]')).toBeNull();
  } finally {
    userAgent.mockRestore();
  }
});

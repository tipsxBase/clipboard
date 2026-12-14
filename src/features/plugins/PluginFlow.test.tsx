// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { PluginPreview } from './PluginPreview';
import { PluginSettings } from './PluginSettings';
import { WorkspaceProposal } from './WorkspaceProposal';
import { pluginStores, usePluginStore } from './pluginStore';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

let root: Root;
const entry = { id: 7, content: '[1]', kind: 'text', timestamp: '', note: 'private' };
const click = async (key: string) => {
  const button = [...document.querySelectorAll('button')].find((el) => el.textContent === key);
  expect(button?.disabled).toBe(false);
  await act(async () => button!.click());
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(invoke).mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  usePluginStore.setState({ status: null, busy: false, error: false });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('restores installation state and requests explicit grants before enabling', async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce('available')
    .mockResolvedValueOnce('disabled')
    .mockResolvedValueOnce('enabled')
    .mockResolvedValueOnce('disabled')
    .mockResolvedValueOnce('available');
  await usePluginStore.getState().refresh();
  await act(async () => root.render(<PluginSettings />));
  expect(pluginStores).not.toHaveProperty('selection');
  expect(document.body.textContent).not.toContain('plugins.selection');
  for (const action of ['install', 'enable', 'disable', 'uninstall']) {
    await click('plugins.' + action);
    expect(invoke).toHaveBeenLastCalledWith('plugin_change', { action, local: null });
  }
  expect(usePluginStore.getState().status).toBe('available');
});

it('renders output as text and only submits a token after confirmation', async () => {
  vi.mocked(invoke).mockResolvedValueOnce('<b>result</b>').mockResolvedValue(undefined);
  const done = vi.fn();
  await act(async () => root.render(<PluginPreview item={entry} close={vi.fn()} done={done} />));
  expect(document.querySelector('pre')?.textContent).toBe('<b>result</b>');
  expect(document.querySelector('pre b')).toBeNull();
  const token = (vi.mocked(invoke).mock.calls[0][1] as { token: string }).token;
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith('plugin_preview', { token, id: 7, text: '[1]' });
  await click('plugins.copy');
  expect(invoke).toHaveBeenLastCalledWith('plugin_confirm', { token });
  expect(done).toHaveBeenCalledOnce();
});

it('cancels a pending preview on unmount and ignores late replies', async () => {
  let resolve!: (text: string) => void;
  vi.mocked(invoke)
    .mockReturnValueOnce(
      new Promise<string>((done) => {
        resolve = done;
      })
    )
    .mockResolvedValue(undefined);
  await act(async () => root.render(<PluginPreview item={entry} close={vi.fn()} />));
  await act(async () => root.render(null));
  await act(async () => resolve('late'));
  expect(invoke).toHaveBeenLastCalledWith('plugin_cancel', { token: expect.any(String) });
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(document.querySelector('pre')).toBeNull();
});

it('offers formatting only on eligible entries and never reopens a revoked preview', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const { QuickActionMenu } = await import('@/components/QuickActionMenu');
  vi.mocked(invoke).mockResolvedValue('formatted');
  usePluginStore.setState({ status: 'enabled' });
  const openMenu = async () => {
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  };
  const format = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (node) => node.textContent === 'plugins.format'
    );
  await act(async () => root.render(<QuickActionMenu item={{ ...entry, is_sensitive: true }} />));
  await openMenu();
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(format()).toBeUndefined();
  await act(async () => root.render(<QuickActionMenu item={entry} />));
  await act(async () => format()!.click());
  expect(document.querySelector('pre')?.textContent).toBe('formatted');
  await act(async () => usePluginStore.setState({ status: 'disabled' }));
  await act(async () => usePluginStore.setState({ status: 'enabled' }));
  expect(document.querySelector('pre')).toBeNull();
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'plugin_preview')).toHaveLength(1);
});

it('dispatches one proposal under Strict Mode and confirms only the Rust token', async () => {
  const created = vi.fn();
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === 'workspace_preview')
      return { token: 'rust-token', title: '2026-12-14', text: '# 2026-12-14\n\n' };
    if (cmd === 'workspace_confirm') return 12;
  });
  const group = {
    id: 3,
    name: 'Daily',
    icon: 'folder',
    color: '',
    created_at: '',
    updated_at: '',
    sort_order: 0,
  };
  await act(async () =>
    root.render(
      <StrictMode>
        <WorkspaceProposal target={{ kind: 'daily', group, created }} close={vi.fn()} />
      </StrictMode>
    )
  );
  const calls = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'workspace_preview');
  expect(calls).toHaveLength(1);
  expect(calls[0][1]).toEqual({
    request: expect.any(String),
    target: { kind: 'daily', group: 3, name: 'Daily' },
  });
  expect(created).not.toHaveBeenCalled();
  await click('plugins.create');
  expect(invoke).toHaveBeenLastCalledWith('workspace_confirm', { token: 'rust-token' });
  expect(created).toHaveBeenCalledWith(12);
});

it('does not apply a selection after revocation', async () => {
  const replace = vi.fn();
  let authorized = true;
  vi.mocked(invoke)
    .mockResolvedValueOnce({ token: 'selection', title: null, text: 'ABC' })
    .mockResolvedValue(null);
  await act(async () =>
    root.render(
      <WorkspaceProposal
        target={{
          kind: 'selection',
          title: 'Test',
          authorized: () => authorized,
          selection: { text: 'abc', focus: vi.fn(), replace },
        }}
        close={vi.fn()}
      />
    )
  );
  expect(invoke).toHaveBeenCalledWith('workspace_preview', {
    request: expect.any(String),
    target: { kind: 'selection', text: 'abc' },
  });
  authorized = false;
  await click('plugins.apply');
  expect(replace).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
});

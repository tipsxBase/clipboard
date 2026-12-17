// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { boardSession } from './boardSession';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const call = vi.mocked(invoke);
const board = () => boardSession('failed', 'retry');
let surface: HTMLElement;
beforeEach(() => {
  call.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  surface = document.body.appendChild(document.createElement('div'));
  surface.getBoundingClientRect = () => new DOMRect(48, 82, 400, 300);
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('reuses one handshake, hides for dialogs and detaches, then destroys once', async () => {
  const session = board();
  session.attach(surface)();
  const detach = session.attach(surface);
  await Promise.resolve();
  const id = (call.mock.calls[0][1] as { id: string }).id;
  expect(call).toHaveBeenCalledTimes(2);
  const bounds = { x: 48, y: 82, width: 400, height: 300 };
  expect(call).toHaveBeenLastCalledWith('board_layout', { id, sequence: 1, bounds });
  const modal = document.createElement('div');
  modal.setAttribute('role', 'dialog');
  document.body.append(modal);
  await Promise.resolve();
  expect(call).toHaveBeenLastCalledWith('board_layout', { id, sequence: 2, bounds: null });
  modal.remove();
  await Promise.resolve();
  expect(call).toHaveBeenLastCalledWith('board_layout', { id, sequence: 3, bounds });
  detach();
  expect(call).toHaveBeenLastCalledWith('board_layout', { id, sequence: 4, bounds: null });
  session.dispose();
  session.dispose();
  expect(call).toHaveBeenCalledTimes(6);
  expect(call).toHaveBeenLastCalledWith('board_close', { id });
});

it('ignores a late handshake after revocation', async () => {
  const session = board();
  const release = session.attach(surface);
  release();
  session.dispose();
  await Promise.resolve();
  expect(call.mock.calls.map(([cmd]) => cmd)).toEqual(['board_open', 'board_close', 'board_close']);
});

it('retries after timeout with a fresh identity', async () => {
  call.mockRejectedValueOnce('timeout');
  const session = board();
  const detach = session.attach(surface);
  await vi.waitFor(() => expect(surface.textContent).toContain('failed'));
  surface.querySelector('button')!.click();
  await Promise.resolve();
  expect(call.mock.calls.map(([cmd]) => cmd)).toEqual([
    'board_open',
    'board_close',
    'board_open',
    'board_layout',
  ]);
  expect(call.mock.calls[0][1]).not.toEqual(call.mock.calls[2][1]);
  detach();
  session.dispose();
});

it('keeps a dirty tab alive when its save fails and checks again on retry', async () => {
  const session = board();
  const release = session.attach(surface);
  await Promise.resolve();
  call.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await session.canClose!()).toBe(false);
  expect(await session.canClose!()).toBe(true);
  expect(call.mock.calls.map(([cmd]) => cmd)).toEqual([
    'board_open',
    'board_layout',
    'board_flush',
    'board_flush',
  ]);
  release();
  session.dispose();
});

it('updates the same native view after sidebar resizing and collapse', async () => {
  let resize: () => void;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    }
  );
  const session = board();
  const detach = session.attach(surface);
  await Promise.resolve();
  const id = (call.mock.calls[0][1] as { id: string }).id;
  for (const [x, y] of [
    [332, 0],
    [372, 0],
    [48, 46],
  ]) {
    surface.getBoundingClientRect = () => new DOMRect(x, y, 900 - x, 600 - y);
    resize!();
    expect(call).toHaveBeenLastCalledWith(
      'board_layout',
      expect.objectContaining({
        id,
        bounds: { x, y, width: 900 - x, height: 600 - y },
      })
    );
  }
  expect(call.mock.calls.filter(([cmd]) => cmd === 'board_open')).toHaveLength(1);
  detach();
  session.dispose();
});

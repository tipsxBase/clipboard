// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScrollingCaptureControls } from './ScrollingCaptureControls';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => vi.unstubAllGlobals());

it('confirms from the combined preview and prevents duplicate confirmation requests', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ScrollingCaptureControls />));
    const button = host.querySelector<HTMLButtonElement>(
      '[aria-label="screenshot.scrollConfirm"]'
    )!;
    expect(button).not.toBeNull();
    await act(async () => button.click());
    expect(button.disabled).toBe(true);
    expect(
      vi.mocked(invoke).mock.calls.filter(([command]) => command === 'finish_scrolling_capture')
    ).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('renders later committed previews while ignoring stale snapshots', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ScrollingCaptureControls />));
    const handler = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === 'scrolling-capture-preview')?.[1];
    expect(handler).toBeDefined();
    await act(async () => {
      handler!({
        event: 'scrolling-capture-preview',
        id: 1,
        payload: { image: 'data:image/png;base64,newer', height: 1200 },
      });
      handler!({
        event: 'scrolling-capture-preview',
        id: 2,
        payload: { image: 'data:image/png;base64,older', height: 1000 },
      });
    });
    expect(host.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,newer');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('pauses, resumes and keeps the bottom control visible until confirmation', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const button = (key: string) =>
    Array.from(host.querySelectorAll('button')).find(
      (item) => item.textContent === key || item.getAttribute('aria-label') === key
    );
  try {
    await act(async () => root.render(<ScrollingCaptureControls actionsOnly />));
    expect(
      [...host.querySelectorAll('button')].map(
        (item) => item.getAttribute('aria-label') ?? item.textContent
      )
    ).toEqual(['screenshot.stopScrolling', 'screenshot.scrollCancel', 'screenshot.scrollConfirm']);
    expect(button('screenshot.scrollConfirm')?.disabled).toBe(false);
    await act(async () => button('screenshot.stopScrolling')!.click());
    expect(invoke).toHaveBeenCalledWith('finish_scrolling_capture', { action: 'stop' });
    expect(invoke).not.toHaveBeenCalledWith('finish_scrolling_capture', { action: 'confirm' });
    const stage = vi
      .mocked(listen)
      .mock.calls.find(([event]) => event === 'scrolling-capture-stage')?.[1];
    await act(async () => stage!({ event: 'scrolling-capture-stage', id: 1, payload: 'paused' }));
    expect(button('screenshot.resumeScrolling')?.disabled).toBe(false);
    await act(async () => button('screenshot.resumeScrolling')!.click());
    expect(invoke).toHaveBeenCalledWith('finish_scrolling_capture', { action: 'resume' });
    await act(async () =>
      stage!({ event: 'scrolling-capture-stage', id: 1, payload: 'scrolling' })
    );
    expect(button('screenshot.stopScrolling')?.disabled).toBe(false);
    await act(async () => stage!({ event: 'scrolling-capture-stage', id: 1, payload: 'bottom' }));
    expect(button('screenshot.resumeScrolling')?.disabled).toBe(true);
    await act(async () => button('screenshot.scrollConfirm')!.click());
    expect(invoke).toHaveBeenCalledWith('finish_scrolling_capture', { action: 'confirm' });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

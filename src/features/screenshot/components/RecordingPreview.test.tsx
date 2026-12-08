// @vitest-environment jsdom

import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import RecordingPreview from './RecordingPreview';

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: vi.fn((path: string) => `asset://localhost${path}`),
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function button(label: string) {
  return [...document.querySelectorAll('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === `screenshot.${label}`
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(invoke).mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('keeps the playable video mounted through canceled and successful exports', async () => {
  let exports = 0;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === 'get_screen_recording_status') {
      return { stage: 'ready', path: '/cache/recording.mp4' };
    }
    if (command === 'save_screen_recording') return ++exports > 1;
    return undefined;
  });

  await act(async () => root.render(<RecordingPreview />));
  const video = host.querySelector('video')!;
  expect(convertFileSrc).toHaveBeenCalledWith('/cache/recording.mp4');
  expect(video.getAttribute('src')).toBe('asset://localhost/cache/recording.mp4');

  Object.defineProperty(video, 'duration', { value: 124 });
  video.play = vi.fn(async () => {
    video.dispatchEvent(new Event('play'));
  });
  await act(async () => video.dispatchEvent(new Event('loadedmetadata')));
  await act(async () => button('playRecordingPreview')?.click());
  expect(video.play).toHaveBeenCalledOnce();
  expect(button('pauseRecordingPreview')).toBeDefined();
  const timeline = host.querySelector<HTMLInputElement>('input[type="range"]')!;
  expect(timeline.max).toBe('124');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(timeline, '62');
    timeline.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(video.currentTime).toBe(62);
  expect(timeline.getAttribute('aria-valuetext')).toBe('01:02 / 02:04');

  await act(async () => button('saveRecording')?.click());
  expect(host.textContent).not.toContain('screenshot.recordingSaved');
  await act(async () => button('saveRecording')?.click());
  expect(host.textContent).toContain('screenshot.recordingSaved');
  expect(host.querySelector('video')).toBe(video);
  expect(video.currentTime).toBe(62);
});

it('allows copying after a playback error and confirms before discarding', async () => {
  let copies = 0;
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === 'get_screen_recording_status') {
      return { stage: 'ready', path: '/cache/recording.mp4' };
    }
    if (command === 'copy_screen_recording' && ++copies === 1) throw 'Clipboard unavailable';
    return undefined;
  });

  await act(async () => root.render(<RecordingPreview />));
  await act(async () => host.querySelector('video')?.dispatchEvent(new Event('error')));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    'screenshot.recordingPreviewPlaybackFailed'
  );
  await act(async () => button('copyRecording')?.click());
  expect(host.textContent).toContain('Clipboard unavailable');
  await act(async () => button('copyRecording')?.click());
  expect(host.textContent).toContain('screenshot.recordingCopied');

  await act(async () => button('discardRecording')?.click());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain('screenshot.confirmDiscardRecording');
  expect(invoke).not.toHaveBeenCalledWith('dismiss_screen_recording');
  await act(async () => button('keepRecording')?.click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await act(async () => button('discardRecording')?.click());
  const discard = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
  ].find((item) => item.textContent === 'screenshot.discardRecording');
  await act(async () => discard?.click());
  expect(invoke).toHaveBeenCalledWith('dismiss_screen_recording');
});

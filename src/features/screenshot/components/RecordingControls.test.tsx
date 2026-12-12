// @vitest-environment jsdom

import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import RecordingControls from './RecordingControls';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('shows no recording timer or red indicator until native recording is confirmed', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  let recording = false;
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async () =>
      recording ? { stage: 'recording', elapsed_ms: 0 } : { stage: 'starting' }
    );

  try {
    await act(async () => root.render(<RecordingControls />));
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(host.querySelector('[role="status"]')?.textContent).toBe('screenshot.recordingStarting');
    expect(host.querySelector('[role="timer"]')).toBeNull();
    expect(host.querySelector('span.bg-red-500')).toBeNull();
    recording = true;
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(host.querySelector('[role="timer"]')?.textContent).toBe('00:00');
    expect(host.querySelector('span.bg-red-500')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('shows elapsed time, waits for the video to finish, and allows retrying Save As', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  let stage = 'recording';
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === 'get_screen_recording_status') return { stage, elapsed_ms: 66000 };
    if (command === 'stop_screen_recording') stage = 'finishing';
    return undefined;
  });
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === name);

  try {
    await act(async () => root.render(<RecordingControls />));
    expect(host.querySelector('[role="timer"]')?.textContent).toBe('01:06');
    await act(async () => button('screenshot.stopRecording')?.click());
    expect(invoke).toHaveBeenCalledWith('stop_screen_recording');
    expect(button('screenshot.saveRecording')).toBeUndefined();
    stage = 'ready';
    await act(async () => vi.advanceTimersByTimeAsync(250));
    await act(async () => button('screenshot.saveRecording')?.click());
    expect(invoke).toHaveBeenCalledWith('save_screen_recording');
    expect(button('screenshot.saveRecording')?.disabled).toBe(false);

    await act(async () => button('screenshot.discardRecording')?.click());
    expect(host.textContent).toContain('screenshot.confirmDiscardRecording');
    expect(invoke).not.toHaveBeenCalledWith('dismiss_screen_recording');
    await act(async () => button('screenshot.keepRecording')?.click());
    expect(button('screenshot.saveRecording')).toBeDefined();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('freezes the displayed time during pause, resumes, and can finish from pause', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  let stage = 'recording';
  let elapsed = 12000;
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === 'get_screen_recording_status') return { stage, elapsed_ms: elapsed };
      if (command === 'set_screen_recording_paused') {
        stage = (args as { paused: boolean }).paused ? 'paused' : 'recording';
      }
      if (command === 'stop_screen_recording') stage = 'finishing';
      return undefined;
    });
  const toggle = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);

  try {
    await act(async () => root.render(<RecordingControls />));
    await act(async () => toggle('screenshot.pauseRecording')?.click());
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(host.querySelector('[role="timer"]')?.textContent).toBe('00:12');
    await act(async () => toggle('screenshot.resumeRecording')?.click());
    expect(invoke).toHaveBeenCalledWith('set_screen_recording_paused', { paused: false });
    elapsed = 13000;
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(host.querySelector('[role="timer"]')?.textContent).toBe('00:13');
    await act(async () => toggle('screenshot.pauseRecording')?.click());
    await act(async () => vi.advanceTimersByTimeAsync(250));
    const stop = [...host.querySelectorAll('button')].find(
      (item) => item.textContent === 'screenshot.stopRecording'
    );
    await act(async () => stop?.click());
    expect(invoke).toHaveBeenCalledWith('stop_screen_recording');
    expect(host.textContent).toContain('screenshot.recordingFinishing');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

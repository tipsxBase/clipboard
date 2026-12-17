// @vitest-environment jsdom

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useScreenshotStore } from '@/hooks/useScreenshotStore';
import ScreenshotWindow from './ScreenshotWindow';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn(async () => {}),
  listen: vi.fn(async () => () => {}),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn(async () => {}) }));
vi.mock('react-i18next', () => {
  const translation = { t: (key: string) => key };
  return { useTranslation: () => translation };
});

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let recordingAvailable: boolean;
let allCaptures: (typeof capture & { top_safe_inset?: number })[];
const capture = {
  id: 1,
  path: '/capture.png',
  x: 0,
  y: 0,
  width: 1024,
  height: 768,
  scale_factor: 1,
  desktop_width: 1024,
  desktop_height: 768,
  windows: [{ id: 'window', owner_pid: 1, app_name: '', title: '', x: 60, y: 40, w: 400, h: 200 }],
};

beforeEach(() => {
  allCaptures = [capture];
  recordingAvailable = false;
  vi.mocked(listen).mockClear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 0)
  );
  HTMLDivElement.prototype.setPointerCapture = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 1024, 768)
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement
  ) {
    return {
      canvas: this,
      drawImage: vi.fn(),
      putImageData: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      setLineDash: vi.fn(),
      measureText: (value: string) => ({ width: value.length * 10 }),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA==');
  vi.stubGlobal(
    'ImageData',
    class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number
      ) {}
    }
  );
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === 'get_config') return { screenshot_save_action: 'file' };
      if (command === 'screen_recording_available') return recordingAvailable;
      if (command === 'prepare_screen_recording') return 'prepared-recording';
      if (command === 'get_capture_data') return allCaptures;
      if (command === 'read_capture_frame') {
        const screenId = args && 'screenId' in args ? args.screenId : null;
        const frame = allCaptures.find((entry) => entry.id === screenId);
        return frame && new ArrayBuffer(frame.width * frame.height * 4);
      }
      if (command === 'save_captured_image') return '/saved.png';
      return undefined;
    });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  window.history.replaceState(null, '', '/?screen_id=1');
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function showCapture() {
  await act(async () =>
    root.render(
      <StrictMode>
        <ScreenshotWindow />
      </StrictMode>
    )
  );
  await act(async () => {
    await vi.waitFor(() => expect(useScreenshotStore.getState().isReady).toBe(true));
  });
}

function pointer(type: string, x: number, y: number) {
  host.firstElementChild?.dispatchEvent(
    new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })
  );
}

it.each([
  [1, '52px'],
  [2, '16px'],
])('positions the mode bar below the safe area of display %s', async (id, top) => {
  allCaptures = [
    { ...capture, scale_factor: 2, top_safe_inset: 36 },
    { ...capture, id: 2, x: -1024, top_safe_inset: 0 },
  ];
  window.history.replaceState(null, '', `/?screen_id=${id}`);
  await showCapture();
  const bar = host.querySelector<HTMLElement>('[aria-label="screenshot.captureModeLabel"]');
  expect(bar?.style.top).toBe(top);
});

it('loads the frozen image through the current capture ID without a WebView file read', async () => {
  await showCapture();
  expect(invoke).toHaveBeenCalledWith('read_capture_frame', { screenId: capture.id });
});

it('signals overlay readiness only after the frozen pixels reach the canvas', async () => {
  const invokeOriginal = vi.mocked(invoke).getMockImplementation()!;
  let deliverFrame!: (frame: ArrayBuffer) => void;
  const frame = new Promise<ArrayBuffer>((resolve) => {
    deliverFrame = resolve;
  });
  vi.mocked(invoke).mockImplementation((command, args) =>
    command === 'read_capture_frame' ? frame : invokeOriginal(command, args)
  );
  await act(async () => root.render(<ScreenshotWindow />));
  expect(invoke).toHaveBeenCalledWith('read_capture_frame', { screenId: capture.id });
  expect(invoke).not.toHaveBeenCalledWith('capture_overlay_ready', expect.anything());

  await act(async () => deliverFrame(new ArrayBuffer(capture.width * capture.height * 4)));
  expect(useScreenshotStore.getState().isReady).toBe(true);
  expect(invoke).toHaveBeenCalledWith('capture_overlay_ready', { framePath: capture.path });
});

it('identifies the new document when an overlay reloads during startup', async () => {
  window.history.replaceState(null, '', '/?screen_id=1&capture_retry=retry-1');
  await showCapture();
  expect(invoke).toHaveBeenCalledWith('capture_overlay_ready', {
    framePath: capture.path,
    retry: 'retry-1',
  });
});

it('acknowledges the visible frame only after the native window is presented', async () => {
  await showCapture();
  expect(invoke).not.toHaveBeenCalledWith('capture_overlay_painted', expect.anything());
  const listener = vi
    .mocked(listen)
    .mock.calls.filter(([name]) => name === 'screenshot-overlay-presented')
    .pop();
  expect(listener).toBeDefined();
  await act(async () =>
    listener?.[1]({
      event: 'screenshot-overlay-presented',
      id: 1,
      payload: capture.path,
    })
  );
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('capture_overlay_painted', { framePath: capture.path })
  );
});

it('clears the old selection and draws a new frame in a reused overlay', async () => {
  await showCapture();
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  expect(useScreenshotStore.getState().selection).not.toBeNull();

  const ended = vi
    .mocked(listen)
    .mock.calls.find(([event]) => event === 'screenshot-capture-ended');
  expect(ended).toBeDefined();
  allCaptures = [{ ...capture, path: '/next-frame.rgba' }];
  await act(async () => {
    ended?.[1]({ event: 'screenshot-capture-ended', id: 1, payload: capture.path });
  });
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('capture_overlay_ready', { framePath: '/next-frame.rgba' })
  );
  expect(useScreenshotStore.getState().selection).toBeNull();
});

it('snaps on click and Enter copies the annotated crop in file-only mode', async () => {
  await showCapture();
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  expect(useScreenshotStore.getState().selection).toEqual({ x: 60, y: 40, w: 400, h: 200 });

  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[title="screenshot.toolRect"]')?.click()
  );
  await act(async () => {
    pointer('pointerdown', 140, 150);
    pointer('pointermove', 220, 200);
    pointer('pointerup', 220, 200);
  });
  expect(useScreenshotStore.getState().shapes).toMatchObject([
    { type: 'rect', x: 140, y: 150, w: 80, h: 50 },
  ]);

  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })));
  expect(invoke).toHaveBeenCalledWith(
    'set_clipboard_item',
    expect.objectContaining({ content: '/saved.png' })
  );
  expect(invoke).not.toHaveBeenCalledWith('add_to_history', expect.anything());
  const exportedLayers = vi
    .mocked(HTMLCanvasElement.prototype.getContext)
    .mock.results.map(({ value }) => value as CanvasRenderingContext2D)
    .filter(({ canvas }) => !canvas.isConnected);
  expect(
    exportedLayers.some(({ strokeRect }) =>
      vi.mocked(strokeRect).mock.calls.some((args) => args.join(',') === '140,150,80,50')
    )
  ).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith('close_capture');
});

it('tracks the native pointer on a nonfocused display and hides the loupe on exit', async () => {
  allCaptures = [
    capture,
    {
      ...capture,
      id: 2,
      path: '/left-retina.png',
      x: -1024,
      width: 2048,
      height: 1536,
      scale_factor: 2,
      windows: [],
    },
  ];
  window.history.replaceState(null, '', '/?screen_id=2');
  await showCapture();
  const deliver = vi
    .mocked(listen)
    .mock.calls.find(([event]) => event === 'screenshot-pointer-moved')?.[1];
  expect(deliver).toBeDefined();

  const move = (x: number, y: number) =>
    act(async () => {
      deliver?.({ event: 'screenshot-pointer-moved', id: 1, payload: { x, y } });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  await move(-900, 150);
  expect(useScreenshotStore.getState().mousePos).toEqual({ x: 124, y: 150 });
  expect(host.textContent).toContain('124, 150');
  expect(
    vi
      .mocked(HTMLCanvasElement.prototype.getContext)
      .mock.results.some(({ value }) =>
        vi
          .mocked((value as CanvasRenderingContext2D).drawImage)
          .mock.calls.some((args) => args.length === 9 && args[1] === 233 && args[2] === 285)
      )
  ).toBe(true);

  await move(100, 170);
  expect(useScreenshotStore.getState().mousePos).toBeNull();
  expect(host.textContent).not.toContain('124, 150');
  await move(-80, 175);
  expect(host.textContent).toContain('944, 175');
});

it('opens a stitched crop for editing and copies it at native size after a cross-display drag', async () => {
  allCaptures.push({
    ...capture,
    id: 2,
    path: '/second.png',
    x: 1024,
    width: 2048,
    height: 1536,
    scale_factor: 2,
  });
  const exportCanvas = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL');
  await showCapture();
  await act(async () => {
    pointer('pointerdown', 924, 100);
    pointer('pointermove', 1124, 200);
    pointer('pointerup', 1124, 200);
  });
  expect(useScreenshotStore.getState().selection?.w).toBeGreaterThan(200);
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })));
  const contexts = exportCanvas.mock.contexts;
  expect(contexts[contexts.length - 1]).toMatchObject({ width: 400, height: 200 });
  expect(invoke).toHaveBeenCalledWith('read_capture_frame', { screenId: 2 });
  expect(invoke).toHaveBeenLastCalledWith('close_capture');
});

it('captures the entire snapped window when it straddles two monitors', async () => {
  const window = { ...capture.windows[0], x: 924, y: 100, w: 200, h: 100 };
  allCaptures = [
    { ...capture, windows: [window] },
    {
      ...capture,
      id: 2,
      path: '/second.png',
      x: 1024,
      width: 2048,
      height: 1536,
      scale_factor: 2,
      windows: [window],
    },
  ];
  const exportCanvas = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL');
  await showCapture();
  await act(async () => {
    pointer('pointerdown', 960, 130);
    pointer('pointerup', 960, 130);
  });
  await act(async () =>
    globalThis.window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  );
  const contexts = exportCanvas.mock.contexts;
  expect(contexts[contexts.length - 1]).toMatchObject({ width: 400, height: 200 });
});

async function chooseScrollingMode() {
  const button = Array.from(host.querySelectorAll('button')).find(
    (item) => item.textContent === 'screenshot.scrollMode'
  )!;
  await act(async () => button.click());
}

async function startScrolling() {
  const button = Array.from(host.querySelectorAll('button')).find(
    (item) => item.textContent === 'screenshot.startScrolling'
  )!;
  await act(async () => {
    button.focus();
    button.click();
  });
}

it.each([
  ['no_controls_space', 'screenshot.scrollControlsSpace'],
  ['unaligned', 'screenshot.scrollUnaligned'],
  ['wheel_filter_unavailable', 'screenshot.scrollWheelFilterUnavailable'],
])('keeps the selection available for a normal copy after %s', async (kind, feedback) => {
  const standard = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) =>
    command === 'capture_scrolling_screenshot' ? Promise.resolve({ kind }) : standard(command, args)
  );
  await showCapture();
  await chooseScrollingMode();
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  const selection = useScreenshotStore.getState().selection;

  await startScrolling();
  expect(invoke).toHaveBeenCalledWith(
    'capture_scrolling_screenshot',
    expect.objectContaining({ labels: expect.any(Object) })
  );
  expect(host.querySelector('[role="status"]')?.textContent).toContain(feedback);
  expect(host.querySelector('[role="status"] button')).toBeNull();
  expect(document.activeElement).toBe(host.firstElementChild);
  expect(useScreenshotStore.getState().selection).toEqual(selection);
  expect(invoke).not.toHaveBeenCalledWith('close_capture');
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());

  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
  );
  expect(invoke).toHaveBeenCalledWith(
    'set_clipboard_item',
    expect.objectContaining({ content: '/saved.png' })
  );
  expect(invoke).toHaveBeenLastCalledWith('close_capture');
});

it('copies the partial path returned after confirmation', async () => {
  const standard = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) =>
    command === 'capture_scrolling_screenshot'
      ? Promise.resolve({ kind: 'partial', path: '/partial.png' })
      : standard(command, args)
  );
  await showCapture();
  await chooseScrollingMode();
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  await startScrolling();
  expect(invoke).toHaveBeenCalledWith(
    'set_clipboard_item',
    expect.objectContaining({ content: '/partial.png' })
  );
  expect(invoke).toHaveBeenLastCalledWith('close_capture');
});

it('passes scaled monitor coordinates to the native scrolling capture', async () => {
  allCaptures = [
    {
      ...capture,
      id: 2,
      x: -1280,
      scale_factor: 2,
      desktop_width: 1280,
      desktop_height: 960,
    },
  ];
  window.history.replaceState(null, '', '/?screen_id=2');
  const standard = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) =>
    command === 'capture_scrolling_screenshot'
      ? Promise.resolve({ kind: 'complete', path: '/long.png' })
      : standard(command, args)
  );
  await showCapture();
  await chooseScrollingMode();
  await act(async () => {
    pointer('pointerdown', 80, 80);
    pointer('pointermove', 400, 320);
    pointer('pointerup', 400, 320);
  });
  await startScrolling();
  expect(invoke).toHaveBeenCalledWith(
    'capture_scrolling_screenshot',
    expect.objectContaining({
      screenId: 2,
      x: 100,
      y: 100,
      width: 400,
      height: 300,
    })
  );
  expect(invoke).toHaveBeenCalledWith(
    'set_clipboard_item',
    expect.objectContaining({ content: '/long.png' })
  );
});

it('defaults to a regular screenshot and starts scrolling only from its own mode', async () => {
  await showCapture();
  const mode = (key: string) =>
    Array.from(host.querySelectorAll('button')).find((button) => button.textContent === key);
  expect(mode('screenshot.captureMode')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => mode('screenshot.scrollMode')?.click());
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  expect(host.querySelector('[aria-label="screenshot.captureModeLabel"]')).toBeNull();
  expect(mode('screenshot.startScrolling')).toBeDefined();
  expect(invoke).not.toHaveBeenCalledWith('capture_scrolling_screenshot', expect.anything());
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === 'capture_scrolling_screenshot' ? { kind: 'cancelled' } : undefined
  );
  await act(async () => mode('screenshot.startScrolling')?.click());
  expect(invoke).toHaveBeenCalledWith('capture_scrolling_screenshot', {
    labels: {
      hint: 'screenshot.scrollPointerHint',
      stop: 'screenshot.stopScrolling',
      resume: 'screenshot.resumeScrolling',
      confirm: 'screenshot.scrollConfirm',
      cancel: 'screenshot.scrollCancel',
      paused: 'screenshot.scrollCapturePaused',
      bottom: 'screenshot.scrollCaptureBottom',
      partial: 'screenshot.scrollReviewPartial',
    },
    screenId: 1,
    x: 60,
    y: 40,
    width: 400,
    height: 200,
  });
  expect(invoke).toHaveBeenCalledWith('close_capture');
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
});

it('right-aligns the scroll controls and switches to Stop while the selection stays active', async () => {
  await showCapture();
  const byText = (key: string) =>
    Array.from(host.querySelectorAll('button')).find((button) => button.textContent === key)!;
  await act(async () => byText('screenshot.scrollMode').click());
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  const start = byText('screenshot.startScrolling');
  const bar = start.closest<HTMLElement>('[data-no-interaction]')!;
  expect(bar.style.left).toBe('244px');
  expect(bar.style.top).toBe('242px');
  expect(
    [...bar.querySelectorAll('button')].map(
      (button) => button.getAttribute('aria-label') ?? button.textContent
    )
  ).toEqual(['screenshot.startScrolling', 'screenshot.scrollCancel', 'screenshot.scrollConfirm']);
  expect(
    bar.querySelector<HTMLButtonElement>('[aria-label="screenshot.scrollConfirm"]')?.disabled
  ).toBe(true);
  let finish!: (value: unknown) => void;
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) =>
    command === 'capture_scrolling_screenshot'
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(command, args)
  );

  await act(async () => start.click());
  expect(byText('screenshot.stopScrolling')).toBeTruthy();
  expect(host.querySelector('[role="status"]')?.textContent).toBe('screenshot.scrollPointerHint');
  expect(useScreenshotStore.getState().selection).toEqual({ x: 60, y: 40, w: 400, h: 200 });

  await act(async () => finish({ kind: 'cancelled' }));
});

it('restores the capture mode choices after clearing a selection', async () => {
  await showCapture();
  const modeBar = () => host.querySelector('[aria-label="screenshot.captureModeLabel"]');
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  expect(modeBar()).toBeNull();
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' })));
  expect(modeBar()).toBeTruthy();
});

it('edits existing text in place and keeps the original when cancelled', async () => {
  await showCapture();
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  const oldText = {
    type: 'text' as const,
    id: 'annotation-text',
    x: 100,
    y: 80,
    text: '原始内容',
    fontSize: 24,
    fontFamily: 'serif',
    color: '#00b300',
  };
  await act(async () => useScreenshotStore.getState().addShape(oldText));
  const edit = async () => {
    await act(async () =>
      host.firstElementChild?.dispatchEvent(
        new MouseEvent('dblclick', { bubbles: true, clientX: 112, clientY: 92 })
      )
    );
    return host.querySelector<HTMLTextAreaElement>('textarea')!;
  };
  const firstEdit = await edit();
  expect(firstEdit.value).toBe('原始内容');
  expect(firstEdit.style.fontFamily).toBe('serif');
  await act(async () => {
    firstEdit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(useScreenshotStore.getState().shapes).toEqual([oldText]);

  const secondEdit = await edit();
  expect(secondEdit.value).toBe('原始内容');
  await act(async () => useScreenshotStore.getState().completeTextInput('新内容'));
  expect(useScreenshotStore.getState().shapes).toEqual([{ ...oldText, text: '新内容' }]);
  await act(async () => useScreenshotStore.getState().undo());
  expect(useScreenshotStore.getState().shapes).toEqual([oldText]);
});

it('places sequential step numbers within the selection and reuses the next number after undo', async () => {
  await showCapture();
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="screenshot.toolNumber"]')!.click()
  );
  await act(async () => {
    pointer('pointerdown', 140, 140);
    pointer('pointerup', 140, 140);
  });
  await act(async () => {
    pointer('pointerdown', 200, 140);
    pointer('pointerup', 200, 140);
  });
  await act(async () => useScreenshotStore.getState().undo());
  await act(async () => {
    pointer('pointerdown', 230, 140);
    pointer('pointerup', 230, 140);
  });
  expect(useScreenshotStore.getState().shapes).toMatchObject([
    { type: 'number', value: 1, x: 140, y: 140 },
    { type: 'number', value: 2, x: 230, y: 140 },
  ]);
});

it('selects an existing outline while the drawing tool is active, then moves and resizes it', async () => {
  await showCapture();
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="screenshot.toolRect"]')!.click()
  );
  await act(async () => {
    pointer('pointerdown', 140, 90);
    pointer('pointermove', 220, 160);
    pointer('pointerup', 220, 160);
  });
  await act(async () => {
    pointer('pointerdown', 180, 125);
    pointer('pointerup', 180, 125);
  });
  expect(useScreenshotStore.getState().activeToolType).toBeNull();
  await act(async () => {
    pointer('pointerdown', 180, 125);
    pointer('pointermove', 205, 145);
    pointer('pointerup', 205, 145);
  });
  expect(useScreenshotStore.getState().shapes).toMatchObject([
    { type: 'rect', x: 165, y: 110, w: 80, h: 70 },
  ]);
  await act(async () => {
    pointer('pointerdown', 245, 180);
    pointer('pointermove', 275, 205);
    pointer('pointerup', 275, 205);
  });
  expect(useScreenshotStore.getState().shapes).toMatchObject([
    { type: 'rect', x: 165, y: 110, w: 110, h: 95 },
  ]);
});

it('opens an existing text draft on double-click while the text tool is still active', async () => {
  await showCapture();
  await act(async () => {
    pointer('pointerdown', 120, 120);
    pointer('pointerup', 120, 120);
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="screenshot.toolText"]')!.click()
  );
  await act(async () => {
    pointer('pointerdown', 150, 115);
    pointer('pointerup', 150, 115);
    useScreenshotStore.getState().completeTextInput('Existing note');
  });
  const original = useScreenshotStore.getState().shapes[0];
  await act(async () => {
    pointer('pointerdown', 160, 120);
    pointer('pointerup', 160, 120);
  });
  expect(host.querySelector('textarea')).toBeNull();
  await act(async () => {
    pointer('pointerdown', 160, 120);
    pointer('pointerup', 160, 120);
    host.firstElementChild?.dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true, clientX: 160, clientY: 120 })
    );
  });
  expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Existing note');
  await act(async () => useScreenshotStore.getState().completeTextInput('Updated note'));
  expect(useScreenshotStore.getState().shapes).toMatchObject([
    { id: original.id, text: 'Updated note' },
  ]);
});

it('starts native recording with the selected display-relative crop and keeps screenshot mode as default', async () => {
  recordingAvailable = true;
  await showCapture();
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === name);
  expect(button('screenshot.captureMode')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => button('screenshot.recordingMode')?.click());
  await act(async () => {
    pointer('pointerdown', 120, 110);
    pointer('pointermove', 420, 300);
    pointer('pointerup', 420, 300);
  });
  expect(button('screenshot.startRecording')).toBeDefined();
  await act(async () => button('screenshot.startRecording')?.click());
  await act(async () => button('screenshot.skipRecordingCountdown')?.click());
  expect(invoke).toHaveBeenCalledWith('prepare_screen_recording', {
    screenId: 1,
    region: { x: 120, y: 110, width: 300, height: 190 },
  });
  expect(invoke).toHaveBeenCalledWith('start_screen_recording', {
    preparationId: 'prepared-recording',
  });
  expect(invoke).not.toHaveBeenCalledWith('save_captured_image', expect.anything());
});

it('does not expose recording controls on an unsupported platform', async () => {
  await showCapture();
  expect(host.textContent).not.toContain('screenshot.recordingMode');
});

it.each([
  { microphone: true, system: false },
  { microphone: false, system: true },
  { microphone: true, system: true },
])('lets the user choose each audio source before the countdown: %j', async (audio) => {
  recordingAvailable = true;
  const native = vi.mocked(invoke);
  await showCapture();
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === name);
  await act(async () => button('screenshot.recordingMode')?.click());
  await act(async () => {
    pointer('pointerdown', 120, 110);
    pointer('pointermove', 420, 300);
    pointer('pointerup', 420, 300);
  });
  const microphone = button('screenshot.recordingMicrophone');
  const system = button('screenshot.recordingSystemAudio');
  expect(microphone?.getAttribute('aria-pressed')).toBe('false');
  expect(system?.getAttribute('aria-pressed')).toBe('false');
  await act(async () => {
    if (audio.microphone) microphone?.click();
    if (audio.system) system?.click();
  });
  await act(async () => button('screenshot.startRecording')?.click());
  expect(native).toHaveBeenCalledWith('prepare_screen_recording', {
    screenId: 1,
    region: { x: 120, y: 110, width: 300, height: 190 },
    audio,
  });
  expect(native).not.toHaveBeenCalledWith('start_screen_recording', expect.anything());
});

it('sizes a recording region using a preset and direct dimension input', async () => {
  recordingAvailable = true;
  await showCapture();
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === name);
  await act(async () => button('screenshot.recordingMode')?.click());
  await act(async () => {
    pointer('pointerdown', 120, 110);
    pointer('pointermove', 440, 310);
    pointer('pointerup', 440, 310);
  });
  const preset = host.querySelector<HTMLSelectElement>('[aria-label="screenshot.recordingPreset"]');
  expect(preset).not.toBeNull();
  await act(async () => {
    preset!.value = '16:9';
    preset!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(useScreenshotStore.getState().selection).toEqual({ x: 120, y: 110, w: 320, h: 180 });
  await act(async () => {
    const width = host.querySelector<HTMLInputElement>('[aria-label="screenshot.recordingWidth"]')!;
    width.focus();
    width.value = '400';
    width.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await act(async () => button('screenshot.startRecording')?.click());
  await act(async () => button('screenshot.skipRecordingCountdown')?.click());
  expect(invoke).toHaveBeenCalledWith('prepare_screen_recording', {
    screenId: 1,
    region: { x: 120, y: 110, width: 400, height: 180 },
  });
});

it('counts down at the selection center and starts native capture only at zero', async () => {
  recordingAvailable = true;
  await showCapture();
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === name);
  await act(async () => button('screenshot.recordingMode')?.click());
  await act(async () => {
    pointer('pointerdown', 100, 140);
    pointer('pointermove', 500, 380);
    pointer('pointerup', 500, 380);
  });
  vi.useFakeTimers();
  try {
    await act(async () => button('screenshot.startRecording')?.click());
    const countdown = host.querySelector<HTMLElement>(
      '[aria-label="screenshot.recordingCountdown"]'
    );
    expect(countdown?.style.left).toBe('300px');
    expect(countdown?.style.top).toBe('260px');
    const remaining = () => countdown?.querySelector('[role="status"]')?.textContent;
    expect(remaining()).toBe('3');
    expect(invoke).toHaveBeenCalledWith('prepare_screen_recording', {
      screenId: 1,
      region: { x: 100, y: 140, width: 400, height: 240 },
    });
    for (const expected of ['2', '1']) {
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(remaining()).toBe(expected);
      expect(invoke).not.toHaveBeenCalledWith('start_screen_recording', expect.anything());
    }
    await act(async () =>
      host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    );
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(invoke).not.toHaveBeenCalledWith('start_screen_recording', expect.anything());
    expect(host.querySelector('[aria-label="screenshot.recordingCountdown"]')).toBeNull();
    expect(invoke).toHaveBeenCalledWith('cancel_screen_recording_preparation', {
      preparationId: 'prepared-recording',
    });
    await act(async () => button('screenshot.startRecording')?.click());
    await act(async () => vi.advanceTimersByTimeAsync(2999));
    expect(invoke).not.toHaveBeenCalledWith('start_screen_recording', expect.anything());
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(invoke).toHaveBeenCalledWith('start_screen_recording', {
      preparationId: 'prepared-recording',
    });
  } finally {
    vi.useRealTimers();
  }
});

it('shows starting when the countdown ends while native preparation is pending', async () => {
  recordingAvailable = true;
  await showCapture();
  const native = vi.mocked(invoke);
  const invokeNormally = native.getMockImplementation()!;
  let prepare!: (id: string) => void;
  let completeStart!: () => void;
  const preparation = new Promise<string>((resolve) => (prepare = resolve));
  const starting = new Promise<void>((resolve) => (completeStart = resolve));
  native.mockImplementation((command, args) => {
    if (command === 'prepare_screen_recording') return preparation as Promise<never>;
    if (command === 'start_screen_recording') return starting as Promise<never>;
    return invokeNormally(command, args);
  });
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === name);
  await act(async () => button('screenshot.recordingMode')?.click());
  await act(async () => {
    pointer('pointerdown', 100, 140);
    pointer('pointermove', 500, 380);
    pointer('pointerup', 500, 380);
  });
  vi.useFakeTimers();
  try {
    await act(async () => button('screenshot.startRecording')?.click());
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(host.textContent).toContain('screenshot.recordingStarting');
    expect(host.querySelector('[role="timer"]')).toBeNull();
    expect(native).not.toHaveBeenCalledWith('start_screen_recording', expect.anything());
    await act(async () => prepare('slow-preparation'));
    expect(native).toHaveBeenCalledWith('start_screen_recording', {
      preparationId: 'slow-preparation',
    });
    expect(host.textContent).toContain('screenshot.recordingStarting');
    await act(async () => completeStart());
  } finally {
    vi.useRealTimers();
  }
});

it('releases a cancelled preparation before beginning a replacement countdown', async () => {
  recordingAvailable = true;
  await showCapture();
  const native = vi.mocked(invoke);
  const invokeNormally = native.getMockImplementation()!;
  let prepare!: (id: string) => void;
  const preparation = new Promise<string>((resolve) => (prepare = resolve));
  const prepareNative = vi.fn().mockReturnValueOnce(preparation).mockResolvedValue('replacement');
  native.mockImplementation((command, args) =>
    command === 'prepare_screen_recording' ? prepareNative() : invokeNormally(command, args)
  );
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === name);
  await act(async () => button('screenshot.recordingMode')?.click());
  await act(async () => {
    pointer('pointerdown', 100, 140);
    pointer('pointermove', 500, 380);
    pointer('pointerup', 500, 380);
  });
  await act(async () => button('screenshot.startRecording')?.click());
  await act(async () =>
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  );
  await act(async () => button('screenshot.startRecording')?.click());
  expect(prepareNative).toHaveBeenCalledTimes(1);
  await act(async () => prepare('cancelled'));
  expect(native).toHaveBeenCalledWith('cancel_screen_recording_preparation', {
    preparationId: 'cancelled',
  });
  await act(async () => button('screenshot.skipRecordingCountdown')?.click());
  expect(prepareNative).toHaveBeenCalledTimes(2);
  expect(native).not.toHaveBeenCalledWith('start_screen_recording', {
    preparationId: 'cancelled',
  });
  expect(native).toHaveBeenCalledWith('start_screen_recording', {
    preparationId: 'replacement',
  });
});

it('keeps the selection and offers a retry when native recording fails to start', async () => {
  recordingAvailable = true;
  await showCapture();
  const native = vi.mocked(invoke);
  const invokeNormally = native.getMockImplementation()!;
  const start = vi
    .fn()
    .mockRejectedValueOnce('Screen recording permission was denied')
    .mockResolvedValueOnce(undefined);
  native.mockImplementation((command, args) =>
    command === 'start_screen_recording' ? start() : invokeNormally(command, args)
  );
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((item) => item.textContent === name);
  await act(async () => button('screenshot.recordingMode')?.click());
  await act(async () => {
    pointer('pointerdown', 100, 140);
    pointer('pointermove', 500, 380);
    pointer('pointerup', 500, 380);
  });
  await act(async () => button('screenshot.startRecording')?.click());
  await act(async () => button('screenshot.skipRecordingCountdown')?.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    'Screen recording permission was denied'
  );
  expect(button('screenshot.retryRecording')).toBeDefined();
  await act(async () => button('screenshot.retryRecording')?.click());
  await act(async () => button('screenshot.skipRecordingCountdown')?.click());
  expect(start).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

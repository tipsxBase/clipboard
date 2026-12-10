// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useChatTimelineFollow } from './useChatTimelineFollow';

function Fixture({ sessionKey }: { sessionKey: string }) {
  const transcript = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useChatTimelineFollow({ transcript, content, sessionKey });
  return (
    <>
      <div id="timeline" ref={transcript} tabIndex={0} {...follow.handlers}>
        <div ref={content}>
          <textarea aria-label="Edit message" />
        </div>
      </div>
      <button onClick={follow.detach}>Find</button>
      {follow.showJump && <button onClick={follow.jump}>Latest</button>}
    </>
  );
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const observers = new Set<() => void>();

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe() {
        observers.add(this.callback);
      }
      disconnect() {
        observers.delete(this.callback);
      }
    }
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => root.render(<Fixture sessionKey="first" />));
  const timeline = host.querySelector<HTMLDivElement>('#timeline')!;
  let height = 1400;
  let viewport = 300;
  let top = 0;
  Object.defineProperties(timeline, {
    scrollHeight: { get: () => height },
    clientHeight: { get: () => viewport },
    scrollTop: {
      get: () => top,
      set(value: number) {
        top = Math.min(Math.max(value, 0), Math.max(height - viewport, 0));
      },
    },
  });
  const resize = async (nextHeight: number, nextViewport = viewport, scrolledTo?: number) => {
    height = nextHeight;
    viewport = nextViewport;
    await act(async () => {
      top = Math.min(scrolledTo ?? top, Math.max(height - viewport, 0));
      if (scrolledTo !== undefined) timeline.dispatchEvent(new Event('scroll'));
      for (const observer of observers) observer();
    });
  };
  const scroll = async (value: number) => {
    await act(async () => {
      timeline.scrollTop = value;
      timeline.dispatchEvent(new Event('scroll'));
    });
  };
  await resize(height);
  return { timeline, resize, scroll };
}

it('pins content and viewport changes, then preserves a reader’s place until they scroll back to the end', async () => {
  const { timeline, resize, scroll } = await mount();
  expect(timeline.scrollTop).toBe(1100);

  await resize(1600, 400);
  expect(timeline.scrollTop).toBe(1200);

  await act(async () =>
    timeline.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }))
  );
  await scroll(1199);
  await resize(1700);
  expect(timeline.scrollTop).toBe(1199);
  expect(host.textContent).not.toContain('Latest');

  await scroll(300);
  expect(host.textContent).toContain('Latest');
  await scroll(1300);
  await resize(1800);
  expect(timeline.scrollTop).toBe(1400);
  expect(host.textContent).not.toContain('Latest');
});

it('detaches on find, resumes via Latest, and starts a different conversation at its end', async () => {
  const { timeline, resize, scroll } = await mount();
  const find = host.querySelector<HTMLButtonElement>('button')!;
  await act(async () => find.click());
  await scroll(50);
  await resize(1500);
  expect(timeline.scrollTop).toBe(50);

  const latest = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === 'Latest'
  )!;
  await act(async () => {
    latest.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(timeline.scrollTop).toBe(1200);
  expect(host.textContent).not.toContain('Latest');

  await act(async () => find.click());
  await scroll(200);
  await act(async () => root.render(<Fixture sessionKey="second" />));
  expect(timeline.scrollTop).toBe(1200);
});

it('leaves message-editing keys alone but detaches on an upward timeline key', async () => {
  const { timeline, resize, scroll } = await mount();
  const key = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true });
  await act(async () => host.querySelector('textarea')!.dispatchEvent(key));
  await resize(1500);
  expect(timeline.scrollTop).toBe(1200);

  await act(async () => timeline.dispatchEvent(key));
  await scroll(1150);
  await resize(1600);
  expect(timeline.scrollTop).toBe(1150);
});

it('keeps following when layout moves the view while the reader holds a pointer', async () => {
  const { timeline, resize } = await mount();
  await act(async () => {
    timeline.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  });
  await resize(1400, 220, 1050);
  expect(timeline.scrollTop).toBe(1180);
  await resize(1500);
  expect(timeline.scrollTop).toBe(1280);
});

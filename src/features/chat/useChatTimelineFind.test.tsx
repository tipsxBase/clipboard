// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useChatTimelineFind } from './useChatTimelineFind';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function Fixture({ insert = false }: { insert?: boolean }) {
  const timeline = useRef<HTMLDivElement>(null);
  const find = useChatTimelineFind({ timeline, enabled: true, sessionKey: 'fixture' });
  return (
    <>
      <button type="button" id="composer">
        Composer
      </button>
      {find.bar}
      <div ref={timeline} tabIndex={0}>
        {insert && (
          <p data-chat-find-text key="earlier">
            An earlier match
          </p>
        )}
        <p data-chat-find-text key="first">
          The first match
        </p>
        <p data-chat-find-text key="second">
          The second match
        </p>
      </div>
    </>
  );
}

it('opens by keyboard, keeps the current occurrence when an earlier match arrives, and restores focus', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const counter = () => host.querySelector('[role="status"]')?.textContent;
  const press = (target: HTMLElement, key: string, options: KeyboardEventInit = {}) => {
    return target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    );
  };

  try {
    await act(async () => root.render(<Fixture />));
    const composer = host.querySelector<HTMLButtonElement>('#composer')!;
    composer.focus();
    await act(async () => {
      expect(press(composer, 'f', { ctrlKey: true })).toBe(false);
    });
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(document.activeElement).toBe(input);

    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'match'
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(counter()).toBe('1/2');
    await act(async () => {
      press(input, 'Enter');
    });
    expect(counter()).toBe('2/2');

    await act(async () => root.render(<Fixture insert />));
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(counter()).toBe('3/3');
    await act(async () => {
      press(input, 'Enter');
    });
    expect(counter()).toBe('1/3');
    await act(async () => {
      press(input, 'Escape');
    });
    expect(host.querySelector('[role="search"]')).toBeNull();
    expect(document.activeElement).toBe(composer);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

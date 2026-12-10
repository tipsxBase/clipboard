// @vitest-environment jsdom
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatQuote } from './chatQuotes';
import { ChatQuoteCards } from './components/ChatQuoteCards';
import { useChatQuoteSelection } from './useChatQuoteSelection';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function Fixture({ onSubmit }: { onSubmit?: (id: string, comment: string) => Promise<boolean> }) {
  const timeline = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [quotes, setQuotes] = useState<ChatQuote[]>([]);
  const { overlay, openComment } = useChatQuoteSelection({
    timeline,
    quotes,
    sessionKey: 'test-session',
    enabled: true,
    onAdd: (quote) => setQuotes((current) => [...current, quote]),
    onChange: (id, comment) =>
      setQuotes((current) =>
        current.map((quote) => (quote.id === id ? { ...quote, comment } : quote))
      ),
    onSubmit,
    onFocusComposer: () => composer.current?.focus(),
  });
  return (
    <>
      <div data-timeline ref={timeline} tabIndex={0}>
        <div data-chat-markdown>
          <p>Quote this assistant response.</p>
        </div>
      </div>
      <ChatQuoteCards
        quotes={quotes}
        onOpen={openComment}
        onRemove={(id) => setQuotes((current) => current.filter((quote) => quote.id !== id))}
      />
      <textarea ref={composer} data-composer />
      {overlay}
    </>
  );
}

describe('selection quote affordances', () => {
  let host: HTMLElement;
  let root: Root;
  const timelineRect = new DOMRect(0, 0, 900, 600);
  const selectedRect = new DOMRect(100, 180, 120, 20);

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.hasAttribute('data-timeline') ? timelineRect : new DOMRect(0, 0, 120, 32);
    });
    Object.defineProperty(window.Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [selectedRect],
    });
    host = document.createElement('div');
    document.body.prepend(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    window.getSelection()?.removeAllRanges();
    Reflect.deleteProperty(window.Range.prototype, 'getClientRects');
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function selectExcerpt() {
    const range = document.createRange();
    const text = host.querySelector('[data-chat-markdown] p')!.firstChild!;
    range.setStart(text, 0);
    range.setEnd(text, 10);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }

  const action = () => document.querySelector<HTMLButtonElement>('[role="toolbar"] button');
  const comment = () => document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
  const card = () => host.querySelector<HTMLButtonElement>('[data-chat-quote-id]');

  it('waits for pointer release, focuses the action by Tab, and saves a comment by Enter', async () => {
    await act(async () => root.render(<Fixture />));
    const transcript = host.querySelector<HTMLElement>('[data-timeline]')!;
    await act(async () => {
      transcript.focus();
      transcript.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      selectExcerpt();
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(action()).toBeNull();

    await act(async () => {
      transcript.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(action()).not.toBeNull();
    transcript.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(action());

    await act(async () => action()!.click());
    const field = comment()!;
    expect(document.activeElement).toBe(field);
    expect(card()?.textContent).toBe('Quote this');
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field,
        '  Clarify  '
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
    });
    expect(comment()).toBeNull();
    expect(card()?.textContent).toBe('Quote thisClarify');
    expect(document.activeElement).toBe(card());
  });

  it('dismisses the same selection on Escape and supports Alt-add and quote removal', async () => {
    await act(async () => root.render(<Fixture />));
    await act(async () => {
      selectExcerpt();
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(action()).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      document.dispatchEvent(new Event('selectionchange'));
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(action()).toBeNull();

    await act(async () => {
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
      selectExcerpt();
      await vi.advanceTimersByTimeAsync(150);
    });
    await act(async () =>
      action()!.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }))
    );
    expect(comment()).toBeNull();
    expect(card()?.textContent).toBe('Quote this');
    expect(document.activeElement?.hasAttribute('data-composer')).toBe(true);

    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="chat.quoteRemove"]')!.click()
    );
    expect(card()).toBeNull();
  });

  it('keeps the optional comment after a direct submit fails', async () => {
    await act(async () => root.render(<Fixture onSubmit={async () => false} />));
    await act(async () => {
      selectExcerpt();
      await vi.advanceTimersByTimeAsync(150);
    });
    await act(async () => action()!.click());
    const field = comment()!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field,
        'Clarify'
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
    });
    expect(comment()?.value).toBe('Clarify');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('chat.quoteSendFailed');
  });
});

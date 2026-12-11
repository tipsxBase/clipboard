// @vitest-environment jsdom
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ComposerEditor } from './ComposerEditor';
import {
  getComposerSelection,
  setComposerSelection,
  writeComposerEditable,
} from '../composerEditable';

const { invoke, attachSource } = vi.hoisted(() => ({
  invoke: vi.fn(),
  attachSource: vi.fn(() => true),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function Fixture({
  sessionKey = 'first',
  initial = '',
  sendDisabled = false,
  streaming = false,
  onSend,
  onSteer,
}: {
  sessionKey?: string;
  initial?: string;
  sendDisabled?: boolean;
  streaming?: boolean;
  onSend?: () => void;
  onSteer?: () => void;
}) {
  const input = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(initial);
  return (
    <ComposerEditor
      input={input}
      draft={draft}
      error=""
      busy={false}
      streaming={streaming}
      onSteer={onSteer}
      sendDisabled={sendDisabled}
      sessionKey={sessionKey}
      history={['Older prompt', 'Newer prompt']}
      commands={[
        { name: 'new', description: 'New', run: () => {} },
        { name: 'clear', description: 'Clear', run: () => {} },
      ]}
      onDraftChange={setDraft}
      onInsertMention={attachSource}
      onSend={onSend ?? (() => setDraft(''))}
      onStop={() => {}}
    />
  );
}

function press(target: HTMLElement, key: string, options: KeyboardEventInit = {}) {
  return target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
  );
}

function change(element: HTMLDivElement | HTMLInputElement, text: string, caret = text.length) {
  if (element instanceof HTMLInputElement) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, text);
  } else {
    writeComposerEditable(element, text);
    setComposerSelection(element, caret);
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

it('recalls from empty text, respects caret boundaries, and restores the original draft', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Fixture initial={'Current draft\nwith a second line'} />));
    const field = host.querySelector<HTMLDivElement>('[data-chat-editor]')!;
    await act(async () => {
      field.focus();
      setComposerSelection(field, 0);
      expect(press(field, 'ArrowUp')).toBe(true);
    });
    expect(field.textContent).toBe('Current draft\nwith a second line');

    await act(async () => change(field, ''));
    await act(async () => {
      expect(press(field, 'ArrowUp', { isComposing: true })).toBe(true);
      expect(press(field, 'ArrowUp', { altKey: true })).toBe(true);
      expect(press(field, 'ArrowUp')).toBe(false);
    });
    expect(field.textContent).toBe('Newer prompt');
    expect(getComposerSelection(field).start).toBe(0);
    await act(async () => {
      expect(press(field, 'ArrowUp')).toBe(false);
    });
    expect(field.textContent).toBe('Older prompt');
    expect(getComposerSelection(field).start).toBe(0);

    await act(async () => {
      setComposerSelection(field, 2);
      expect(press(field, 'ArrowDown')).toBe(true);
    });
    expect(field.textContent).toBe('Older prompt');
    await act(async () => {
      setComposerSelection(field, 0);
      expect(press(field, 'ArrowDown')).toBe(false);
    });
    expect(field.textContent).toBe('Newer prompt');
    expect(getComposerSelection(field).start).toBe('Newer prompt'.length);
    await act(async () => {
      expect(press(field, 'ArrowDown')).toBe(false);
    });
    expect(field.textContent).toBe('');
    expect(getComposerSelection(field).start).toBe(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('keeps mention and slash choice navigation ahead of prompt history', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  invoke.mockImplementation(async (command) => {
    if (command === 'list_knowledge_entries')
      return [
        { id: 17, title: '文章一' },
        { id: 24, title: '文章二' },
      ];
    throw new Error(command);
  });
  try {
    await act(async () => root.render(<Fixture />));
    const field = host.querySelector<HTMLDivElement>('[data-chat-editor]')!;
    await act(async () => field.focus());
    for (const trigger of ['@', '/']) {
      await act(async () => change(field, trigger));
      expect([...host.querySelectorAll('[role="option"]')].map((item) => item.textContent)).toEqual(
        trigger === '@' ? ['文章一', '文章二'] : ['/newNew', '/clearClear']
      );
      await act(async () => {
        expect(press(field, 'ArrowDown')).toBe(false);
      });
      const options = host.querySelectorAll('[role="option"]');
      expect(options[1].getAttribute('aria-selected')).toBe('true');
      expect(field.textContent).toBe(trigger);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    invoke.mockReset();
    vi.unstubAllGlobals();
  }
});

it('searches knowledge articles and attaches the chosen one without sending the prompt', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  attachSource.mockClear();
  invoke.mockImplementation(async (command) => {
    if (command === 'search_knowledge_sidebar')
      return {
        items: [{ entry: { id: 17, title: '排障手册' }, group: { name: '工程' } }],
      };
    throw new Error(command);
  });
  try {
    await act(async () => root.render(<Fixture />));
    const field = host.querySelector<HTMLDivElement>('[data-chat-editor]')!;
    await act(async () => {
      field.focus();
      change(field, '提炼 @排障 再比较', '提炼 @排障'.length);
    });
    await act(async () =>
      vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledWith('search_knowledge_sidebar', {
          query: '排障',
          offset: 0,
          limit: 8,
        })
      )
    );
    expect(host.querySelector('[role="option"]')?.textContent).toContain('排障手册');
    await act(async () => press(field, 'Enter'));
    expect(field.textContent).toBe('提炼 @排障手册  再比较');
    expect(host.querySelector('[data-chat-mention-id="17"]')?.textContent).toBe('@排障手册');
    expect(attachSource).toHaveBeenCalledWith({ kind: 'knowledge', id: 17, title: '排障手册' });
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['search_knowledge_sidebar']);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    invoke.mockReset();
    vi.unstubAllGlobals();
  }
});

it('searches and previews history, cancels to the draft, and applies a selected prompt', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Fixture />));
    const field = host.querySelector<HTMLDivElement>('[data-chat-editor]')!;
    await act(async () => {
      field.focus();
      expect(press(field, 'ArrowUp', { shiftKey: true })).toBe(false);
    });
    const search = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(document.activeElement).toBe(search());
    expect(field.textContent).toBe('Newer prompt');
    await act(async () => change(search(), 'older'));
    expect(field.textContent).toBe('Older prompt');
    const editableOnFocus = vi.fn(() => field.getAttribute('contenteditable'));
    field.addEventListener('focus', editableOnFocus, { once: true });
    await act(async () => {
      press(search(), 'Escape');
    });
    expect(field.textContent).toBe('');
    expect(document.activeElement).toBe(field);
    expect(document.getSelection()?.anchorNode).toBe(field);
    expect(editableOnFocus).toHaveReturnedWith('true');

    await act(async () => {
      press(field, 'ArrowUp', { shiftKey: true });
    });
    await act(async () => {
      press(search(), 'Enter');
    });
    expect(field.textContent).toBe('Newer prompt');
    expect(getComposerSelection(field).start).toBe('Newer prompt'.length);
    expect(document.activeElement).toBe(field);
    expect(search()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('converts a native beforeinput paragraph into a soft line break', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const execCommand = vi.fn(() => true);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
  try {
    await act(async () => root.render(<Fixture />));
    const field = host.querySelector('[data-chat-editor]')!;
    const event = new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertParagraph',
    });
    expect(field.dispatchEvent(event)).toBe(false);
    expect(execCommand).toHaveBeenCalledWith('insertLineBreak');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(document, 'execCommand');
    vi.unstubAllGlobals();
  }
});

it('respects disabled delivery and keeps IME Enter from sending', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const send = vi.fn();
  try {
    await act(async () => root.render(<Fixture initial="Draft" sendDisabled onSend={send} />));
    const field = host.querySelector<HTMLElement>('[data-chat-editor]')!;
    act(() => {
      field.focus();
      press(field, 'Enter');
    });
    expect(send).not.toHaveBeenCalled();
    await act(async () => root.render(<Fixture initial="Draft" onSend={send} />));
    act(() => {
      press(field, 'Enter', { isComposing: true });
      // WebKit can send the candidate-confirming Enter after compositionend.
      const candidateEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(candidateEnter, 'keyCode', { value: 229 });
      expect(field.dispatchEvent(candidateEnter)).toBe(true);
      press(field, 'Enter', { repeat: true });
    });
    expect(send).not.toHaveBeenCalled();
    act(() => press(field, 'Enter'));
    expect(send).toHaveBeenCalledOnce();

    const steer = vi.fn();
    await act(async () =>
      root.render(<Fixture initial="Draft" streaming onSend={send} onSteer={steer} />)
    );
    act(() => press(field, 'Enter', { metaKey: true }));
    expect(steer).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

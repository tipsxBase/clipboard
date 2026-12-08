// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import type { ClipboardItem } from '@/types';
import { PopupWindow } from './PopupWindow';

const { events, hide, show } = vi.hoisted(() => ({
  events: new Map<string, (event: { payload: unknown }) => void>(),
  hide: vi.fn(async () => {}),
  show: vi.fn(async () => {}),
}));

vi.mock('@tauri-apps/api/core', async (actual) => ({
  ...(await actual<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    events.set(name, handler);
    return () => events.delete(name);
  }),
}));
vi.mock('@tauri-apps/api/window', async () => {
  const { listen } = await import('@tauri-apps/api/event');
  return { getCurrentWindow: () => ({ label: 'popup', hide, show, listen }) };
});
vi.mock('react-i18next', () => {
  const translation = { t: (key: string) => key, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
vi.mock('@/hooks/useSettings', () => ({
  useSettings: () => ({
    config: { compact_mode: false },
    loadConfig: async () => {},
    setupConfigListeners: async () => () => {},
  }),
}));

const record = (id: number, content: string): ClipboardItem => ({
  id,
  kind: 'text',
  content,
  data_type: 'text',
  timestamp: new Date(Date.UTC(2026, 0, id)).toISOString(),
  is_sensitive: false,
});
const removed = record(1, 'Old history');
const kept = { ...record(2, 'Protected history'), is_pinned: true };
let records: ClipboardItem[];
let nextResponse: Promise<ClipboardItem[]> | undefined;
let unavailable: number | undefined;
let fullRecord: ClipboardItem | undefined;
let pendingRecord: Promise<ClipboardItem | null> | undefined;
let pendingOcr: Promise<string> | undefined;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  hide.mockClear();
  show.mockClear();
  events.clear();
  records = [removed, kept];
  nextResponse = undefined;
  unavailable = undefined;
  fullRecord = undefined;
  pendingRecord = undefined;
  pendingOcr = undefined;
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (cmd, args) => {
      if (cmd === 'get_collections') return [];
      if (cmd === 'get_history') {
        if (nextResponse) {
          const response = nextResponse;
          nextResponse = undefined;
          return response;
        }
        const query = String((args as { query?: string })?.query ?? '').toLowerCase();
        const { page = 1, pageSize = 50 } = args as { page?: number; pageSize?: number };
        return records
          .filter(({ content }) => content.toLowerCase().includes(query))
          .slice((page - 1) * pageSize, page * pageSize);
      }
      if (cmd === 'get_history_count') return records.length;
      if (cmd === 'get_item_by_id') {
        if (pendingRecord) return pendingRecord;
        const { id } = args as { id: number };
        if (id === unavailable) return null;
        if (id === fullRecord?.id) return fullRecord;
        return records.find((record) => record.id === id) ?? null;
      }
      if (cmd === 'get_item_content')
        return records.find(({ id }) => id === (args as { id: number }).id)?.content;
      if (cmd === 'toggle_pin') {
        const { id } = args as { id: number };
        const item = records.find((record) => record.id === id);
        if (!item?.is_pinned) throw new Error('Expected the pinned fixture');
        records = [...records.filter((record) => record.id !== id), { ...item, is_pinned: false }];
        return false;
      }
      if (cmd === 'ocr_image') return pendingOcr;
      if (cmd === 'set_clipboard_item' || cmd === 'dismiss_clipboard_popup') return undefined;
      throw new Error(cmd);
    });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const open = () => act(async () => root.render(<PopupWindow />));
const notify = (name: string) => act(async () => events.get(name)?.({ payload: null }));
const searchField = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;
const listRegion = () => host.querySelector<HTMLElement>('[role="region"]')!;
const previewRegion = () => host.querySelector('[role="region"][aria-label="shortcuts.preview"]');
const findRow = (text: string) =>
  [...host.querySelectorAll('button')].find((button) => button.textContent?.includes(text))!;
const key = (target: EventTarget, value: string, modifiers?: KeyboardEventInit) =>
  act(async () =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...modifiers })
    )
  );

it('drops cleared history and its preview even when an older request finishes later', async () => {
  await open();
  expect(host.textContent).toContain('Old history');
  await key(listRegion(), ' ');
  expect(previewRegion()?.textContent).toContain('Old history');
  let finishPrevious!: (items: ClipboardItem[]) => void;
  nextResponse = new Promise((resolve) => {
    finishPrevious = resolve;
  });
  await notify('clipboard-update');
  expect(previewRegion()?.textContent ?? '').toContain('Old history');
  records = [kept];
  await notify('clipboard-history-cleared');
  expect(host.textContent).not.toContain('Old history');
  expect(previewRegion()).toBeNull();
  expect(host.textContent).toContain('Protected history');
  await act(async () => finishPrevious([removed, kept]));
  expect(host.textContent).not.toContain('Old history');
});

it('keeps the current search when the popup regains focus and navigates from the search field', async () => {
  await open();
  const search = host.querySelector<HTMLInputElement>('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      search,
      'protected'
    );
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.textContent).not.toContain('Old history');
  await notify('tauri://focus');
  expect(invoke).toHaveBeenCalledWith(
    'get_history',
    expect.objectContaining({ query: 'protected' })
  );
  expect(host.textContent).not.toContain('Old history');
  await key(search, 'ArrowDown');
  await key(search, 'Enter');
  expect(invoke).toHaveBeenCalledWith('set_clipboard_item', expect.objectContaining({ id: 2 }));
  expect(invoke).toHaveBeenCalledWith('dismiss_clipboard_popup');
  expect(hide).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
});

it('copies a clicked row and only dismisses the popup once', async () => {
  await open();
  const row = findRow('Old history');
  await act(async () => row.click());
  expect(invoke).toHaveBeenCalledWith('set_clipboard_item', expect.objectContaining({ id: 1 }));
  const commands = vi.mocked(invoke).mock.calls.map(([cmd]) => cmd);
  expect(commands.filter((cmd) => cmd === 'dismiss_clipboard_popup')).toHaveLength(1);
  expect(commands.indexOf('dismiss_clipboard_popup')).toBeGreaterThan(
    commands.indexOf('set_clipboard_item')
  );
  expect(hide).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
});

it('navigates to the next record and previews it without changing windows or copying', async () => {
  await open();
  const list = listRegion();
  await key(list, 'ArrowDown');
  await key(list, ' ');
  expect(previewRegion()?.textContent).toContain('Protected history');
  expect(list.textContent).toContain('Old history');
  await key(document.activeElement!, 'Escape');
  expect(previewRegion()).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith('dismiss_clipboard_popup');
  const preview = host.querySelector<HTMLButtonElement>('button[aria-label="actions.preview"]')!;
  await act(async () => preview.click());
  expect(previewRegion()?.textContent).toContain('Old history');
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
  expect(hide).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
});

it('uses Space to preview a history row reached with Tab', async () => {
  await open();
  const row = findRow('Old history');
  await act(async () => row.focus());
  await key(row, ' ');
  expect(previewRegion()?.textContent ?? '').toContain('Old history');
  expect(hide).not.toHaveBeenCalled();
});

it('starts with search focused and refocuses it on native activation', async () => {
  await open();
  expect(document.activeElement).toBe(searchField());
  await act(async () => findRow('Protected history').focus());
  await notify('tauri://focus');
  expect(document.activeElement).toBe(searchField());
  await key(searchField(), 'Enter');
  expect(invoke).toHaveBeenCalledWith('set_clipboard_item', expect.objectContaining({ id: 1 }));
});

it('allows plain digits in search and uses modifier plus digit to copy', async () => {
  await open();
  const search = searchField();
  await key(search, '2');
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
  await key(search, '2', { ctrlKey: true });
  expect(invoke).toHaveBeenCalledWith('set_clipboard_item', expect.objectContaining({ id: 2 }));
});

it('does not copy when Enter confirms text composition', async () => {
  await open();
  await key(searchField(), 'Enter', { isComposing: true });
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
});

it('can preview the selected result without leaving the search field first', async () => {
  await open();
  await key(searchField(), 'ArrowDown');
  await key(searchField(), 'Enter', { altKey: true });
  expect(previewRegion()?.textContent ?? '').toContain('Protected history');
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
});

it('queries database results without a second count or preview read for the quick panel', async () => {
  await open();
  await key(listRegion(), ' ');
  expect(previewRegion()?.textContent ?? '').toContain('Old history');
  expect(invoke).not.toHaveBeenCalledWith('get_history_count', expect.anything());
  expect(invoke).not.toHaveBeenCalledWith('get_item_content', expect.anything());
});

it('can reveal the next database page in the popup', async () => {
  records = Array.from({ length: 51 }, (_, index) => record(index + 1, `Record ${index + 1}`));
  await open();
  expect(host.textContent).not.toContain('Record 51');
  const more = findRow('clipboardPopup.loadMore');
  expect(more).toBeDefined();
  await act(async () => more.click());
  expect(host.textContent).toContain('Record 51');
});

it('retries the same database page after a failed load', async () => {
  records = Array.from({ length: 51 }, (_, index) => record(index + 1, `Record ${index + 1}`));
  await open();
  const more = findRow('clipboardPopup.loadMore');
  const previous = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    let failPage!: (error: Error) => void;
    nextResponse = new Promise((_, reject) => {
      failPage = reject;
    });
    await act(async () => more.click());
    await act(async () => failPage(new Error('query failed')));
    await act(async () => more.click());
    expect(host.textContent).toContain('Record 51');
  } finally {
    previous.mockRestore();
  }
});

it('reloads page boundaries after unpinning an item', async () => {
  records = [
    kept,
    ...Array.from({ length: 50 }, (_, index) => record(index + 3, `Result ${index + 1}`)),
  ];
  await open();
  const action = findRow('Protected history').parentElement!.querySelector<HTMLButtonElement>(
    'button[aria-label="clipboardPopup.itemActions"]'
  )!;
  await key(action, 'Enter');
  const unpin = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes('actions.unpin')
  )!;
  expect(unpin).toBeDefined();
  await act(async () => unpin.click());
  expect(host.textContent).toContain('Result 50');
  expect(host.textContent).not.toContain('Protected history');
  await act(async () => findRow('clipboardPopup.loadMore').click());
  expect(host.textContent).toContain('Protected history');
});

it('does not render a sensitive secret until its explicit preview is opened', async () => {
  records = [{ ...removed, content: 'a private token', is_sensitive: true }];
  await open();
  expect(host.textContent).not.toContain('a private token');
  await key(listRegion(), ' ');
  expect(previewRegion()?.textContent).toContain('a private token');
});

it('copies complete stored text and HTML rather than the displayed summary', async () => {
  fullRecord = { ...removed, content: 'Complete stored text', html_content: '<b>Complete</b>' };
  await open();
  await act(async () => findRow('Old history').click());
  expect(invoke).toHaveBeenCalledWith(
    'set_clipboard_item',
    expect.objectContaining({
      id: 1,
      content: 'Complete stored text',
      htmlContent: '<b>Complete</b>',
    })
  );
});

it('leaves the popup open with an error if the record has been removed', async () => {
  await open();
  unavailable = 1;
  await act(async () => findRow('Old history').click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('clipboardPopup.copyFailed');
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
  expect(invoke).not.toHaveBeenCalledWith('dismiss_clipboard_popup');
});

it('does not finish an in-flight copy after the user dismisses the popup', async () => {
  await open();
  let finishLookup!: (item: ClipboardItem) => void;
  pendingRecord = new Promise((resolve) => {
    finishLookup = resolve;
  });
  await act(async () => findRow('Old history').click());
  await key(searchField(), 'Escape');
  await act(async () => finishLookup(removed));
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
  expect(
    vi.mocked(invoke).mock.calls.filter(([command]) => command === 'dismiss_clipboard_popup')
  ).toHaveLength(1);
});

it('discards OCR output when the underlying history is cleared', async () => {
  records = [{ ...removed, kind: 'image', content: 'dGVzdA==' }];
  await open();
  await key(listRegion(), ' ');
  let finishOcr!: (text: string) => void;
  pendingOcr = new Promise((resolve) => {
    finishOcr = resolve;
  });
  const ocr = previewRegion()!.querySelector<HTMLButtonElement>('button[aria-label="actions.ocr"]')!;
  await act(async () => ocr.click());
  records = [];
  await notify('clipboard-history-cleared');
  await act(async () => finishOcr('Text from a cleared screenshot'));
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
  expect(previewRegion()).toBeNull();
});

it('does not offer quick OCR that would turn a sensitive image into an unprotected record', async () => {
  records = [{ ...removed, kind: 'image', is_sensitive: true, content: 'dGVzdA==' }];
  await open();
  await key(listRegion(), ' ');
  expect(previewRegion()).not.toBeNull();
  expect(previewRegion()?.querySelector('button[aria-label="actions.ocr"]')).toBeNull();
});

it('previews HTML formatting without rendering host layout classes or focusable controls', async () => {
  records = [
    {
      ...removed,
      html_content:
        '<p class="fixed" id="host" data-popup-preview>Rich text</p><input autofocus><b>Bold</b>',
    },
  ];
  await open();
  await key(listRegion(), ' ');
  const mode = [...previewRegion()!.querySelectorAll('button')].find(
    (button) => button.textContent === 'HTML'
  )!;
  await act(async () => mode.click());
  const preview = previewRegion()!;
  expect(preview.querySelector('b')?.textContent).toBe('Bold');
  expect(preview.querySelector('.fixed, #host, input, [data-popup-preview]')).toBeNull();
});

it('keeps the keyboard-selected row when the pointer passes over another item', async () => {
  await open();
  const first = findRow('Old history');
  await act(async () => first.focus());
  await act(async () =>
    findRow('Protected history').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  );
  expect(first.getAttribute('aria-current')).toBe('true');
  await key(first, 'Enter', { altKey: true });
  expect(previewRegion()?.textContent ?? '').toContain('Old history');
});

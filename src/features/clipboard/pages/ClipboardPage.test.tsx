// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClipboardPage } from './ClipboardPage';
import { useUpdater } from '@/hooks/useUpdater';
import type { Collection } from '@/types';

vi.mock('@tauri-apps/api/core', async (actual) => ({
  ...(await actual<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('react-i18next', () => {
  const translation = { t: (key: string) => key, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const sidebar = () => host.querySelector<HTMLElement>('#workspace-sidebar')!;
const search = () =>
  host.querySelector<HTMLInputElement>('.workspace-content input[type="search"]')!;
const button = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let collections: Collection[] = [{ id: 7, name: '研究笔记', created_at: '', icon: 'folder' }];
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === 'get_collections') return collections;
      if (command === 'get_history' || command === 'get_rules') return [];
      if (command === 'get_history_count') return 37;
      if (command === 'get_app_version') return '0.5.8';
      if (command === 'create_collection' && args && 'name' in args) {
        const collection = { id: 8, name: String(args.name), created_at: '' };
        collections = [...collections, collection];
        return collection;
      }
      if (command === 'delete_collection' && args && 'id' in args) {
        collections = collections.filter(({ id }) => id !== args.id);
        return undefined;
      }
      if (command === 'clear_history') return undefined;
      throw new Error(command);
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

async function openClipboard(entry = '/') {
  function Shell() {
    const updater = useUpdater();
    const [sidebarCollapsed, setCollapsed] = useState(false);
    const [isPaused, setPaused] = useState(false);
    return (
      <>
        <button type="button" aria-label="collapse" onClick={() => setCollapsed(!sidebarCollapsed)}>
          Collapse
        </button>
        <Outlet
          context={{
            updater,
            sidebarCollapsed,
            settings: {
              config: { clear_pinned_on_clear: false, clear_collected_on_clear: true },
              isPaused,
              togglePause: () => setPaused(!isPaused),
            },
          }}
        />
      </>
    );
  }
  const router = createMemoryRouter(
    [{ path: '/', element: <Shell />, children: [{ index: true, element: <ClipboardPage /> }] }],
    { initialEntries: [entry] }
  );
  await act(async () => root.render(<RouterProvider router={router} />));
}
const selectMenuItem = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === text
  );
const openMenu = (trigger: HTMLButtonElement) =>
  act(async () => {
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );
  });

it('keeps search in the list when the sidebar is collapsed and scopes results to the chosen collection', async () => {
  await openClipboard();
  expect(sidebar().querySelector('input')).toBeNull();
  expect(search()).not.toBeNull();
  expect(sidebar().textContent).not.toContain('37');
  await act(async () =>
    sidebar().querySelector<HTMLButtonElement>('button[title="研究笔记"]')!.click()
  );
  await act(async () => button('collapse').click());
  expect(sidebar().hidden).toBe(true);
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true })
    );
  });
  expect(document.activeElement).toBe(search());
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      search(),
      'Rust'
    );
    search().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        'get_history',
        expect.objectContaining({
          query: 'Rust',
          collectionScope: 'collection_detail',
          collectionId: 7,
        })
      )
    )
  );
});

it('only offers global clearing in History and describes which saved records it affects', async () => {
  await openClipboard();
  await openMenu(button('clipboardWorkspace.historyActions'));
  await act(async () => selectMenuItem('actions.clearHistory')?.click());
  const confirmation = document.querySelector('[role="alertdialog"]');
  expect(confirmation?.textContent).toContain('clipboardWorkspace.clearScope');
  expect(confirmation?.textContent).toContain('clipboardWorkspace.keepPinned');
  expect(confirmation?.textContent).toContain('clipboardWorkspace.removeCollected');
  expect(invoke).not.toHaveBeenCalledWith('clear_history');
  await act(async () =>
    confirmation?.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')?.click()
  );
  expect(invoke).not.toHaveBeenCalledWith('clear_history');
  await act(async () =>
    sidebar().querySelector<HTMLButtonElement>('button[title="研究笔记"]')!.click()
  );
  expect(button('clipboardWorkspace.historyActions')).toBeNull();
});

it('creates a collection from the sidebar and deletes only that collection after confirmation', async () => {
  await openClipboard();
  await act(async () => button('clipboardWorkspace.newCollection').click());
  const name = document.querySelector<HTMLInputElement>('#clipboard-collection-name')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      name,
      '项目资料'
    );
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    name.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  );
  const created = sidebar().querySelector('button[title="项目资料"]');
  expect(created?.getAttribute('aria-current')).toBe('true');
  const options = created!.parentElement!.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"]'
  )!;
  await openMenu(options);
  await act(async () => selectMenuItem('actions.delete')?.click());
  const confirmation = document.querySelector('[role="alertdialog"]');
  expect(confirmation?.textContent).toContain('collections.deleteConfirmDescription');
  expect(invoke).not.toHaveBeenCalledWith('delete_collection', expect.anything());
  await act(async () =>
    confirmation?.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-action"]')?.click()
  );
  expect(invoke).toHaveBeenCalledWith('delete_collection', { id: 8 });
  expect(sidebar().querySelector('button[title="项目资料"]')).toBeNull();
  expect(sidebar().querySelector('button[title="研究笔记"]')).not.toBeNull();
});

it('sends date filters to the list and offers a removable label on the right', async () => {
  await openClipboard();
  await openMenu(button('clipboardWorkspace.filters'));
  await act(async () => {
    selectMenuItem('clipboardWorkspace.date')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    );
  });
  const today = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (element) => element.textContent?.trim() === 'timeRange.today'
  );
  expect(today).not.toBeUndefined();
  await act(async () => today?.click());
  expect(invoke).toHaveBeenCalledWith(
    'get_history',
    expect.objectContaining({ timeRange: 'today' })
  );
  const chip = button('clipboardWorkspace.removeFilter');
  expect(sidebar().contains(chip)).toBe(false);
  await act(async () => chip.click());
  expect(button('clipboardWorkspace.removeFilter')).toBeNull();
  const countCalls = vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === 'get_history_count');
  expect(countCalls[countCalls.length - 1]?.[1]).toEqual(
    expect.objectContaining({ timeRange: null })
  );
});

it('opens the exact clipboard source even when it is absent from the loaded history', async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'get_item_by_id') {
      expect(args).toEqual({ id: 27 });
      return {
        id: 27,
        content: 'Verified source text',
        kind: 'text',
        timestamp: '2026-12-04 10:00:00',
      };
    }
    if (command === 'get_item_content') return 'Verified source text';
    return original(command, args);
  });
  await openClipboard('/?clipboard=27');
  expect(document.body.textContent).toContain('Verified source text');
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
});

it('creates snippets from their own view and keeps body editing in the action menu', async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'get_history') {
      return [
        {
          id: 27,
          kind: 'text',
          data_type: 'text',
          content: 'Formatted text',
          html_content: '<b>Formatted text</b>',
          timestamp: '2026-12-04 10:00:00',
        },
      ];
    }
    if (command === 'create_clipboard_snippet') return 28;
    return original(command, args);
  });

  await openClipboard();
  expect(host.textContent).not.toContain('HTML');
  expect(button('actions.newSnippet')).toBeNull();
  expect(host.querySelector('button[title="actions.edit"]')).toBeNull();
  expect(host.querySelector('button[title="actions.editNote"]')).not.toBeNull();
  await openMenu(host.querySelector<HTMLButtonElement>('button[title="quickActions.title"]')!);
  const edit = selectMenuItem('actions.edit');
  expect(edit).toBeDefined();
  await act(async () => edit!.click());
  const editor = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(editor.querySelector('h2')?.textContent).toBe('actions.edit');
  await act(async () =>
    [...editor.querySelectorAll('button')]
      .find((control) => control.textContent === 'settings.cancel')!
      .click()
  );

  await act(async () => button('clipboardWorkspace.snippets').click());
  expect(invoke).toHaveBeenCalledWith(
    'get_history',
    expect.objectContaining({ activeFilter: 'snippet' })
  );
  await act(async () => button('actions.newSnippet').click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const content = dialog.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      content,
      'Reusable text'
    );
    content.dispatchEvent(new Event('input', { bubbles: true }));
    const note = dialog.querySelector<HTMLInputElement>(
      'input[placeholder="editor.notePlaceholder"]'
    )!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      note,
      'Template title'
    );
    note.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    [...dialog.querySelectorAll('button')]
      .find((control) => control.textContent === 'settings.save')!
      .click()
  );
  expect(invoke).toHaveBeenCalledWith('create_clipboard_snippet', {
    content: 'Reusable text',
    note: 'Template title',
  });
  expect(invoke).not.toHaveBeenCalledWith('set_clipboard_item', expect.anything());
});

it('renders formatted clipboard content without exposing a format switch', async () => {
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'get_item_by_id') {
      return {
        id: 27,
        content: 'Formatted source',
        html_content: '<strong>Formatted source</strong>',
        kind: 'text',
        timestamp: '2026-12-04 10:00:00',
      };
    }
    if (command === 'get_item_content') return 'Formatted source';
    return original(command, args);
  });

  await openClipboard('/?clipboard=27');
  expect(host.querySelector('strong')?.textContent).toBe('Formatted source');
  expect([...host.querySelectorAll('button')].map((control) => control.textContent)).not.toContain(
    'Text'
  );
  expect([...host.querySelectorAll('button')].map((control) => control.textContent)).not.toContain(
    'HTML'
  );
});

it('confirms deletion of only the clicked history entry', async () => {
  let entries = [
    { id: 21, kind: 'text', content: 'Keep this entry', timestamp: '2026-12-08 10:00:00' },
    { id: 44, kind: 'text', content: 'Delete this entry', timestamp: '2026-12-08 09:00:00' },
  ];
  const originalInvoke = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args, options) => {
    if (command === 'get_history') return entries;
    if (command === 'delete_item' && args && 'id' in args) {
      entries = entries.filter(({ id }) => id !== args.id);
      return undefined;
    }
    return originalInvoke(command, args, options);
  });
  await openClipboard();
  const entry = [...host.querySelectorAll('.app-list-item')].find((row) =>
    row.textContent?.includes('Delete this entry')
  );
  const remove = entry?.querySelector<HTMLButtonElement>('button[title="actions.delete"]');
  expect(remove).toBeDefined();
  await act(async () => remove?.click());
  const confirm = () =>
    document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-action"]');
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
    'deleteDialog.description'
  );
  expect(invoke).not.toHaveBeenCalledWith('delete_item', expect.anything());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')?.click()
  );
  expect(invoke).not.toHaveBeenCalledWith('delete_item', expect.anything());
  await act(async () => remove?.click());
  await act(async () => confirm()?.click());
  expect(invoke).toHaveBeenCalledWith('delete_item', { id: 44 });
  expect(invoke).not.toHaveBeenCalledWith('delete_item', { id: 21 });
  expect(host.textContent).toContain('Keep this entry');
  expect(host.textContent).not.toContain('Delete this entry');
});

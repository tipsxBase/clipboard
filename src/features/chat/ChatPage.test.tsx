// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ChatPage } from './ChatPage';
import { encodeChatSources } from './chatSources';
import { useChatSources } from './useChatSources';

const { invoke, listeners } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, listener: (event: { payload: unknown }) => void) => {
    listeners.set(name, listener);
    return () => listeners.delete(name);
  },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function changeValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

it('loads a native OpenCode conversation and sends only the next message on that session', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const entries = [{ id: 'ses_existing', title: 'Earlier chat' }];
  const history = [
    { id: 'original', type: 'user', text: 'Earlier question' },
    {
      id: 'lookup',
      type: 'assistant',
      content: [
        { type: 'tool', name: 'clipo_list_knowledge_groups', state: { status: 'completed' } },
      ],
    },
    {
      id: 'reply',
      type: 'assistant',
      content: [
        { type: 'tool', name: 'clipo_search_knowledge', state: { status: 'completed' } },
        { type: 'tool', name: 'clipo_copy_text', state: { status: 'error' } },
        { type: 'text', text: 'Earlier answer [Original note](/knowledge?source=81)' },
      ],
    },
  ];
  let previousVersion: typeof history = [];
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === 'list_chat_sessions') return entries;
    if (command === 'get_chat_inbox') return [];
    if (command === 'get_chat_messages')
      return args?.id === 'ses_backup' ? previousVersion : history;
    if (command === 'stream_agent_chat') {
      const request = args?.request as {
        request_id: string;
        text: string;
        edit?: { message_id: string };
      };
      if (request.edit) {
        previousVersion = [...history];
        history.splice(-1, 1, { id: 'edited', type: 'user', text: request.text });
      } else {
        history.push({ id: 'next', type: 'user', text: request.text });
      }
      listeners.get('opencode-chat-stream')?.({
        payload: {
          request_id: request.request_id,
          event: { kind: 'SessionStarted', id: 'ses_existing', turn: 1 },
        },
      });
      return;
    }
    throw new Error(command);
  });

  try {
    const router = createMemoryRouter(
      [
        { path: '/chat', Component: ChatPage },
        { path: '/knowledge', element: <div>Original</div> },
      ],
      { initialEntries: ['/chat'] }
    );
    const reference = { kind: 'clipboard' as const, id: 27, title: 'Selected record' };
    await act(async () => root.render(<RouterProvider router={router} />));
    expect(host.textContent).not.toContain('chat.license');
    expect(host.textContent).not.toContain('Copyright (c) 2025 opencode');
    const select = host.querySelector<HTMLButtonElement>('button[title="Earlier chat"]')!;
    await act(async () => select.click());
    expect(host.textContent).toContain('Earlier answer');
    const activity = host.querySelectorAll<HTMLDetailsElement>('article details');
    expect(activity).toHaveLength(1);
    expect(activity[0].open).toBe(false);
    expect(activity[0].querySelector('summary')?.textContent).toContain('chat.activity.details');
    expect(activity[0].querySelector('summary')?.textContent).not.toContain('clipo_');
    expect(activity[0].textContent).toContain('clipo_list_knowledge_groups');
    expect(activity[0].textContent).toContain('clipo_search_knowledge');
    const failure = host.querySelector('[role="alert"]');
    expect(failure?.textContent).toContain('chat.activity.clipboardWrite.failed');
    expect(failure?.closest('details')).toBeNull();
    await act(async () => {
      useChatSources.getState().add([reference]);
    });
    expect(host.textContent).toContain(reference.title);
    const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input,
        'Follow up'
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLFormElement>('form')!.requestSubmit());
    expect(invoke).toHaveBeenCalledWith('stream_agent_chat', {
      request: {
        session_id: 'ses_existing',
        text: encodeChatSources('Follow up', [reference]),
        request_id: expect.any(String),
      },
    });
    expect(host.textContent).toContain('Follow up');
    expect(host.querySelector('a[href="/?clipboard=27"]')).not.toBeNull();
    expect(useChatSources.getState().sources).toHaveLength(0);
    expect(host.querySelectorAll('button[aria-label="chat.editLastInput"]')).toHaveLength(1);
    await act(async () => changeValue(input, 'Separate composer draft'));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="chat.editLastInput"]')!.click()
    );
    const editor = host.querySelector<HTMLTextAreaElement>('article textarea');
    expect(editor?.value).toBe('Follow up');
    expect(document.activeElement).toBe(editor);
    expect(input.value).toBe('Separate composer draft');
    await act(async () => {
      editor!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    const editButton = host.querySelector<HTMLButtonElement>(
      'button[aria-label="chat.editLastInput"]'
    )!;
    expect(document.activeElement).toBe(editButton);
    expect(host.querySelector('article textarea')).toBeNull();
    await act(async () => editButton.click());
    const reopenedEditor = host.querySelector<HTMLTextAreaElement>('article textarea')!;
    await act(async () => changeValue(reopenedEditor, 'Edited follow up'));
    await act(async () => reopenedEditor.form!.requestSubmit());
    expect(invoke).toHaveBeenCalledWith('stream_agent_chat', {
      request: {
        session_id: 'ses_existing',
        text: encodeChatSources('Edited follow up', [reference]),
        request_id: expect.any(String),
        edit: { message_id: 'next', backup_title: 'chat.editBackupTitle' },
      },
    });
    expect(host.querySelector('h1')?.textContent).toBe('Earlier chat');
    expect(host.textContent).toContain('Edited follow up');
    expect(host.textContent).not.toContain('Follow up');
    expect(input.value).toBe('Separate composer draft');
    expect(previousVersion.some((message) => message.id === 'next')).toBe(true);
    await act(async () =>
      host.querySelector<HTMLAnchorElement>('a[href="/knowledge?source=81"]')!.click()
    );
    expect(router.state.location.pathname + router.state.location.search).toBe(
      '/knowledge?source=81'
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useChatSources.setState({ sources: [] });
    listeners.clear();
    invoke.mockReset();
    vi.unstubAllGlobals();
  }
});

it('searches active and archived titles and keeps unsent text scoped to each conversation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  invoke.mockImplementation(async (command: string) => {
    if (command === 'list_chat_sessions') {
      return [
        { id: 'ses_clip', title: 'Clipboard ideas' },
        { id: 'ses_notes', title: 'Project notes' },
        { id: 'ses_old', title: 'Previous notes', time: { archived: Date.now() } },
      ];
    }
    if (command === 'get_chat_messages' || command === 'get_chat_inbox') return [];
    throw new Error(command);
  });

  try {
    const router = createMemoryRouter([{ path: '/chat', Component: ChatPage }], {
      initialEntries: ['/chat'],
    });
    await act(async () => root.render(<RouterProvider router={router} />));
    const searchTrigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="chat.search"]'
    )!;
    await act(async () => searchTrigger.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const search = dialog.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(document.activeElement).toBe(search);
    await act(async () => changeValue(search, '  NOTES '));
    const matches = [...dialog.querySelectorAll('[role="option"]')];
    expect(matches.map((result) => result.textContent)).toEqual([
      'Project notes',
      'Previous noteschat.archived',
    ]);
    await act(async () => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const composer = host.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => changeValue(composer, 'Unsent note'));
    await act(async () => {
      composer.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })
      );
    });
    const quickSearch = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
    await act(async () => changeValue(quickSearch, 'notes'));
    await act(async () => {
      quickSearch.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(quickSearch.getAttribute('aria-activedescendant')).toMatch(/ses_old$/);
    await act(async () => {
      quickSearch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(host.querySelector('h1')?.textContent).toBe('Previous notes');
    const historyTab = [...host.querySelectorAll<HTMLButtonElement>('aside button')].find(
      (button) => button.textContent === 'chat.history'
    )!;
    await act(async () => historyTab.click());
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[title="Clipboard ideas"]')!.click()
    );
    expect(composer.value).toBe('');
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[title="Project notes"]')!.click()
    );
    expect(composer.value).toBe('Unsent note');
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="chat.new"]')!.click()
    );
    expect(document.activeElement).toBe(composer);
    const suggestion = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('chat.suggestions.clipboard.title')
    )!;
    await act(async () => suggestion.click());
    expect(composer.value).toBe('chat.suggestions.clipboard.prompt');
    expect(invoke).not.toHaveBeenCalledWith('stream_agent_chat', expect.anything());
  } finally {
    await act(async () => root.unmount());
    host.remove();
    invoke.mockReset();
    vi.unstubAllGlobals();
  }
});

it('updates one activity summary while streaming and keeps write confirmation in view', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let finish = () => {};
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let requestId: string;
  const stream = (event: Record<string, unknown>) =>
    listeners.get('opencode-chat-stream')?.({ payload: { request_id: requestId, event } });
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (
      ['list_chat_sessions', 'get_chat_messages', 'get_chat_inbox', 'enqueue_chat_input'].includes(
        command
      )
    )
      return [];
    if (command === 'stream_agent_chat') {
      requestId = (args?.request as { request_id: string }).request_id;
      stream({ kind: 'SessionStarted', id: 'ses_current', turn: 1 });
      return pending;
    }
    if (command === 'reply_knowledge_chat_write') return;
    throw new Error(command);
  });
  try {
    const router = createMemoryRouter([{ path: '/chat', Component: ChatPage }], {
      initialEntries: ['/chat'],
    });
    await act(async () => root.render(<RouterProvider router={router} />));
    await act(async () => changeValue(host.querySelector('textarea')!, 'Find a project link'));
    await act(async () => host.querySelector('form')!.requestSubmit());
    await act(async () => stream({ kind: 'SessionReady', input_id: 'msg_initial' }));
    await act(async () => changeValue(host.querySelector('textarea')!, 'Send this when ready'));
    await act(async () => host.querySelector('form')!.requestSubmit());
    expect(invoke).toHaveBeenCalledWith('enqueue_chat_input', {
      id: 'ses_current',
      text: 'Send this when ready',
      delivery: 'queue',
    });
    await act(async () => {
      stream({
        kind: 'InboxQueued',
        input: { id: 'msg_queued', text: 'Send this when ready', delivery: 'queue' },
      });
    });
    const queue = host.querySelector('[aria-label="chat.queueTitle"]');
    expect(queue?.textContent).toContain('Send this when ready');
    await act(async () => changeValue(host.querySelector('textarea')!, 'Change direction now'));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="chat.steer"]')!.click()
    );
    expect(invoke).toHaveBeenCalledWith('enqueue_chat_input', {
      id: 'ses_current',
      text: 'Change direction now',
      delivery: 'steer',
    });
    await act(async () => {
      stream({ kind: 'ToolUseStart', id: 'first', tool_name: 'clipo_search_knowledge' });
      stream({ kind: 'ToolUseStart', id: 'second', tool_name: 'clipo_search_knowledge' });
      stream({ kind: 'ToolUseDone', id: 'first', status: 'done' });
    });
    const activity = host.querySelector<HTMLDetailsElement>('article details')!;
    expect(activity.open).toBe(false);
    expect(activity.querySelector('summary')?.textContent).toContain(
      'chat.activity.knowledge.running'
    );
    expect(Array.from(activity.querySelectorAll('li')).map((row) => row.textContent)).toEqual([
      'clipo_search_knowledgechat.activity.status.done',
      'clipo_search_knowledgechat.activity.status.running',
    ]);

    await act(async () => {
      stream({ kind: 'ToolUseDone', id: 'second', status: 'done' });
      stream({ kind: 'ToolUseStart', id: 'copy', tool_name: 'clipo_copy_text' });
      listeners.get('knowledge-chat-write-approval')?.({
        payload: {
          turn: 1,
          id: 'approval',
          operation: { kind: 'copy_text', text: 'The project link' },
        },
      });
    });
    const approval = host.querySelector('section[aria-label="chat.approval.label"]');
    expect(approval?.textContent).toContain('The project link');
    expect(approval?.closest('details')).toBeNull();
    await act(async () => {
      const decline = Array.from(approval!.querySelectorAll('button')).find(
        (button) => button.textContent === 'chat.approval.decline'
      );
      decline!.click();
    });
    expect(invoke).toHaveBeenCalledWith('reply_knowledge_chat_write', {
      turn: 1,
      id: 'approval',
      approved: false,
    });
    await act(async () => {
      stream({ kind: 'ToolUseDone', id: 'copy', status: 'declined' });
      stream({ kind: 'Done' });
    });
    expect(host.querySelectorAll('article details')).toHaveLength(1);
    expect(activity.querySelector('summary')?.textContent).toContain(
      'chat.activity.knowledge.done'
    );
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(activity.textContent).toContain('chat.activity.status.declined');
    await act(async () => {
      stream({ kind: 'InboxRemoved', id: 'msg_queued', delivered: true });
      stream({ kind: 'TextDelta', text: 'Reply to queued input' });
    });
    expect(host.querySelector('[aria-label="chat.queueTitle"]')).toBeNull();
    expect(host.textContent).toContain('Reply to queued input');
  } finally {
    await act(async () => finish());
    await act(async () => root.unmount());
    host.remove();
    listeners.clear();
    invoke.mockReset();
    vi.unstubAllGlobals();
  }
});

it.each([false, true])(
  'recovers a failed turn draft only if OpenCode did not save it (%s)',
  async (saved) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const text = 'Search for the project link';
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'list_chat_sessions') return [{ id: 'ses_new', title: 'Find a link' }];
      if (command === 'get_chat_inbox') return [];
      if (command === 'get_chat_messages') {
        return saved ? [{ id: 'persisted', type: 'user', text }] : [];
      }
      if (command === 'stream_agent_chat') {
        const request = args?.request as { request_id: string };
        listeners.get('opencode-chat-stream')?.({
          payload: {
            request_id: request.request_id,
            event: { kind: 'SessionStarted', id: 'ses_new', turn: 1 },
          },
        });
        throw new Error('Model is unavailable');
      }
      throw new Error(command);
    });

    try {
      const router = createMemoryRouter([{ path: '/chat', Component: ChatPage }], {
        initialEntries: ['/chat'],
      });
      await act(async () => root.render(<RouterProvider router={router} />));
      const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
      await act(async () => changeValue(input, text));
      await act(async () => host.querySelector<HTMLFormElement>('form')!.requestSubmit());
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('Model is unavailable');
      expect(input.value).toBe(saved ? '' : text);
      expect(host.querySelector('button[title="Find a link"]')?.getAttribute('aria-current')).toBe(
        'true'
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
      listeners.clear();
      invoke.mockReset();
      vi.unstubAllGlobals();
    }
  }
);

it('pins from a row menu without opening the chat and can find archived chats from the compact list', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const now = Date.now();
  let pinnedAt: number | undefined;
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === 'list_chat_sessions')
      return [
        { id: 'ses_active', title: 'Active chat', time: { updated: now } },
        {
          id: 'ses_pin',
          title: 'Useful chat',
          time: { updated: now },
          metadata: { clipoPinnedAt: pinnedAt },
        },
        { id: 'ses_archive', title: 'Old chat', time: { archived: now } },
      ];
    if (command === 'pin_chat_session') {
      expect(args).toEqual({ id: 'ses_pin', pinned: true });
      pinnedAt = now;
      return pinnedAt;
    }
    if (command === 'get_chat_messages' || command === 'get_chat_inbox') return [];
    throw new Error(command);
  });

  try {
    const router = createMemoryRouter([{ path: '/chat', Component: ChatPage }], {
      initialEntries: ['/chat'],
    });
    await act(async () => root.render(<RouterProvider router={router} />));
    const useful = host.querySelector<HTMLButtonElement>('button[title="Useful chat"]')!;
    await act(async () => {
      useful.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const pin = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === 'chat.pin'
    )!;
    await act(async () => pin.click());
    const pinned = host.querySelector<HTMLButtonElement>('button[title="Useful chat"]')!;
    expect(pinned.closest('section')?.textContent).toContain('chat.sessionGroups.pinned');
    expect(invoke).not.toHaveBeenCalledWith('get_chat_messages', expect.anything());

    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="chat.openHistory"]')!.click()
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const archiveTab = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === 'chat.archived'
    )!;
    await act(async () => archiveTab.click());
    expect(dialog.textContent).toContain('Old chat');
    expect(dialog.textContent).not.toContain('Active chat');
    const oldChat = dialog.querySelector<HTMLButtonElement>('button[title="Old chat"]')!;
    await act(async () => oldChat.click());
    expect(host.querySelector('h1')?.textContent).toBe('Old chat');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="chat.openHistory"]')!.click()
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="chat.new"]')!
        .click()
    );
    expect(host.querySelector('h1')?.textContent).toBe('chat.new');
    await vi.waitFor(() => expect(document.activeElement).toBe(host.querySelector('textarea')));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    listeners.clear();
    invoke.mockReset();
    vi.unstubAllGlobals();
  }
});

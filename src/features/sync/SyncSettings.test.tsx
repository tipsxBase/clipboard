// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SyncSettings } from './SyncSettings';
import { SyncedChats } from './TransferDialogs';
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }));
function button(label: string) {
  const found = Array.from(document.querySelectorAll('button')).find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label
  );
  if (!found) throw Error('Missing ' + label);
  return found;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function mount(content: React.ReactNode) {
  const div = document.createElement('div');
  document.body.appendChild(div);
  const root = createRoot(div);
  await act(async () => root.render(content));
  return async () => {
    await act(async () => root.unmount());
    div.remove();
    invoke.mockReset();
  };
}
async function fill(index: number, value: string) {
  const field = document.querySelectorAll('input')[index];
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('checks a picked folder and requires matching passwords before creating', async () => {
  let active = false;
  invoke.mockImplementation(async (_cmd, { action }) => {
    if (action === 'status')
      return {
        active,
        saved: active,
        provider: 'folder',
        path: '/Cloud/Clipo',
        last: '12:30',
        history: true,
      };
    if (action === 'folder') return '/Cloud/Clipo';
    if (action === 'test') return { empty: true };
    if (action === 'create') active = true;
    if (action === 'stop') active = false;
  });
  const dispose = await mount(<SyncSettings />);
  try {
    await click('Enable sync');
    await click('Choose folder');
    expect(invoke).toHaveBeenCalledWith('sync_action', {
      action: 'test',
      settings: { enabled: true, provider: 'folder', folder: '/Cloud/Clipo', password: '' },
    });
    expect(button('Start sync').disabled).toBe(true);
    await fill(0, 'example');
    await fill(1, 'different');
    expect(button('Start sync').disabled).toBe(true);
    expect(document.body.textContent).toContain('Passwords do not match');
    await fill(1, 'example');
    await act(async () =>
      document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
    );
    await click('Start sync');
    expect(invoke).toHaveBeenCalledWith('sync_action', {
      action: 'create',
      settings: {
        enabled: true,
        folder: '/Cloud/Clipo',
        provider: 'folder',
        password: 'example',
        history: true,
        chat: false,
      },
    });
    expect(document.body.textContent).toContain('/Cloud/Clipo');
    expect(document.body.textContent).toContain('Clipboard history');
    expect(document.querySelector('input[type=password]')).toBeNull();
    await click('Sync now');
    expect(invoke).toHaveBeenCalledWith('sync_action', { action: 'run', settings: null });
    await click('Stop sync');
    expect(active).toBe(false);
  } finally {
    await dispose();
  }
});

it('keeps failed checks on the connection step and joins only after explicit start', async () => {
  let failed = true;
  invoke.mockImplementation(async (_cmd, { action }) => {
    if (action === 'status') return { active: false, saved: false };
    if (action === 'test' && failed) throw Error('Storage HTTP 401');
    if (action === 'test') return { empty: false };
    if (action === 'join') throw Error('Wrong password or corrupted data');
  });
  const dispose = await mount(<SyncSettings />);
  try {
    await click('Enable sync');
    await click('S3');
    expect(button('Next').disabled).toBe(true);
    await click('WebDAV');
    await fill(0, 'https://example.org/sync/');
    await click('Next');
    expect(document.body.textContent).toContain('401');
    failed = false;
    await click('Next');
    expect(document.querySelectorAll('input[type=password]')).toHaveLength(1);
    await fill(0, 'secret');
    await click('Back');
    await click('Next');
    expect(button('Start sync').disabled).toBe(true);
    await fill(0, 'another');
    await click('Start sync');
    expect(invoke).toHaveBeenCalledWith('sync_action', {
      action: 'join',
      settings: {
        enabled: true,
        url: 'https://example.org/sync/',
        provider: 'webdav',
        password: 'another',
        history: false,
        chat: false,
      },
    });
    expect(document.body.textContent).toContain('Check the encryption password');
  } finally {
    await dispose();
  }
});

it('does not initialize a folder with unrecognized files', async () => {
  invoke.mockImplementation(async (_cmd, { action }) => {
    if (action === 'status') return { active: false };
    if (action === 'folder') return '/Documents';
    throw Error('Object not available yet');
  });
  const dispose = await mount(<SyncSettings />);
  try {
    await click('Enable sync');
    await click('Choose folder');
    expect(document.body.textContent).toContain('Choose an empty location');
    expect(document.querySelector('input[type=password]')).toBeNull();
  } finally {
    await dispose();
  }
});

it('opens synced text without invoking inference and requires explicit continuation', async () => {
  invoke.mockResolvedValue([
    { title: 'Topic', messages: [{ id: 'u', role: 'user', text: 'Question' }] },
  ]);
  const resume = vi.fn();
  const dispose = await mount(<SyncedChats busy={false} resume={resume} />);
  try {
    await click('Synced chats');
    await click('Topic');
    expect(resume).not.toHaveBeenCalled();
    await click('Continue in a new chat');
    expect(resume).toHaveBeenCalledWith('Topic\n\nuser: Question');
    expect(invoke).toHaveBeenCalledTimes(1);
  } finally {
    await dispose();
  }
});

it('retries keychain restore without sending settings and forgets on stop', async () => {
  let saved = true;
  let active = false;
  invoke.mockImplementation(async (_cmd, { action }) => {
    if (action === 'status') return { saved, active, folder: true, last: '' };
    if (action === 'restore') active = true;
    if (action === 'stop') {
      active = false;
      saved = false;
    }
    return {};
  });
  const dispose = await mount(<SyncSettings />);
  try {
    expect(button('Enable sync').getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('input[type=password]')).toBeNull();
    await click('Retry restore');
    expect(invoke).toHaveBeenCalledWith('sync_action', { action: 'restore', settings: null });
    expect(button('Sync now')).toBeTruthy();
    await click('Enable sync');
    expect(saved).toBe(false);
    expect(button('Enable sync').getAttribute('aria-checked')).toBe('false');
  } finally {
    await dispose();
  }
});
it('warns when only the current session can sync', async () => {
  invoke.mockResolvedValue({ active: true, saved: false, last: '', folder: false });
  const dispose = await mount(<SyncSettings />);
  try {
    expect(document.querySelector('[role=alert]')?.textContent).toContain('this session only');
  } finally {
    await dispose();
  }
});

it('shows a failed first transfer in the active session and allows retry without credentials', async () => {
  let active = false;
  let error: string | null = 'Connection failed';
  invoke.mockImplementation(async (_cmd, { action }) => {
    if (action === 'status')
      return {
        active,
        saved: active,
        provider: 's3',
        error: active ? error : null,
        last: error ? null : '12:34',
      };
    if (action === 'test') return { empty: false };
    if (action === 'join') {
      active = true;
      throw Error('Connection failed');
    }
    if (action === 'run') error = null;
  });
  const dispose = await mount(<SyncSettings />);
  try {
    await click('Enable sync');
    await click('S3');
    for (const [i, value] of [
      'https://example.org',
      'region',
      'bucket',
      '',
      'fixture-id',
      'fixture-key',
    ].entries())
      await fill(i, value);
    await click('Next');
    await fill(0, 'example');
    await click('Start sync');
    expect(document.body.textContent).toContain('Sync failed');
    expect(document.body.textContent).toContain('Connection failed');
    expect(document.querySelector('input[type=password]')).toBeNull();
    await click('Sync now');
    expect(document.body.textContent).toContain('12:34');
    expect(document.body.textContent).not.toContain('Connection failed');
  } finally {
    await dispose();
  }
});

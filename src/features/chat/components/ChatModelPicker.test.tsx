// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ChatModelPicker } from './ChatModelPicker';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('filters provider models, applies their selected variant, and closes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onChange = vi.fn();
  const onOpenChange = vi.fn();
  invoke.mockResolvedValue([
    { id: 'alpha', name: 'Alpha', variants: ['high'] },
    { id: 'beta', name: 'Beta', variants: ['low'] },
  ]);
  try {
    await act(async () =>
      root.render(
        <ChatModelPicker open onOpenChange={onOpenChange} onChange={onChange} model="alpha" />
      )
    );
    const search = document.querySelector<HTMLInputElement>('input[type="search"]');
    const update = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      update.call(search, 'Beta');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelector('input[value="alpha"]')).toBeNull();
    await act(async () => document.querySelector<HTMLInputElement>('input[value="beta"]').click());
    const variant = document.querySelector<HTMLSelectElement>('select');
    await act(async () => {
      variant.value = 'low';
      variant.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[type="submit"]').click()
    );
    expect(invoke).toHaveBeenCalledWith('get_chat_models');
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ id: 'beta', variant: 'low' });
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('keeps Settings available when the catalog cannot be loaded', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onSettings = vi.fn();
  const onChange = vi.fn();
  const onOpenChange = vi.fn();
  invoke.mockRejectedValue(new Error('catalog unavailable'));
  try {
    await act(async () =>
      root.render(
        <ChatModelPicker
          open
          onOpenChange={onOpenChange}
          onChange={onChange}
          onSettings={onSettings}
        />
      )
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('chat.modelsUnavailable');
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]').disabled).toBe(true);
    const settings = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'settings.title'
    );
    await act(async () => settings.click());
    expect(onSettings).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

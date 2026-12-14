import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { invoke } from '@tauri-apps/api/core';
import { beforeEach, expect, it, vi } from 'vitest';
import { useQuickActions } from '@/hooks/useQuickActions';
import { letterCase } from './bundled/letterCase';
import { createTextRegistry } from './textCommands';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ showToast: toast }) }));

let actions: ReturnType<typeof useQuickActions>;
function Probe(): null {
  actions = useQuickActions();
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  renderToStaticMarkup(createElement(Probe));
});

const item = { kind: 'text', content: 'Ab中', timestamp: '', id: 42 };
const textIds = ['text.trimWhitespace', 'text.copyUpper', 'text.copyLower', 'text.wrapCodeBlock'];

it.each([
  ['text', textIds],
  ['code', ['code.wrapCodeBlock', 'code.trimWhitespace']],
  ['url', ['url.openBrowser', 'url.copyMarkdownLink', ...textIds]],
  ['email', ['email.compose', ...textIds]],
  ['phone', ['phone.call', ...textIds]],
] as const)('keeps %s menu order without executing commands', (data_type, expected) => {
  expect(actions.getActionsForItem({ ...item, data_type }).map((a) => a.id)).toEqual(expected);
  expect(invoke).not.toHaveBeenCalled();
});

it.each([
  ['text', 'text.copyUpper', 'AB中'],
  ['text', 'text.copyLower', 'ab中'],
  ['text', 'text.wrapCodeBlock', '```\nAb中\n```'],
  ['code', 'code.wrapCodeBlock', '```\nAb中\n```'],
  ['url', 'url.copyMarkdownLink', '[Ab中](Ab中)'],
])('copies once for %s %s', async (data_type, id, content) => {
  const entry = Object.freeze({ ...item, data_type });
  const action = actions.getActionsForItem(entry).find((a) => a.id === id)!;
  expect(await actions.executeAction(action, entry)).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith('set_clipboard_item', { content, kind: 'text', id: null });
  expect(toast).toHaveBeenCalledWith('quickActions.copiedResult');
});

it('reports a failed copy without retrying', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('copy failed'));
    expect(await actions.executeAction(actions.getActionsForItem(item)[1], item)).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('quickActions.failed');
  } finally {
    log.mockRestore();
  }
});

it('rejects duplicate plugins and conflicting command IDs', () => {
  expect(() => createTextRegistry([letterCase, letterCase])).toThrow('Duplicate plugin');
  expect(() => createTextRegistry([letterCase, { ...letterCase, id: 'other' }])).toThrow(
    'Duplicate command'
  );
});

it('reproduces the exact bundled v1 package using the developer API', async () => {
  const { packageTextPlugin } = await import('./textApi');
  const { default: source } = await import('../../../src-tauri/src/plugins/json-format.js?raw');
  const expression = source.slice(source.indexOf('\n') + 1);
  const file = packageTextPlugin(
    {
      id: 'clipo.json-format',
      name: 'JSON Format',
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['selectedText'],
    },
    expression
  );
  expect(file).toBe(source);
});

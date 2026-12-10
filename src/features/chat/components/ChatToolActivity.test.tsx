// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolActivityBlock } from '@/hooks/useAiChat';
import { ChatToolActivity } from './ChatToolActivity';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count: number }) => (options ? `${key} ${options.count}` : key),
  }),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function call(id: string, name: string, status: ToolActivityBlock['status']): ToolActivityBlock {
  return { type: 'tool_use', id, name, status };
}

async function render(tools: ToolActivityBlock[], streaming: boolean) {
  await act(async () => root.render(<ChatToolActivity tools={tools} streaming={streaming} />));
  return host.querySelector('summary')!;
}

// OpenCode v2.4.4 session-ui/component-tests/tool-group.spec.ts exercises the same append interaction.
it.each([true, false])('keeps open=%s as the visible call count grows', async (open) => {
  const read = call('first', 'clipo_search_knowledge', 'done');
  const summary = await render([read], true);
  const group = summary.parentElement as HTMLDetailsElement;
  expect(group.open).toBe(false);

  await act(async () => summary.click());
  if (!open) await act(async () => summary.click());
  summary.focus();
  const first = group.querySelector('li');

  const nextSummary = await render([read, call('second', 'clipo_get_knowledge', 'running')], true);
  expect(nextSummary).toBe(summary);
  expect(nextSummary.textContent).toContain('chat.activity.callCount 2');
  expect(nextSummary.textContent).toContain('chat.activity.knowledge.running');
  expect(group.open).toBe(open);
  expect(document.activeElement).toBe(summary);
  expect(group.querySelector('li')).toBe(first);
});

it('keeps tool payloads out of the disclosure and shows unfinished calls as interrupted', async () => {
  const read = {
    ...call('first', 'clipo_search_knowledge', 'running'),
    input: { query: 'private query' },
    output: 'private result',
    metadata: { path: 'private path' },
  };
  const summary = await render([read, call('second', 'clipo_copy_text', 'declined')], false);
  await act(async () => summary.click());

  expect(host.querySelector('ul')?.textContent).toContain('chat.activity.status.interrupted');
  expect(host.querySelector('ul')?.textContent).toContain('chat.activity.status.declined');
  expect(host.textContent).not.toMatch(/private (query|result|path)/);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

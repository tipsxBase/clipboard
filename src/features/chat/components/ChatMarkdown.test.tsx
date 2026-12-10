// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderMermaidSource } from '@/features/knowledge/source-editor/markdownMedia';
import { ChatMessageBubble } from './ChatMessageBubble';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => false }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  invoke.mockReset();
});

async function render(content: string, isStreaming = false) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ChatMessageBubble message={{ id: 'answer', role: 'assistant', content, isStreaming }} />
      </MemoryRouter>
    );
  });
}

it('retains settled text and code nodes and wraps a code block without altering copied source', async () => {
  const prefix = '## Answer\n\n```text\n  <example>\n\n```\n\n';
  await render(prefix + 'Working', true);
  const heading = host.querySelector('h2');
  const code = host.querySelector('pre code');
  const wrap = host.querySelector<HTMLButtonElement>('[aria-label="chat.wrapCode"]');
  expect(wrap).not.toBeNull();
  await act(async () => wrap.click());
  await render(prefix + 'Working further', true);
  await render(prefix + 'Working further', false);
  expect(host.querySelector('h2')).toBe(heading);
  expect(host.querySelector('pre code')).toBe(code);
  expect(host.querySelector('[aria-label="chat.unwrapCode"]')).toBe(wrap);
  expect(wrap.getAttribute('aria-pressed')).toBe('true');
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="chat.copyCode"]').click()
  );
  expect(invoke).toHaveBeenCalledWith('copy_chat_text', { text: '  <example>\n' });
});

it('heals the streamed tail and back-patches only the paragraph with a late link definition', async () => {
  const prefix = 'Read [docs][guide].\n\nUnrelated paragraph.\n\n';
  await render(prefix + 'Pending **format', true);
  const unrelated = host.querySelectorAll('p')[1];
  expect(host.querySelector('strong')?.textContent).toBe('format');
  expect(host.querySelector('a[href="https://example.com/guide"]')).toBeNull();
  await render(prefix + 'Pending **format**\n\n[guide]: https://example.com/guide', true);
  expect(host.querySelector('a[href="https://example.com/guide"]')?.textContent).toBe('docs');
  expect(host.querySelectorAll('p')[1]).toBe(unrelated);
});

it('paces a large streamed update and shows the complete reply immediately when it settles', async () => {
  vi.useFakeTimers();
  try {
    const prefix = 'A short start.';
    const message = `${prefix} ${'streaming words '.repeat(90)}Final words.`;
    await render(prefix, true);
    await render(message, true);
    expect(host.querySelector('p')?.textContent).toBe(prefix);
    await act(async () => vi.advanceTimersByTime(24));
    expect(host.querySelector('p')?.textContent).toContain('streaming words');
    expect(host.querySelector('p')?.textContent).not.toContain('Final words.');
    await render(message);
    expect(host.querySelector('p')?.textContent).toBe(message);
  } finally {
    vi.useRealTimers();
  }
});

it('preserves open fence source and waits for the full closing delimiter', async () => {
  const open = '~~~~text title=example\nfirst line\n';
  await render(open, true);
  const code = host.querySelector('pre code');
  expect(code?.textContent).toBe('first line\n');
  await render(open + '~~~', true);
  expect(host.querySelector('[data-code-complete]')?.getAttribute('data-code-complete')).toBe(
    'false'
  );
  await render(open + '~~~~', true);
  expect(host.querySelector('[data-code-complete]')?.getAttribute('data-code-complete')).toBe(
    'true'
  );
  expect(host.querySelector('pre code')).toBe(code);
  expect(code?.textContent).toBe('first line');
});

it('renders accessible inline and fenced math while keeping pending math fences as code', async () => {
  const prefix = 'Price $12. Formula $P(x_{t+1})$. Code `$x$`.\n\n';
  await render(prefix + '```math\nx^2', true);
  const formula = host.querySelector('math');
  expect(formula?.querySelector('annotation')?.textContent).toBe('P(x_{t+1})');
  expect(host.querySelector('pre code')?.textContent.trim()).toBe('x^2');
  await render(prefix + '```math\nx^2\n```', true);
  expect(host.querySelector('math')).toBe(formula);
  expect(host.querySelectorAll('math')).toHaveLength(2);
  expect(host.querySelector('[data-chat-math-source="x^2"] .katex-display')).not.toBeNull();
  expect(host.querySelector('p code')?.textContent).toBe('$x$');
});

it('permits app references, web links and images while discarding untrusted browsing targets', async () => {
  await render(
    [
      '[Original note](/knowledge?source=81) [Site](https://example.com/) [File](file:///etc/hosts)',
      '![Remote](https://example.com/image.png) ![Local](/private/test.png)',
      '<details open><summary>More</summary><p onclick="alert(1)">Explanation</p></details>',
      '<iframe src="https://example.com/"></iframe><input type="checkbox">',
      '- [x] Task',
    ].join('\n\n')
  );
  expect(host.querySelector('a[href="/knowledge?source=81"]')?.textContent).toBe('Original note');
  expect(host.querySelector('a[href="https://example.com/"]')?.getAttribute('rel')).toBe(
    'noopener noreferrer'
  );
  expect(host.querySelector('a[href^="file:"]')).toBeNull();
  expect(host.querySelector('img[alt="Remote"]')?.getAttribute('referrerpolicy')).toBe(
    'no-referrer'
  );
  expect(host.querySelector('img[alt="Local"]')).toBeNull();
  expect(host.querySelector('details summary')?.textContent).toBe('More');
  expect(host.querySelector('iframe, [onclick]')).toBeNull();
  expect(host.querySelectorAll('input')).toHaveLength(1);
  expect(host.querySelector('input:checked:disabled')).not.toBeNull();
});

it('keeps referenced GFM notes and scopes their links to the current message', async () => {
  const prefix = 'First[^alpha], again[^alpha], missing[^no].';
  const message = prefix + '\n\n[^alpha]: Note with **formatting**.\n\n    Continued.';
  await render(prefix, true);
  expect(host.querySelector('sup a')).toBeNull();
  await render(message, true);
  expect(host.querySelectorAll('sup a')).toHaveLength(2);
  await render(message);
  const references = [...host.querySelectorAll<HTMLAnchorElement>('sup a')];
  expect(references.map((reference) => reference.textContent)).toEqual(['1', '1']);
  const destination = host.querySelector('section li');
  expect(destination?.textContent).toContain('Continued.');
  expect(destination?.querySelector('strong')?.textContent).toBe('formatting');
  expect(references.every((reference) => reference.hash === `#${destination?.id}`)).toBe(true);
  expect(host.textContent).toContain('missing[^no]');
});

it('copies a partial Markdown selection as plain text and semantic HTML', async () => {
  await render('Copy **this phrase** to a document.');
  const strong = host.querySelector('strong')!;
  strong.setAttribute('style', 'color:white');
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(strong.firstChild!, 0);
  range.setEnd(strong.firstChild!, 4);
  selection.removeAllRanges();
  selection.addRange(range);
  const copy = new Event('copy', { bubbles: true, cancelable: true });
  const setData = vi.fn();
  Object.defineProperty(copy, 'clipboardData', { value: { setData } });
  strong.dispatchEvent(copy);
  expect(setData).toHaveBeenCalledWith('text/plain', 'this');
  expect(setData).toHaveBeenCalledWith(
    'text/html',
    expect.stringContaining('<strong>this</strong>')
  );
  expect(setData.mock.calls[1]?.[1]).not.toContain('style=');
  selection.removeAllRanges();
});

it('resets diagram zoom before Escape closes the preview and returns focus', async () => {
  Object.defineProperties(SVGElement.prototype, {
    getBBox: { configurable: true, value: () => ({ x: 0, y: 0, width: 100, height: 24 }) },
    getComputedTextLength: { configurable: true, value: () => 80 },
  });
  try {
    const source = 'flowchart LR\n  A --> B';
    await renderMermaidSource(source, false);
    await render('```mermaid\n' + source + '\n```');
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="chat.openDiagram"]');
    await act(async () => trigger.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const zoom = dialog.querySelector<HTMLButtonElement>('[aria-label="chat.zoomIn"]');
    expect(zoom).not.toBeNull();
    await act(async () => zoom.click());
    const level = dialog.querySelector('[aria-label="chat.resetZoom"]');
    expect(level.textContent).toBe('141%');
    const escape = () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await act(async () => escape());
    expect(level.textContent).toBe('100%');
    await act(async () => escape());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  } finally {
    Reflect.deleteProperty(SVGElement.prototype, 'getBBox');
    Reflect.deleteProperty(SVGElement.prototype, 'getComputedTextLength');
  }
});

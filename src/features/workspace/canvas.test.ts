// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { editorRecord } from '../../../scripts/official-views.mjs';

const html = editorRecord('board.package') ?? '';

type Entry = { key: string; revision: string; summary: string; value: string };
const data = new Map<string, Entry>();
let revision = 0;
const storage = vi.fn(async (request: Entry & { op: string }) => {
  const { key, op, summary, value } = request;
  if (op === 'latest') return [...data.keys()].reverse()[0] ?? null;
  if (op === 'get') return data.get(key);
  if ((data.get(key)?.revision ?? null) !== request.revision) throw 'conflict';
  if (op === 'delete') return data.delete(key);
  const entry = { key, summary, value, revision: String(++revision) };
  data.delete(key);
  data.set(key, entry);
  return { key, summary, revision: entry.revision };
});

const button = (id: string) => document.querySelector<HTMLButtonElement>('#' + id)!;
const title = () => document.querySelector('#title')!.textContent!;
async function select(key: string | null) {
  await (
    window as unknown as { openRecord: (nonce: string, key: string | null) => Promise<void> }
  ).openRecord('test', key);
  return document.title === 'saved-test';
}
function seed(key: string, summary: string) {
  data.set(key, {
    key,
    summary,
    revision: String(++revision),
    value: JSON.stringify({ version: 1, lines: [] }),
  });
}
const wait = () => new Promise((resolve) => setTimeout(resolve, 0));
const start = async () => {
  document.body.innerHTML = html;
  const source = document.querySelector('script')!.textContent!;
  // Exercise the bundled page with an isolated in-memory adapter.
  const invoke = (command: string, args: { request: Parameters<typeof storage>[0] }) => {
    expect(command).toBe('private_storage');
    return storage(args.request);
  };
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  await new Function(source.replace(/\n\s*startBoard\(/, '\nreturn startBoard('))();
};

beforeEach(async () => {
  storage.mockClear();
  data.clear();
  vi.stubGlobal('mountEditor', (initial: typeof scene, callback: typeof edit) => {
    scene = initial;
    edit = callback;
  });
  await start();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

let scene: { elements: unknown[] };
let edit: (drawing: typeof scene) => void;
function stroke(elements: unknown[] = [{ type: 'rectangle', width: 19 }]) {
  scene = { type: 'excalidraw', version: 2, elements, files: {} } as typeof scene;
  edit(scene);
}
async function flush() {
  await (window as unknown as { flushBoard: (nonce: string) => Promise<void> }).flushBoard('test');
}
it.skipIf(!html)('converts legacy strokes to relative points without modifying the original', async () => {
  seed('old', 'Legacy');
  const value = JSON.stringify({
    version: 1,
    lines: [
      [
        [5, 8],
        [19, 6],
      ],
    ],
  });
  data.get('old')!.value = value;
  expect(await select('old')).toBe(true);
  expect(scene.elements[0]).toMatchObject({
    type: 'freedraw',
    x: 5,
    y: 8,
    points: [
      [0, 0],
      [14, -2],
    ],
  });
  await flush();
  expect(data.get('old')!.value).toBe(value);
  stroke(scene.elements);
  await flush();
  expect(JSON.parse(data.get('old')!.value).version).toBe(2);
});
it.skipIf(!html)('shows a saved check beside the title only after loading or saving', async () => {
  seed('one', 'First');
  await select('one');
  const status = document.querySelector('header #status')!;
  expect(status.hasAttribute('data-saved')).toBe(true);
  stroke();
  expect(status.hasAttribute('data-saved')).toBe(false);
  expect(status.textContent).not.toBe('');
  await flush();
  expect(status.textContent).toBe('');
  expect(status.hasAttribute('data-saved')).toBe(true);
  expect(status.getAttribute('aria-label')).toBeTruthy();
});

it.skipIf(!html)('flushes strokes before host selection and restores the most recently edited drawing', async () => {
  seed('one', 'First');
  seed('two', 'Second');
  expect(await select('one')).toBe(true);
  stroke();
  expect(await select('two')).toBe(true);
  expect(title()).toBe('Second');
  expect(JSON.parse(data.get('one')!.value).elements[0].width).toBe(19);
  await start();
  expect(title()).toBe('First');
  stroke([]);
  await flush();
  expect(JSON.parse(data.get('one')!.value).elements).toEqual([]);
});

it.skipIf(!html)('retains the current editor if flushing fails before selection', async () => {
  seed('one', 'First');
  seed('two', 'Second');
  await select('one');
  storage.mockRejectedValueOnce('quota');
  stroke();
  expect(await select('two')).toBe(false);
  expect(title()).toBe('First');
  expect(button('retry').hidden).toBe(false);
  button('retry').click();
  await wait();
  expect(JSON.parse(data.get('one')!.value).elements).toHaveLength(1);
});

it.skipIf(!html)('preserves conflicting edits as a separate copy', async () => {
  seed('one', 'First');
  await select('one');
  data.get('one')!.revision = 'external';
  stroke();
  await flush();
  expect(button('copy').hidden).toBe(false);
  button('copy').click();
  await wait();
  expect(data.size).toBe(2);
  expect(JSON.parse(data.get('one')!.value).lines).toEqual([]);
});

it.skipIf(!html)('requires confirmation to discard unsaved edits', async () => {
  const dialog = document.querySelector('dialog')!;
  dialog.showModal = vi.fn();
  dialog.close = vi.fn();
  seed('one', 'First');
  await select('one');
  storage.mockRejectedValueOnce('quota');
  stroke();
  await flush();
  button('discard').click();
  button('cancel').click();
  expect(scene.elements).toHaveLength(1);
  button('discard').click();
  button('confirm').click();
  await wait();
  expect(scene.elements).toHaveLength(0);
});

it.skipIf(!html)('resets the canvas after deletion of the last drawing', async () => {
  seed('one', 'First');
  await select('one');
  data.clear();
  expect(await select(null)).toBe(true);
  expect(title()).not.toBe('First');
  stroke();
  await flush();
  expect(data.has('one')).toBe(false);
  expect(data.size).toBe(1);
});

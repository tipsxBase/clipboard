// @vitest-environment jsdom
import { groups } from './shortcuts';
import { TextSelection } from '@milkdown/kit/prose/state';
import { editorViewCtx } from '@milkdown/kit/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from './preferences';
import { mountEditor, type RichEditor } from './rich-editor';
import { redo, undo } from '@milkdown/kit/prose/history';
import { EditorView as CodeMirrorView } from '@codemirror/view';
import type { EditorView } from '@milkdown/kit/prose/view';

// Capture the actual Crepe instance; all its plugins, node views and controls remain real.
const instances = vi.hoisted(() => [] as import('@milkdown/crepe').Crepe[]);
vi.mock('@milkdown/crepe', async (original) => {
  const module = await original<typeof import('@milkdown/crepe')>();
  return {
    ...module,
    Crepe: class extends module.Crepe {
      constructor(config: ConstructorParameters<typeof module.Crepe>[0]) {
        super(config);
        instances.push(this);
      }
    },
  };
});
const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));

let editor: RichEditor | undefined;
const notice = vi.fn();
const recover = vi.fn();
const change = vi.fn();

beforeAll(() => {
  // jsdom has no viewport/layout observers. Deliver visibility, leaving the real CodeMirror
  // and Vue components to mount and handle their own events.
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        queueMicrotask(() =>
          this.callback(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          )
        );
      }
      unobserve() {}
      disconnect() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
beforeEach(() => {
  vi.clearAllMocks();
  instances.length = 0;
  mermaid.render.mockResolvedValue({ svg: '<svg><text>Diagram</text></svg>' });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn(async () => {}) },
  });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => true) });
});
afterEach(async () => {
  await editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

async function open(markdown: string, readOnly = false) {
  const root = document.body.appendChild(document.createElement('main'));
  editor = await mountEditor(root, markdown, {
    readOnly,
    change,
    recover,
    notice,
    preferences: { ...DEFAULT_PREFERENCES },
    pending() {},
  });
  return { root, view: instances[instances.length - 1]!.editor.ctx.get(editorViewCtx) };
}

/** Document position at the start or end of the textblock whose text is exactly `text`. */
function textblock(view: EditorView, text: string, edge: 'start' | 'end'): number {
  let found: number | undefined;
  view.state.doc.descendants((node, pos) => {
    if (found === undefined && node.isTextblock && node.textContent === text)
      found = pos + 1 + (edge === 'end' ? node.content.size : 0);
    return found === undefined;
  });
  if (found === undefined) throw new Error(`No textblock reads "${text}"`);
  return found;
}

async function copyButton(root: HTMLElement) {
  await vi.waitFor(() => expect(root.querySelector('button.copy-button')).not.toBeNull());
  return root.querySelector<HTMLButtonElement>('button.copy-button')!;
}

describe('production MilkO with real Crepe controls', () => {
  it('uses the current appearance for code blocks on first render and theme changes', async () => {
    const { root } = await open('```ts\nconst n = 1\n```');
    await copyButton(root);
    const cm = CodeMirrorView.findFromDOM(root.querySelector('.cm-content')!)!;
    const isDark = () => cm.state.facet(CodeMirrorView.darkTheme);
    expect(isDark()).toBe(false);
    for (const appearance of ['dark', 'light'] as const) {
      editor!.configure({ ...DEFAULT_PREFERENCES, appearance });
      await vi.waitFor(() => expect(isDark()).toBe(appearance === 'dark'));
    }
    expect(change).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'refreshes mounted CodeMirror read-only state in both directions (initially %s), without document edits',
    async (initial) => {
      const original = 'Before.\n\n```text\nProtected code\n```\n';
      const { root, view } = await open(original, initial);
      await copyButton(root);
      const content = root.querySelector<HTMLElement>('.cm-content')!;
      const cm = CodeMirrorView.findFromDOM(content)!;
      for (const readOnly of [initial, !initial, initial, false]) {
        editor!.setReadOnly(readOnly);
        expect(view.editable).toBe(!readOnly);
        expect(cm.state.readOnly).toBe(readOnly);
        expect(content.getAttribute('contenteditable')).toBe(String(!readOnly));
        expect(root.querySelector('.cm-content')).toBe(content);
        expect(editor!.getSource()).toBe(original);
      }
      expect(change).not.toHaveBeenCalled();
      cm.focus();
      cm.dispatch({ changes: { from: 0, insert: 'Writable ' } });
      expect(editor!.getSource()).toBe(original.replace('Protected', 'Writable Protected'));
    }
  );

  it('rejects a stale language-picker choice while read-only and cannot save it with later prose typing', async () => {
    const original = 'Before.\n\n```text\nexample code\n```\n';
    const { root, view } = await open(original);
    await copyButton(root);
    root.querySelector<HTMLButtonElement>('.language-button')!.click();
    await vi.waitFor(() =>
      expect(root.querySelector('.language-list-item[data-language]')).not.toBeNull()
    );
    const choice = [
      ...root.querySelectorAll<HTMLElement>('.language-list-item[data-language]'),
    ].find((item) => item.dataset.language === 'C')!;
    expect(choice).toBeDefined();
    const doc = view.state.doc;
    editor!.setReadOnly(true);
    choice.click(); // Retain the old DOM control, just as an already-queued UI event can.
    await Promise.resolve();
    expect(view.state.doc).toBe(doc);
    expect(root.querySelector<HTMLElement>('.language-picker')!.hidden).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('.language-button')!.disabled).toBe(true);
    expect(editor!.getSource()).toBe(original);
    expect(change).not.toHaveBeenCalled();
    editor!.setReadOnly(false);
    view.dispatch(view.state.tr.insertText('X', 1));
    expect(editor!.getSource()).toBe('X' + original);
    expect(recover).not.toHaveBeenCalled();
  });

  it('blocks document-changing transactions while read-only but permits host replacements', async () => {
    const { view } = await open('Original.\n', true);
    const before = view.state.doc;
    view.dispatch(view.state.tr.insertText('Forbidden ', 1));
    expect(view.state.doc).toBe(before);
    expect(change).not.toHaveBeenCalled();
    editor!.replaceMarkdown('Outside replacement.\n');
    expect(editor!.getSource()).toBe('Outside replacement.\n');
    expect(view.state.doc.textContent).toBe('Outside replacement.');
    expect(change).not.toHaveBeenCalled();
  });
  it.each(['First', '# First'])(
    'undoes a dropped block independently after focus loss: %s',
    async (first) => {
      const { view } = await open(first + '\n\nSecond\n\nThird\n');
      view.focus();
      view.dispatch(view.state.tr.insertText('!', textblock(view, 'First', 'end')));
      const typed = editor!.getSource();
      const block = view.state.doc.firstChild!;
      const tr = view.state.tr.delete(0, block.nodeSize);
      tr.insert(tr.doc.firstChild!.nodeSize, block);
      view.dispatch(tr.setMeta('uiEvent', 'drop'));
      view.dom.blur();
      const moved = editor!.getSource();
      expect(moved).toBe('Second\n\n' + first + '!\n\nThird\n');
      await vi.waitFor(() => expect(document.activeElement).toBe(view.dom));
      const shortcut = (shiftKey: boolean) => {
        const mac = /Mac/.test(navigator.platform);
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'z',
            bubbles: true,
            cancelable: true,
            ctrlKey: !mac,
            metaKey: mac,
            shiftKey,
          })
        );
        return editor!.getSource();
      };
      expect(shortcut(false)).toBe(typed);
      expect(shortcut(true)).toBe(moved);
      expect(recover).not.toHaveBeenCalled();
    }
  );

  it('restores the exact Markdown on undo after deleting all blocks', async () => {
    const source = '## 开发说明\n\n- 第一条\n- 第二条\n\n## 任务\n\n正文';
    const { view } = await open(source);
    view.dispatch(view.state.tr.delete(0, view.state.doc.content.size));
    expect(editor!.getSource().trim()).toBe('');
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(editor!.getSource()).toBe(source);
    expect(recover).not.toHaveBeenCalled();
  });

  it('moves a heading across a tight list without normalizing the source', async () => {
    const source = '## 开发说明\n\n- 第一条\n- 第二条\n\n## 任务\n\n正文';
    const { view } = await open(source);
    const block = view.state.doc.firstChild!;
    const tr = view.state.tr.delete(0, block.nodeSize);
    tr.insert(tr.doc.firstChild!.nodeSize, block);
    view.dispatch(tr.setMeta('uiEvent', 'drop'));
    expect(editor!.getSource()).toBe('- 第一条\n- 第二条\n\n## 开发说明\n\n## 任务\n\n正文');
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(editor!.getSource()).toBe(source);
    expect(recover).not.toHaveBeenCalled();
  });

  it('keeps the original block spelling and gaps when reordering', async () => {
    const source = '## 标题 1\r\n\r\n\r\n__粗体__\r\n\r\n正文\r\n';
    const { view } = await open(source);
    const block = view.state.doc.firstChild!;
    const tr = view.state.tr.delete(0, block.nodeSize);
    tr.insert(tr.doc.firstChild!.nodeSize, block);
    view.dispatch(tr.setMeta('uiEvent', 'drop'));
    expect(editor!.getSource()).toBe('__粗体__\r\n\r\n\r\n## 标题 1\r\n\r\n正文\r\n');
    expect(recover).not.toHaveBeenCalled();
  });

  it.each(['\n', '\r\n'])(
    'inserts a paragraph before an adjacent heading with %j line endings',
    async (eol) => {
      const source = ['# 标题', '正文', '## 任务', '内容'].join(eol);
      const { view } = await open(source);
      const pos = textblock(view, '正文', 'end');
      view.dispatch(view.state.tr.split(pos));
      const gap = editor!.getSource();
      expect(gap).toContain('<br />');
      view.dispatch(view.state.tr.insertText('新增', pos + 2));
      expect(editor!.getSource()).toBe(
        ['# 标题', '正文', '', '新增', '', '## 任务', '内容'].join(eol)
      );
      expect(recover).not.toHaveBeenCalled();
    }
  );

  it('appends a paragraph without rewriting a preceding local image or unrelated blocks', async () => {
    const source =
      '## 标题\n\n\n![](asset://localhost/img.png)\n\n\n__加粗__\n\n\n正文\n\n\n## 章节\n\n\n测试\n\n\na\n\nb';
    const { view } = await open(source);
    const pos = textblock(view, 'b', 'end');
    view.dispatch(view.state.tr.split(pos).insertText('文字', pos + 2));
    const result = editor!.getSource();
    expect(recover.mock.calls).toEqual([]);
    expect(result).toBe(source + '\n\n文字');
  });

  it.each(['\n', '\r\n'])(
    'moves a repeated H2 away from a tight list with %j line endings',
    async (eol) => {
      const lines = [
        '## 任务',
        '',
        '- 第一条',
        '- 第二条',
        '前文',
        '## 任务',
        '后文',
        '## 任务',
        '__尾部__',
      ];
      const source = lines.join(eol);
      const { view } = await open(source);
      const doc = view.state.doc;
      const start = doc.child(0).nodeSize + doc.child(1).nodeSize;
      const heading = doc.child(2);
      expect(heading.attrs.level).toBe(2);
      const tr = view.state.tr.delete(start, start + heading.nodeSize);
      tr.insert(0, heading);
      view.dispatch(tr.setMeta('uiEvent', 'drop'));
      const moved = editor!.getSource();
      expect(recover.mock.calls).toEqual([]);
      expect(moved).toContain(['- 第一条', '- 第二条', '前文', '', '后文'].join(eol));
      expect(moved.match(/^## 任务/gm)).toHaveLength(3);
      expect(moved.endsWith('__尾部__')).toBe(true);
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(editor!.getSource()).toBe(source);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(editor!.getSource()).toBe(moved);
      expect(recover).not.toHaveBeenCalled();
    }
  );

  it('keeps metadata intact when moving an H2 within the body and refuses a move above it', async () => {
    const prefix = '---\ntitle: Demo\n---\n\n';
    const source = prefix + '前文\n## 任务\n后文';
    const { view } = await open(source);
    const start = textblock(view, '任务', 'start') - 1;
    const heading = view.state.doc.nodeAt(start)!;
    const move = view.state.tr.delete(start, start + heading.nodeSize);
    view.dispatch(move.insert(move.doc.content.size, heading).setMeta('uiEvent', 'drop'));
    const moved = editor!.getSource();
    expect(moved).toBe(prefix + '前文\n\n后文\n\n## 任务');
    expect(recover).not.toHaveBeenCalled();
    const end = view.state.doc.content.size;
    const invalid = view.state.tr.delete(end - heading.nodeSize, end);
    view.dispatch(invalid.insert(0, heading).setMeta('uiEvent', 'drop'));
    expect(editor!.getSource()).toBe(moved);
    expect(recover).toHaveBeenCalledOnce();
  });

  it.each([
    [
      '8',
      '## 标题\n\n![](asset://localhost/img.png)\n\n- 上文',
      '',
      '## 标题\n\n![](asset://localhost/img.png)\n\n- 上文\n\n* <br />',
    ],
    ['7', '1) 上文\n\n<br />', '', '1) 上文\n\n1. <br />'],
    ['8', '- 上文\n\n__正文__\n\n* 下文', '正文', '- 上文\n\n+ __正文__\n\n* 下文'],
    ['7', '1) 上文\r\n\r\n正文\r\n\r\n1) 下文', '正文', '1) 上文\r\n\r\n1. 正文\r\n\r\n1) 下文'],
    ['0', '__前文__\n## 正文\n下文', '正文', '__前文__\n\n正文\n\n下文'],
    ['0', '- 前文\r\n## 正文\r\n后文', '正文', '- 前文\r\n\r\n正文\r\n\r\n后文'],
  ])(
    'converts a block with Mod-Alt-%s without changing its neighbours: %j',
    async (key, source, label, expected) => {
      const { view } = await open(source);
      view.focus();
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, textblock(view, label, 'start'))
        )
      );
      const mac = /Mac/.test(navigator.platform);
      const event = new KeyboardEvent('keydown', {
        key,
        keyCode: 48 + Number(key),
        code: 'Digit' + key,
        ctrlKey: !mac,
        metaKey: mac,
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      view.dom.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(editor!.getSource()).toBe(expected);
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(editor!.getSource()).toBe(source);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(editor!.getSource()).toBe(expected);
      view.dispatch(view.state.tr.insertText('！', textblock(view, label, 'end')));
      expect(editor!.getSource()).toBe(
        label ? expected.replace('正文', '正文！') : expected.replace('<br />', '！')
      );
      expect(recover).not.toHaveBeenCalled();
    }
  );

  it('changes themes in the existing editor and refreshes diagrams while preserving unsaved source, selection and undo', async () => {
    const source = 'Keep __these__ bytes.\r\n\r\n```mermaid\r\nflowchart LR\r\nA --> B\r\n```\r\n';
    const { root, view } = await open(source);
    await vi.waitFor(() => expect(root.textContent).toContain('Diagram'));
    view.dispatch(view.state.tr.insertText('New ', 1));
    const sourceWithEdit = editor!.getSource();
    const selection = view.state.selection;
    const doc = view.state.doc;
    change.mockClear();
    mermaid.render.mockResolvedValue({ svg: '<svg><text>Forest diagram</text></svg>' });
    editor!.configure({
      ...DEFAULT_PREFERENCES,
      appearance: 'dark',
      editorTheme: 'classic',
      mermaidTheme: 'forest',
    });
    await vi.waitFor(() => expect(root.textContent).toContain('Forest diagram'));
    expect(mermaid.initialize).toHaveBeenLastCalledWith(
      expect.objectContaining({ theme: 'forest' })
    );
    expect(instances).toHaveLength(1);
    expect(view.state.doc).toBe(doc);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(editor!.getSource()).toBe(sourceWithEdit);
    expect(change).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(editor!.getSource()).toBe(source);
  });
  it('repeatedly mounts and destroys real editor controls without retaining rails, bars or per-editor styles', async () => {
    let stylesAfterFirst = 0;
    for (let i = 0; i < 20; i++) {
      const source =
        '# Lifecycle\r\n\r\nKeep __this__ exactly.\r\n\r\n```mermaid\r\nflowchart LR\r\nA --> B\r\n```\r\n';
      const { root } = await open(source);
      await copyButton(root);
      editor!.find();
      expect(editor!.getSource()).toBe(source);
      await editor!.destroy();
      editor = undefined;
      root.remove();
      expect(document.querySelector('.milko-findbar')).toBeNull();
      expect(document.querySelector('.milko-outline')).toBeNull();
      expect(document.querySelector('.milko-outline-toggle')).toBeNull();
      const styles = document.head.querySelectorAll('style').length;
      if (i === 0) stylesAfterFirst = styles;
      else expect(styles).toBe(stylesAfterFirst);
    }
  });
  it('creates both prose and CodeMirror read-only from their first mount', async () => {
    const { root, view } = await open('Read only.\n\n```text\nProtected code\n```\n', true);
    await copyButton(root);
    expect(view.editable).toBe(false);
    expect(root.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('false');
    expect(root.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('false');
    expect(change).not.toHaveBeenCalled();
    editor!.setReadOnly(false);
    expect(view.editable).toBe(true);
    view.dispatch(view.state.tr.insertText('Writable', 1, 5));
    await vi.waitFor(() => expect(change).toHaveBeenCalled());
    editor!.setReadOnly(true);
    expect(view.editable).toBe(false);
    expect(root.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('false');
  });
  it("copies through MilkO first, exactly once, on Crepe's actual code-copy button", async () => {
    const { root } = await open("```typescript\nconst café = '🥛';\n```\n");
    (await copyButton(root)).click();
    await vi.waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith("const café = '🥛';")
    );
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
  });

  it('uses the fallback after an asynchronous permission rejection on the actual button', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('Permission denied'));
    const { root } = await open('```text\nExact source\n```\n');
    (await copyButton(root)).click();
    await vi.waitFor(() => expect(document.execCommand).toHaveBeenCalledWith('copy'));
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(notice).not.toHaveBeenCalled();
    expect(document.querySelector('textarea[aria-hidden]')).toBeNull();
  });

  it('reports a failed fallback from the actual copy button', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('Permission denied'));
    vi.mocked(document.execCommand).mockReturnValue(false);
    const { root } = await open('```text\nSource\n```\n');
    (await copyButton(root)).click();
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith(expect.stringContaining('Clipboard access was refused'))
    );
  });

  it('edits prose around a resolved reference link without changing the original link or definition', async () => {
    const source = 'alpha [text][ref] rest.\n\n[ref]: https://example.test "Title"\n';
    const { view } = await open(source);
    expect(change).not.toHaveBeenCalled();
    view.dispatch(view.state.tr.insertText('beta', 1, 6));
    expect(editor!.getSource()).toBe(source.replace('alpha', 'beta'));
    expect(recover).not.toHaveBeenCalled();
  });

  it('deletes one real table row without padding the rows left behind', async () => {
    const source =
      'Keep __this__.\n\n| A | B |\n| --- | --- |\n| widest | a very long cell which controls the padding of every remaining row |\n| keep one | value 1 |\n| delete me | value 2 |\n| keep two | value 3 |\n';
    const { view } = await open(source);
    let target: { from: number; to: number } | undefined;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'table_row' && node.textContent === 'delete mevalue 2')
        target = { from: pos, to: pos + node.nodeSize };
    });
    expect(target).toBeDefined();
    view.dispatch(view.state.tr.delete(target!.from, target!.to));
    expect(editor!.getSource()).toBe(source.replace('| delete me | value 2 |\n', ''));
    expect(recover).not.toHaveBeenCalled();
  });

  it('does not let a late diagram hide the actual TypeScript code view after a language change', async () => {
    let complete!: (value: { svg: string }) => void;
    mermaid.render.mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      })
    );
    const { root, view } = await open('```mermaid\nflowchart LR\nA --> B\n```\n');
    await vi.waitFor(() => expect(mermaid.render).toHaveBeenCalled());
    view.dispatch(
      view.state.tr.setNodeMarkup(0, undefined, {
        ...view.state.doc.firstChild!.attrs,
        language: 'typescript',
      })
    );
    await vi.waitFor(() =>
      expect(root.querySelector('.codemirror-host')?.classList.contains('hidden')).toBe(false)
    );
    complete({ svg: '<svg><text>STALE DIAGRAM</text></svg>' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(root.textContent).not.toContain('STALE DIAGRAM');
    expect(root.querySelector('.codemirror-host')?.classList.contains('hidden')).toBe(false);
  });
});

describe('merging rich-text edits into the Markdown source', () => {
  it('merges a burst of edits once, after they paint', async () => {
    const { view } = await open('Keep __this__.\n\nType here.\n');
    let end = textblock(view, 'Type here.', 'end');
    for (const letter of 'abc') view.dispatch(view.state.tr.insertText(letter, end++));
    expect(change).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(change).toHaveBeenCalledOnce());
    expect(change).toHaveBeenCalledWith('Keep __this__.\n\nType here.abc\n');
    expect(editor!.getSource()).toBe('Keep __this__.\n\nType here.abc\n');
    expect(change).toHaveBeenCalledOnce();
  });

  it('holds the merge while a key auto-repeats, then merges once on release', async () => {
    const { root, view } = await open('Delete me slowly.\n');
    let end = textblock(view, 'Delete me slowly.', 'end');
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', repeat: true }));
    for (let i = 0; i < 8; i++) {
      view.dispatch(view.state.tr.delete(end - 1, end));
      end--;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(change).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Backspace' }));
    await vi.waitFor(() => expect(change).toHaveBeenCalledOnce());
    expect(change).toHaveBeenCalledWith('Delete me\n');
  });

  it('still merges at least once a second while a key is held', async () => {
    const { root, view } = await open('Held key.\n');
    const end = textblock(view, 'Held key.', 'end');
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', repeat: true }));
    view.dispatch(view.state.tr.delete(end - 1, end));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(change).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(change).toHaveBeenCalledWith('Held key\n'), { timeout: 1500 });
  });

  it('delivers pending edits at once on a shortcut, on leaving the frame and when hidden', async () => {
    const { root, view } = await open('Text.\n');
    view.dispatch(view.state.tr.insertText('A', 1));
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }));
    expect(change).toHaveBeenLastCalledWith('AText.\n');
    view.dispatch(view.state.tr.insertText('B', 1));
    window.dispatchEvent(new Event('blur'));
    expect(change).toHaveBeenLastCalledWith('BAText.\n');
    view.dispatch(view.state.tr.insertText('C', 1));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
    }
    expect(change).toHaveBeenLastCalledWith('CBAText.\n');
    expect(change).toHaveBeenCalledTimes(3);
  });

  it('drops pending edits that an outside replacement supersedes', async () => {
    const { view } = await open('Mine.\n');
    view.dispatch(view.state.tr.insertText('Typing ', 1));
    editor!.replaceMarkdown('Outside.\n');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(change).not.toHaveBeenCalled();
    expect(editor!.getSource()).toBe('Outside.\n');
    expect(view.state.doc.textContent).toBe('Outside.');
  });

  it('keeps the edits before the first failing one in a burst, and every edit in the draft', async () => {
    const source = '---\ntitle: Notes\n---\n\nBody text.\n';
    const { view } = await open(source);
    view.dispatch(view.state.tr.insertText('More ', textblock(view, 'Body text.', 'start')));
    // Crepe shows frontmatter as ordinary content, but MilkO never lets rich text rewrite it.
    view.dispatch(view.state.tr.insertText('!', textblock(view, 'title: Notes', 'end')));
    view.dispatch(view.state.tr.insertText('Even ', textblock(view, 'More Body text.', 'start')));
    expect(editor!.flush()).toBe(true);
    const kept = source.replace('Body text.', 'More Body text.');
    expect(change).toHaveBeenCalledOnce();
    expect(change).toHaveBeenCalledWith(kept);
    expect(recover).toHaveBeenCalledOnce();
    expect(recover).toHaveBeenCalledWith(
      expect.stringMatching(/title: Notes!(.|\n)*Even More Body text\./),
      expect.stringContaining('frontmatter')
    );
    await Promise.resolve();
    expect(editor!.getSource()).toBe(kept);
    expect(view.state.doc.textContent).toContain('title: NotesMore Body text.');
    expect(view.state.doc.textContent).not.toContain('Even');
  });
});

const mac = /Mac/.test(navigator.platform);
function press(target: HTMLElement, spec: string) {
  const parts = spec.split('+');
  const key = parts.pop()!;
  const mod = parts.includes('Mod');
  const shiftKey = parts.includes('Shift');
  const event = new KeyboardEvent('keydown', {
    key: shiftKey && key.length === 1 ? key.toUpperCase() : key,
    keyCode:
      ({ Tab: 9, Enter: 13, Escape: 27, F3: 114, '[': 219, ']': 221 } as Record<string, number>)[
        key
      ] ?? key.toUpperCase().charCodeAt(0),
    altKey: parts.includes('Alt'),
    shiftKey,
    ctrlKey: !mac && mod,
    metaKey: mac && mod,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('MilkO keyboard round trips', () => {
  const samples = [
    '正文',
    '前文\n## 正文\n后文',
    '__前文__\n\n正文\n\n_后文_',
    '- 事项\n\n正文\n\n* 尾部',
    '1) 事项\r\n\r\n正文\r\n\r\n1) 尾部',
    '## 标题\n正文\n## 章节',
    '![](asset://localhost/img.png)\n\n正文\n\n**尾部**',
    '## 标题\n\n正文\n\n正文',
    '> 正文\n\n尾部',
    '- 第一\n- 正文\n- 尾部',
    '1. 第一\n2. 正文\n3. 尾部',
    '上文\n\n正文\n\n下文',
    '前文\n\n## 正文\n\n下文',
  ];
  const keys = [
    'Mod+b',
    'Mod+i',
    'Mod+e',
    'Mod+Alt+x',
    'Mod+Shift+b',
    'Shift+Enter',
    ...Array.from('012345678c', (x) => 'Mod+Alt+' + x),
    'Tab',
    'Shift+Tab',
    'Mod+]',
    'Mod+[',
  ];
  it('covers every shortcut advertised by the dialog', () => {
    const covered = new Set(
      [...keys, 'Mod+z', 'Mod+Shift+z', 'Mod+s', 'Mod+f', 'Mod+Shift+o', 'Enter', 'Mod+Enter'].map(
        (key) => key.toLowerCase()
      )
    );
    for (const [, items] of groups)
      for (const [label, parts] of items) {
        const spec = parts.join('+').toLowerCase();
        for (const key of spec.includes('1–6')
          ? Array.from('123456', (digit) => spec.replace('1–6', digit))
          : [spec]) {
          expect(covered.has(key), label).toBe(true);
        }
      }
  });

  it('keeps read-only content unchanged across all formatting commands', async () => {
    const { view } = await open('正文', true);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 3)));
    for (const key of keys) press(view.dom, key);
    expect(editor!.getSource()).toBe('正文');
    expect(view.state.doc.textContent).toBe('正文');
    expect(change).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();
  });

  it.each(samples)(
    'checks commands, undo and redo in %j',
    async (source) => {
      const changedKeys: string[] = [];
      for (const key of keys) {
        const { view } = await open(source);
        recover.mockClear();
        view.focus();
        const from = textblock(view, '正文', 'start');
        const to = ['Mod+b', 'Mod+i', 'Mod+e', 'Mod+Alt+x'].includes(key) ? from + 2 : from + 1;
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.create(view.state.doc, to === from + 1 ? to : from, to)
          )
        );
        const before = view.state.doc;
        const handled = press(view.dom, key);
        const changed = !before.eq(view.state.doc);
        const out = editor!.getSource();

        if (changed) {
          changedKeys.push(key);
          expect(handled, key).toBe(true);
          expect(out, key).not.toEqual(source);
          expect(press(view.dom, 'Mod+z'), key).toBe(true);
          expect(editor!.getSource(), key).toBe(source);
          expect(press(view.dom, 'Mod+Shift+z'), key).toBe(true);
          expect(editor!.getSource(), key).toBe(out);
        } else expect(out, key).toBe(source);
        expect(recover.mock.calls, key).toEqual([]);
        await editor!.destroy();
        editor = undefined;
        instances.length = 0;
        document.body.replaceChildren();
      }
      const inline = keys.slice(0, 4);
      if (/^(?:- |1\. )第一/.test(source)) {
        expect(changedKeys).toEqual([
          ...inline,
          'Shift+Enter',
          'Tab',
          'Shift+Tab',
          'Mod+]',
          'Mod+[',
        ]);
      } else {
        const skip = source.includes('## 正文') ? ['2', '7', '8'] : ['0'];
        expect(changedKeys).toEqual(
          keys.slice(0, -3).filter((key) => !skip.includes(key.slice(-1)))
        );
      }
    },
    20000
  );
});

it('restores each verified spelling across multiple history groups and a new edit branch', async () => {
  const original = '- 第一\r\n- __正文__\r\n- 尾部';
  const { view } = await open(original);
  view.focus();
  const pos = textblock(view, '正文', 'start');
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos, pos + 2)));
  const run = (key: string) => {
    expect(press(view.dom, key), key).toBe(true);
    return editor!.getSource();
  };
  const flat = run('Shift+Tab');
  expect(flat).toContain('\r\n\r\n__正文__');
  const heading = run('Mod+Alt+2');
  expect(heading).toContain('## ');
  expect(run('Mod+z')).toBe(flat);
  expect(run('Mod+z')).toBe(original);
  expect(run('Mod+y')).toBe(flat);
  expect(run('Mod+Shift+z')).toBe(heading);
  expect(run('Mod+z')).toBe(flat);
  expect(run('Mod+Alt+3')).toContain('### ');
  expect(redo(view.state, view.dispatch)).toBe(false);
  expect(run('Mod+z')).toBe(flat);
  expect(recover.mock.calls).toEqual([]);
});

it('leaves the embedded CodeMirror with Mod+Enter', async () => {
  const { root, view } = await open('```text\nexample\n```\n\nAfter');
  await copyButton(root);
  const content = root.querySelector<HTMLElement>('.cm-content')!;
  CodeMirrorView.findFromDOM(content)!.focus();
  expect(press(content, 'Mod+Enter')).toBe(true);
  expect(view.state.selection.$from.parent.type.name).toBe('paragraph');
  expect(editor!.getSource()).toContain('After');
  expect(recover.mock.calls).toEqual([]);
});

it('routes outline and save through the MilkO frame without saving composition or Modified Save As', async () => {
  const { openMilk } = window as import('./frame').MilkFrame;
  if (!openMilk) await import('./frame');
  document.body.innerHTML =
    '<main id="app"></main><div id="notice"></div><button id="find"></button><button id="options"></button><button id="shortcuts"></button>';
  const save = vi.fn();
  const session = await (window as import('./frame').MilkFrame).openMilk!({
    markdown: '# Head',
    readonly: false,
    dark: false,
    change,
    recover,
    pending: vi.fn(),
    showDialog: vi.fn(),
    save,
  });
  try {
    const target = document.querySelector<HTMLElement>('.ProseMirror')!;
    const toggle = document.querySelector('.milko-outline-toggle')!;
    expect(press(target, 'Mod+Shift+o')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    press(target, 'Mod+Shift+o');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    target.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    press(target, 'Mod+s');
    target.dispatchEvent(new Event('compositionend', { bubbles: true }));
    press(target, 'Mod+Shift+s');
    press(target, 'Mod+Alt+s');
    await Promise.resolve();
    expect(save).not.toHaveBeenCalled();
    expect(press(target, 'Mod+s')).toBe(true);
    await Promise.resolve();
    expect(save).toHaveBeenCalledOnce();
  } finally {
    session.dispose();
  }
});

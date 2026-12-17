// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Editor } from '@tiptap/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { pluginStores } from '@/features/plugins/pluginStore';
import { createMarkdownCodec, createMarkdownExtensions } from './createMarkdownExtensions';
import { EditorToolbar } from './EditorToolbar';
import { KnowledgeMarkdownEditor } from '../../components/KnowledgeMarkdownEditor';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => 'asset://localhost/' + path,
}));
let editor: Editor;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(
      async (cmd) =>
        ({
          drawing_open: 'clipo.canvas',
          drawing_finish: 'updated.png',
          drawing_list: [{ key: 'one', summary: '架构' }],
        })[cmd]
    );
  pluginStores.canvas.setState({ status: 'enabled' });
  const viewport = document.body.appendChild(document.createElement('div'));
  viewport.className = 'knowledge-markdown-scroll';
  editor = new Editor({
    element: viewport,
    extensions: createMarkdownExtensions(),
    content: createMarkdownCodec().parse('').toJSON(),
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  editor.destroy();
  document.body.replaceChildren();
  pluginStores.canvas.setState({ status: null });
  pluginStores.drawio.setState({ status: null });
  vi.unstubAllGlobals();
});
async function button(text: string) {
  const el = [...document.querySelectorAll('button')].find(
    (b) => b.textContent === text || b.getAttribute('aria-label') === text
  );
  expect(el?.disabled).toBe(false);
  await act(async () => el!.click());
}
async function openMore() {
  const more = document.querySelector('button[aria-label="更多操作"]')!;
  await act(async () => {
    more.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );
  });
}
function item(label: string) {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (el) => el.textContent === label
  );
}
async function insert(name: string, action: string) {
  await openMore();
  await act(async () => item(name)!.click());
  await act(async () => item(action)!.click());
}
it('shows only enabled editors in More and opens Draw.io directly', async () => {
  pluginStores.drawio.setState({ status: 'enabled' });
  await act(async () => root.render(<EditorToolbar editor={editor} onCommand={() => false} />));
  expect(document.querySelector('button[aria-label="插入绘图"]')).toBeNull();
  await openMore();
  expect(item('Excalidraw')).toBeDefined();
  expect(item('Draw.io')).toBeDefined();
  await act(async () => {
    pluginStores.canvas.setState({ status: 'disabled' });
  });
  expect(item('Excalidraw')).toBeUndefined();
  await act(async () => item('Draw.io')!.click());
  await act(async () => item('新建')!.click());
  expect(invoke).toHaveBeenCalledWith(
    'drawing_open',
    expect.objectContaining({ source: { kind: 'new', plugin: 'drawio' } })
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it('creates from a private copy, expands without reopening and edits the same node', async () => {
  await act(async () => root.render(<EditorToolbar editor={editor} onCommand={() => false} />));
  await insert('Excalidraw', '插入已有');
  await button('架构');
  expect(editor.getMarkdown()).toBe('');
  expect(invoke).toHaveBeenCalledWith('drawing_open', {
    id: expect.any(String),
    source: { kind: 'copy', plugin: 'canvas', key: 'one' },
  });
  await button('展开');
  await button('返回正文');
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'drawing_open')).toHaveLength(1);
  await button('完成');
  expect(editor.getMarkdown()).toBe('![Excalidraw](asset://localhost/updated.png)');
  const img = editor.view.dom.querySelector('img[src]')!;
  await act(async () => {
    img.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  expect(invoke).toHaveBeenCalledWith('drawing_open', {
    id: expect.any(String),
    source: { kind: 'image', src: 'asset://localhost/updated.png' },
  });
  await button('取消');
  await button('放弃修改');
  expect(editor.getMarkdown()).toBe('![Excalidraw](asset://localhost/updated.png)');
});
it('does not apply a late completion after revocation', async () => {
  await act(async () => root.render(<EditorToolbar editor={editor} onCommand={() => false} />));
  await insert('Excalidraw', '新建');
  let finish: (value: string) => void;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      })
  );
  await button('完成');
  await act(async () => {
    pluginStores.canvas.setState({ status: 'disabled' });
    finish('late.png');
  });
  expect(editor.getMarkdown()).toBe('');
  expect(document.querySelector('dialog')).toBeNull();
});

it('keeps the window and prose interactive while drawing, including an initially empty note', async () => {
  const onActive = vi.fn();
  await act(async () =>
    root.render(<EditorToolbar editor={editor} onCommand={() => false} onDrawingChange={onActive} />)
  );
  await insert('Excalidraw', '新建');
  expect(document.querySelector('dialog,[aria-modal="true"]')).toBeNull();
  expect(document.body.style.pointerEvents).not.toBe('none');
  expect(editor.view.dom.parentElement!.style.overflow).not.toBe('hidden');
  expect(onActive).toHaveBeenLastCalledWith(true);
  await act(async () => {
    editor.commands.insertContent('接着写正文');
  });
  await button('收起');
  expect(invoke).toHaveBeenCalledWith('board_layout', expect.objectContaining({ bounds: null }));
  await button('继续绘图');
  await button('完成');
  expect(onActive).toHaveBeenLastCalledWith(false);
  expect(editor.getMarkdown()).toBe('![Excalidraw](asset://localhost/updated.png)\n\n接着写正文');
  await act(async () => {
    editor.commands.undo();
  });
  expect(editor.getMarkdown()).toBe('接着写正文');
});

it('tracks an existing drawing across edits before it and rejects a deleted target', async () => {
  editor.commands.setContent(
    createMarkdownCodec().parse('段落\n\n![图](asset://localhost/old.png)').toJSON()
  );
  await act(async () => root.render(<EditorToolbar editor={editor} onCommand={() => false} />));
  const edit = async () => {
    await act(async () => {
      editor.view.dom
        .querySelector('img[src]')!
        .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
  };
  await edit();
  await act(async () => {
    editor.commands.insertContentAt(1, '新增');
  });
  await button('完成');
  expect(editor.getMarkdown()).toBe('新增段落\n\n![图](asset://localhost/updated.png)');
  await edit();
  await act(async () => {
    editor.commands.clearContent();
  });
  await button('完成');
  expect(editor.getMarkdown()).toBe('');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('笔记已变化');
});

it('docks below the real scrollport, marks the drawing unsaved and yields to menus', async () => {
  const dirty = vi.fn();
  await act(async () =>
    root.render(
      <KnowledgeMarkdownEditor ref={null} initialMarkdown="" editable onDirtyChange={dirty} />
    )
  );
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(document.querySelector('[aria-label="更多操作"]')).not.toBeNull();
  });
  await insert('Excalidraw', '新建');
  const panel = document.querySelector<HTMLElement>('section[aria-label="编辑绘图"]')!;
  expect(panel.parentElement!.classList.contains('clipo-rich-surface')).toBe(true);
  expect(panel.closest('.knowledge-markdown-scroll')).toBeNull();
  expect(dirty).toHaveBeenLastCalledWith(true);
  const canvas = panel.querySelector<HTMLElement>('div.grid')!;
  canvas.getBoundingClientRect = () => new DOMRect(240, 300, 510, 250);
  window.dispatchEvent(new Event('resize'));
  const visible = { x: 240, y: 300, width: 510, height: 250 };
  const lastLayout = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === 'board_layout')
      .pop()?.[1];
  expect(lastLayout()).toMatchObject({ bounds: visible });
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  await act(async () => {
    document.body.append(menu);
  });
  expect(lastLayout()).toMatchObject({ bounds: null });
  await act(async () => {
    menu.remove();
  });
  expect(lastLayout()).toMatchObject({ bounds: visible });
  await button('收起');
  expect(lastLayout()).toMatchObject({ bounds: null });
  await button('继续绘图');
  expect(lastLayout()).toMatchObject({ bounds: visible });
  await button('取消');
  await button('放弃修改');
  expect(dirty).toHaveBeenLastCalledWith(false);
});

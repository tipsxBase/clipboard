// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Editor } from '@tiptap/core';
import { expect, it, vi } from 'vitest';
import { createMarkdownCodec } from './createMarkdownExtensions';
import { stubMonacoBrowserApis } from './monacoTestSupport';
import { RichDocument } from './RichDocument';
import { slashPlacement } from './SlashMenu';

it('keeps the panel inside the scrollport and flips above a low slash', () => {
  const viewport = { left: 100, width: 500, top: 50, bottom: 650 };
  expect(slashPlacement(viewport, { left: 160, top: 90, bottom: 110 })).toEqual({
    left: 60,
    top: 66,
    width: 296,
    maxHeight: 420,
    transform: 'none',
  });
  expect(slashPlacement(viewport, { left: 580, top: 600, bottom: 620 })).toEqual({
    left: 196,
    top: 544,
    width: 296,
    maxHeight: 420,
    transform: 'translateY(-100%)',
  });
  expect(
    slashPlacement({ ...viewport, width: 210, bottom: 350 }, { left: 190, top: 210, bottom: 230 })
  ).toMatchObject({
    left: 8,
    width: 194,
    maxHeight: 146,
  });
});

it('filters grouped commands without moving off the slash or inserting the search field text', async () => {
  stubMonacoBrowserApis();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollBy', vi.fn());
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    const codec = createMarkdownCodec();
    await act(async () =>
      root.render(
        <RichDocument
          initialDocument={codec.parse('').toJSON()}
          codec={codec}
          registerFlush={() => {}}
          onOpenWikiLink={() => {}}
        />
      )
    );
    const dom = mount.querySelector('.clipo-editor') as HTMLElement & { editor: Editor };
    const editor = dom.editor;
    const coords = vi
      .spyOn(editor.view, 'coordsAtPos')
      .mockReturnValue(new DOMRect(90, 100, 0, 20));
    vi.spyOn(
      mount.querySelector('.knowledge-markdown-scroll')!,
      'getBoundingClientRect'
    ).mockReturnValue(new DOMRect(0, 0, 500, 600));
    await act(async () => {
      editor.view.focus();
      editor.commands.insertContent('/');
    });
    expect(
      Array.from(mount.querySelectorAll('.clipo-slash-group'), (node) => node.textContent)
    ).toEqual(['标题', '可折叠标题', '基本块', '列表', '插入内容', '文字格式']);
    await act(async () => {
      editor.commands.insertContent('h');
    });
    expect(coords).toHaveBeenCalledWith(1);
    const input = mount.querySelector<HTMLInputElement>('input[aria-label="搜索块"]')!;
    expect(input.value).toBe('h');
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        '可折叠标题'
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(mount.querySelectorAll('.clipo-slash-menu button')).toHaveLength(5);
    expect(editor.getMarkdown()).toBe('/h');
    for (const key of ['ArrowDown', 'Enter']) {
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      });
    }
    expect(mount.querySelector('.clipo-slash-menu')).toBeNull();
    expect(editor.state.selection.$from.parent.type.name).toBe('detailsSummary');
    expect(editor.getMarkdown()).toContain('data-clipo-toggle="heading-2"');
    expect(codec.parse(editor.getMarkdown()).toJSON()).toEqual(editor.getJSON());
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});

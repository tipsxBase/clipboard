// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createMarkdownCodec, createMarkdownExtensions } from './createMarkdownExtensions';
import { getRichSnapshot } from './draftSnapshot';
import {
  applyLink,
  insertImage,
  captureMediaTarget,
  drawingTarget,
  applyDrawing,
} from './editorMedia';
import { readSlashQuery, runRichCommand, slashMatches } from './upstream/slashCommands';

let editor: Editor;
function open(markdown: string) {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: createMarkdownExtensions(),
    content: createMarkdownCodec().parse(markdown).toJSON(),
  });
  return editor;
}

afterEach(() => editor?.destroy());

describe('shared editor commands', () => {
  it('converts the current block to a heading and back to a paragraph', () => {
    open('标题内容');
    expect(runRichCommand(editor, 'h3')).toBe(true);
    expect(editor.getMarkdown()).toBe('### 标题内容');
    expect(runRichCommand(editor, 'paragraph')).toBe(true);
    expect(editor.getMarkdown()).toBe('标题内容');
  });

  it('uses the same H4 command from slash, with replacement as a single undo', () => {
    open('');
    for (const char of '/h4') editor.view.dispatch(editor.state.tr.insertText(char));
    const query = readSlashQuery(editor)!;
    expect(slashMatches(query).map((command) => command.id)).toContain('h4');
    expect(runRichCommand(editor, 'h4', query)).toBe(true);
    editor.commands.insertContent('标题');
    expect(editor.getMarkdown()).toBe('#### 标题');
    editor.commands.undo();
    expect(editor.getMarkdown()).toBe('/h4');
  });

  it('recognizes a slash after whitespace but ignores paths and URLs', () => {
    open('');
    const prefix = '正文'.repeat(60) + ' ';
    editor.commands.insertContent(prefix + '/toggle5');
    const query = readSlashQuery(editor)!;
    expect(query.from).toBe(prefix.length + 1);
    expect(slashMatches(query).map(({ id }) => id)).toEqual(['toggle5']);
    expect(runRichCommand(editor, 'toggle5', query)).toBe(true);
    expect(editor.state.doc.firstChild?.textContent).toBe(prefix);
    expect(editor.state.doc.lastChild?.attrs.variant).toBe('heading-5');
    editor.commands.setContent('<p>https://example.com/h1</p>');
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    expect(readSlashQuery(editor)).toBeNull();
  });

  it('places the caret in the task paragraph and saves text typed after insertion', () => {
    open('');
    editor.commands.insertContent('/task');
    expect(runRichCommand(editor, 'task', readSlashQuery(editor)!)).toBe(true);
    const { $from } = editor.state.selection;
    expect($from.parent.type.name).toBe('paragraph');
    expect($from.node(-1).type.name).toBe('taskItem');
    editor.commands.insertContent('整理笔记');
    expect(editor.getMarkdown()).toBe('- [ ] 整理笔记');
    expect(createMarkdownCodec().parse(editor.getMarkdown()).toJSON()).toEqual(editor.getJSON());
  });

  it('applies a serializable strikethrough to selected text', () => {
    open('删掉这段');
    editor.commands.selectAll();
    expect(runRichCommand(editor, 'strike')).toBe(true);
    expect(editor.getMarkdown()).toBe('~~删掉这段~~');
    expect(getRichSnapshot(editor, createMarkdownCodec())?.lossless).toBe(true);
  });

  it('does not replace a table cell with a heading', () => {
    open('| A | B |\n| --- | --- |\n| C | D |');
    editor.commands.setTextSelection(4);
    const original = editor.getMarkdown();
    expect(runRichCommand(editor, 'h1')).toBe(false);
    expect(editor.getMarkdown()).toBe(original);
  });

  it.each(['ordered', 'table', 'divider'])(
    'preserves mixed prose and table selections for %s',
    (id) => {
      open('开始\n\n| A | B |\n| --- | --- |\n| C | D |\n\n结束');
      editor.commands.selectAll();
      const original = editor.getMarkdown();
      expect(runRichCommand(editor, id)).toBe(false);
      expect(editor.getMarkdown()).toBe(original);
    }
  );
});

describe('toolbar link and image targets', () => {
  it('links selected text without changing its label or existing emphasis', () => {
    open('看 **粗体** 内容');
    editor.commands.setTextSelection({ from: 3, to: 5 });
    const target = captureMediaTarget(editor, 'link')!;
    expect(applyLink(editor, target, 'https://example.com')).toBe(true);
    expect(editor.state.doc.textContent).toBe('看 粗体 内容');
    expect(editor.getMarkdown()).toContain('https://example.com');
    expect(editor.getMarkdown()).toContain('**');
    expect(getRichSnapshot(editor, createMarkdownCodec())?.lossless).toBe(true);
  });

  it('updates a whole link at a caret and can remove it without deleting its text', () => {
    open('[网站](https://old.example)');
    editor.commands.setTextSelection(2);
    expect(applyLink(editor, captureMediaTarget(editor, 'link')!, 'https://new.example')).toBe(
      true
    );
    expect(editor.getMarkdown()).toBe('[网站](https://new.example)');
    expect(applyLink(editor, captureMediaTarget(editor, 'link')!, null)).toBe(true);
    expect(editor.getMarkdown()).toBe('网站');
  });

  it('keeps the title when editing a titled link destination', () => {
    open('[链接](https://old.example "我的标题")');
    editor.commands.setTextSelection(2);
    expect(applyLink(editor, captureMediaTarget(editor, 'link')!, 'https://new.example')).toBe(
      true
    );
    expect(editor.getMarkdown()).toBe('[链接](https://new.example "我的标题")');
  });

  it('keeps inline code untouched instead of reporting a link that was not applied', () => {
    open('`inline`');
    editor.commands.setTextSelection({ from: 1, to: 7 });
    expect(!!captureMediaTarget(editor, 'link')).toBe(false);
    expect(editor.getMarkdown()).toBe('`inline`');
  });

  it('round-trips a closing bracket inside a newly inserted link label', () => {
    open('文字');
    expect(
      applyLink(editor, captureMediaTarget(editor, 'link')!, 'https://example.com', '数据 ] 列表')
    ).toBe(true);
    expect(editor.state.doc.textContent).toContain('数据 ] 列表');
    expect(getRichSnapshot(editor, createMarkdownCodec())?.lossless).toBe(true);
  });

  it('round-trips a closing bracket inside the image description', () => {
    open('');
    expect(
      insertImage(editor, captureMediaTarget(editor, 'image')!, '/tauri.svg', '截图 ] 示例')
    ).toBe(true);
    expect(editor.state.doc.firstChild?.firstChild?.attrs.alt).toBe('截图 ] 示例');
    expect(getRichSnapshot(editor, createMarkdownCodec())?.lossless).toBe(true);
  });

  it('inserts a saveable image after a bold selection without deleting it', () => {
    open('**保留内容**');
    editor.commands.setTextSelection({ from: 1, to: 5 });
    expect(insertImage(editor, captureMediaTarget(editor, 'image')!, '/tauri.svg', '示例')).toBe(
      true
    );
    expect(editor.getMarkdown()).toContain('**保留内容**');
    expect(getRichSnapshot(editor, createMarkdownCodec())?.lossless).toBe(true);
  });

  it('does not modify a document after the captured dialog target becomes stale', () => {
    open('保留原文');
    const target = captureMediaTarget(editor, 'image')!;
    editor.commands.insertContent('改动');
    expect(insertImage(editor, target, '/tauri.svg', '示例')).toBe(false);
    expect(editor.getMarkdown()).not.toContain('![');
  });

  it.each(['javascript:alert(0)', 'data:text/html,example'])(
    'rejects unsupported link %s',
    (url) => {
      open('文字');
      expect(applyLink(editor, captureMediaTarget(editor, 'link')!, url, '链接')).toBe(false);
      expect(editor.getMarkdown()).toBe('文字');
    }
  );

  it('replaces a slash trigger with a reopenable image only on insertion', () => {
    open('/image');
    editor.commands.setTextSelection(7);
    const target = captureMediaTarget(editor, 'image', readSlashQuery(editor)!)!;
    expect(editor.getMarkdown()).toBe('/image');
    expect(insertImage(editor, target, '/tauri.svg', '示例')).toBe(true);
    expect(editor.getMarkdown()).toBe('![示例](/tauri.svg)');
    expect(getRichSnapshot(editor, createMarkdownCodec())?.lossless).toBe(true);
  });
});

it('updates just one editable drawing and preserves its label, title and undo history', () => {
  const old = '![架构](asset://localhost/old.png "标题")';
  open(old + '\n\n' + old);
  const target = drawingTarget(editor, 4)!;
  expect(applyDrawing(editor, target, 'asset://localhost/new.png', 'Draw.io')).toBe(true);
  expect(editor.getMarkdown()).toBe(old + '\n\n' + old.replace('old.png', 'new.png'));
  expect(applyDrawing(editor, target, 'asset://localhost/stale.png', 'Draw.io')).toBe(false);
  editor.commands.undo();
  expect(editor.getMarkdown()).toBe(old + '\n\n' + old);
});
it('inserts a drawing in an empty paragraph and leaves mixed or remote content untouched', () => {
  open('');
  expect(
    applyDrawing(editor, drawingTarget(editor)!, 'asset://localhost/new.png', 'Excalidraw')
  ).toBe(true);
  expect(editor.getMarkdown()).toBe('![Excalidraw](asset://localhost/new.png)');
  editor.commands.setContent('mixed ![图](asset://localhost/img.png)', { contentType: 'markdown' });
  expect(drawingTarget(editor, 1)).toBeNull();
  editor.commands.setContent('![图](https://example.org/x.png)', { contentType: 'markdown' });
  expect(drawingTarget(editor, 1)).toBeNull();
});

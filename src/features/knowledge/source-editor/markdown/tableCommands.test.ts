// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { selectionCell, TableMap } from '@tiptap/pm/tables';
import { afterEach, describe, expect, it } from 'vitest';
import { createMarkdownCodec, createMarkdownExtensions } from './createMarkdownExtensions';
import { getRichSnapshot } from './draftSnapshot';
import { handleTableKey, isImeOwnedKey } from './upstream/tableKeyboard';

let editor: Editor;

function tableEditor(alignments = '--- | ---') {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: createMarkdownExtensions(),
    content: `| 一 | 二 |\n| ${alignments} |\n| 甲 | 乙 |`,
    contentType: 'markdown',
  });
  return editor;
}

function selectCell(index: number) {
  const table = editor.state.doc.firstChild!;
  const pos = TableMap.get(table).map[index] + 2;
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(pos)))
  );
}

function location() {
  return TableMap.get(editor.state.doc.firstChild!).map.indexOf(
    selectionCell(editor.state).pos - 1
  );
}

afterEach(() => editor?.destroy());

describe('Table keyboard in a Tiptap document', () => {
  it('types directly in a table cell and serializes the text', () => {
    const view = tableEditor();
    selectCell(3);
    view.commands.insertContent('猫');
    expect(view.getMarkdown()).toContain('猫乙');
  });

  it('proves the live editor snapshot against the independent Markdown schema', () => {
    const view = tableEditor();
    selectCell(3);
    view.commands.insertContent('鲸😀');
    expect(getRichSnapshot(view, createMarkdownCodec())).toMatchObject({
      canonical: expect.stringContaining('鲸😀乙'),
      lossless: true,
    });
  });

  it('moves with Tab and Shift+Tab', () => {
    const view = tableEditor();
    selectCell(0);
    expect(handleTableKey(view, new KeyboardEvent('keydown', { key: 'Tab' }))).toBe(true);
    expect(location()).toBe(1);
    handleTableKey(view, new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }));
    expect(location()).toBe(0);
  });

  it('appends a row and enters its first cell at the final Tab', () => {
    const view = tableEditor();
    selectCell(3);
    handleTableKey(view, new KeyboardEvent('keydown', { key: 'Tab' }));
    expect(view.state.doc.firstChild?.childCount).toBe(3);
    expect(location()).toBe(4);
  });

  it('keeps an added row saveable in a table with column alignment', () => {
    const view = tableEditor(':--- | ---:');
    selectCell(3);
    handleTableKey(view, new KeyboardEvent('keydown', { key: 'Tab' }));
    expect(getRichSnapshot(view, createMarkdownCodec())?.lossless).toBe(true);
  });

  it('moves vertically with Enter', () => {
    const view = tableEditor();
    selectCell(1);
    handleTableKey(view, new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(location()).toBe(3);
  });

  it('does not handle composition confirmation as table navigation', () => {
    const view = tableEditor();
    selectCell(3);
    const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true });
    expect(isImeOwnedKey(composing, view.view)).toBe(true);
    expect(handleTableKey(view, composing)).toBe(false);
    expect(location()).toBe(3);
    expect(view.state.doc.firstChild?.childCount).toBe(2);
  });
});

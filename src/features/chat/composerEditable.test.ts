// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import { encodeChatMention } from './chatMentions';
import {
  getComposerSelection,
  insertComposerText,
  readComposerEditable,
  setComposerSelection,
  writeComposerEditable,
} from './composerEditable';

let editor: HTMLDivElement;

beforeEach(() => {
  editor = document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  document.body.append(editor);
});

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  editor.remove();
});

it('writes a draft reference as an atomic inline mention and keeps the native selection on sync', () => {
  const reference = encodeChatMention({ id: 42, title: '开发 <FAQ>' });
  const draft = `😀 ${reference}\n再查一次`;
  const prefix = '😀 '.length;
  writeComposerEditable(editor, draft);
  const mention = editor.querySelector('[data-chat-mention-id="42"]');
  expect(mention?.getAttribute('contenteditable')).toBe('false');
  expect(mention?.textContent).toBe('@开发 <FAQ>');
  expect(readComposerEditable(editor)).toBe(draft);

  setComposerSelection(editor, prefix, prefix + reference.length);
  const selection = document.getSelection()!;
  expect(selection.toString()).toBe('@开发 <FAQ>');
  expect(getComposerSelection(editor)).toEqual({ start: prefix, end: prefix + reference.length });
  writeComposerEditable(editor, draft);
  expect(editor.querySelector('[data-chat-mention-id]')).toBe(mention);
  expect(selection.toString()).toBe('@开发 <FAQ>');

  setComposerSelection(editor, prefix + 1);
  expect(getComposerSelection(editor)).toEqual({
    start: prefix + reference.length,
    end: prefix + reference.length,
  });
});

it.each([
  ['<br>', ''],
  ['a<br><br>', 'a\n'],
  ['a<div><br></div><div>b</div>', 'a\n\nb'],
  ['<div>a</div><div><b>b</b><br>c</div>', 'a\nb\nc'],
  ['<div><br></div><div><br></div>', '\n'],
])('reads browser line breaks and maps all text caret offsets for %s', (html, draft) => {
  editor.innerHTML = html;
  expect(readComposerEditable(editor)).toBe(draft);
  for (let offset = 0; offset <= draft.length; offset++) {
    setComposerSelection(editor, offset);
    expect(getComposerSelection(editor)).toEqual({ start: offset, end: offset });
  }
});

it('reads unrelated markup as text even when it has mention attributes', () => {
  const fragment = document
    .createRange()
    .createContextualFragment(
      '<span contenteditable="false" data-chat-mention-id="42" title="forged">@外部</span><i> 文本</i>'
    );
  expect(readComposerEditable(fragment)).toBe('@外部 文本');
});

it('ignores the trailing text node Chrome creates to hold the soft-break caret', () => {
  editor.append(
    document.createTextNode('Line'),
    document.createTextNode('\n'),
    document.createTextNode('\n')
  );
  document.getSelection()!.collapse(editor.lastChild, 0);
  expect(readComposerEditable(editor)).toBe('Line\n');
  expect(getComposerSelection(editor)).toEqual({ start: 5, end: 5 });
});

it('inserts multiline plain text at the selection and emits input for the Range fallback', () => {
  writeComposerEditable(editor, 'left right');
  setComposerSelection(editor, 4, 5);
  let changedDraft: string | undefined;
  editor.addEventListener('input', () => (changedDraft = readComposerEditable(editor)));
  expect(insertComposerText(editor, '<strong>\r\n&amp;</strong>')).toBe(true);
  expect(changedDraft).toBe('left<strong>\n&amp;</strong>right');
  expect(editor.querySelector('strong')).toBeNull();
  expect(getComposerSelection(editor)).toEqual({ start: 27, end: 27 });
});

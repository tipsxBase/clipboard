// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createMarkdownCodec, createMarkdownExtensions } from './createMarkdownExtensions';
import { enterRichMode } from './draftMode';
import { readKnowledgeMarkdown } from './knowledgeSave';
import { getRichSnapshot } from './draftSnapshot';
import { commitRichDraft } from './markdownCommit';
import { runRichCommand, readSlashQuery, slashMatches } from './upstream/slashCommands';

const fold = (title: string, body: string, attrs = ' class="clipo-details"') =>
  `<details${attrs}>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;

const editors: Editor[] = [];
function mount(markdown: string) {
  const element = document.createElement('div');
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: createMarkdownExtensions(),
    content: createMarkdownCodec().parse(markdown).toJSON(),
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) {
    const parent = editor.view.dom.parentElement;
    editor.destroy();
    parent?.remove();
  }
});

describe('fold Markdown', () => {
  it('opens fold markup with nested formatted Markdown, a list, a table and a closed child', () => {
    const codec = createMarkdownCodec();
    const inner = fold('内层', '| A | B |\n| --- | --- |\n| 甲 | 乙 |');
    const original = fold(
      '标题 **粗体** &amp; &lt;tag&gt;',
      '- 清单\n\n' + inner,
      ' class="clipo-details" data-clipo-toggle="heading-3" open'
    );
    expect(codec.admit(original).status).toBe('rich');
    const section = codec.parse(original).firstChild!;
    expect(section.attrs).toMatchObject({ open: true, variant: 'heading-3' });
    expect(section.child(0).textContent).toBe('标题 粗体 & <tag>');
    expect(section.child(1).firstChild?.type.name).toBe('bulletList');
    const nested = section.child(1).lastChild!;
    expect(nested.attrs.open).toBe(false);
    expect(nested.child(1).firstChild?.type.name).toBe('table');
    expect(codec.parse(codec.roundTrip(original)!).eq(codec.parse(original))).toBe(true);
  });

  it('does not let a closing tag in a fence close the actual fold', () => {
    const codec = createMarkdownCodec();
    const original = fold('代码', '```html\n</details>\n<details>\n```\n\n仍在小节内');
    const section = codec.parse(original).firstChild!;
    expect(section.child(1).firstChild?.textContent).toBe('</details>\n<details>');
    expect(section.child(1).lastChild?.textContent).toBe('仍在小节内');
    expect(codec.admit(original).status).toBe('rich');
  });

  it('restores escaped HTML punctuation as literal inline code in a fold title', () => {
    const codec = createMarkdownCodec();
    const source = fold('示例 `&lt;div&gt; &amp;lt;`', '正文');
    const title = codec.parse(source).firstChild!.firstChild!;
    expect(title.textContent).toBe('示例 <div> &lt;');
    expect(title.lastChild?.marks[0]?.type.name).toBe('code');
    expect(codec.roundTrip(source)).toBe(source);
  });

  it('keeps a real empty paragraph between body paragraphs on reopen', () => {
    const codec = createMarkdownCodec();
    const original = fold('标题', '第一段\n\n\n\n第二段');
    const body = codec.parse(original).firstChild!.child(1);
    expect(Array.from({ length: body.childCount }, (_, i) => body.child(i).textContent)).toEqual([
      '第一段',
      '',
      '第二段',
    ]);
    expect(codec.admit(original).status).toBe('rich');
    expect(codec.parse(codec.roundTrip(original)!).eq(codec.parse(original))).toBe(true);
  });

  it.each([
    fold('标题', '普通正文', ' style="color:red"'),
    fold('<strong>不开放 HTML</strong>', '普通正文'),
    fold('外层', fold('内层', '<section>不受支持</section>')),
    fold('标题', '普通正文').replace('</details>', ''),
    fold('标题', '见 [引用][link]\n\n[link]: https://example.com'),
  ])('retains unsupported or unclosed markup in source mode', (original) => {
    expect(createMarkdownCodec().admit(original).status).toBe('source');
  });

  it('keeps untouched inner blocks and their spacing on a local CRLF edit', () => {
    const codec = createMarkdownCodec();
    const line = '##  标题  ';
    const foldMarkdown = fold('外层', '_保留原样_  \n\n\n  修改这句\n\n*另一个段落*', ' open');
    const original = ([line, foldMarkdown, '尾部  '].join('\n\n') + '\n').replace(/\n/g, '\r\n');
    const session = enterRichMode(original, codec);
    expect(session.mode, JSON.stringify(session)).toBe('rich');
    if (session.mode !== 'rich') return;
    const next = session.canonical.replace('修改这句', '更换这句');
    expect(commitRichDraft(original, session.canonical, next, codec)).toEqual({
      status: 'committable',
      markdown: original.replace('修改这句', '更换这句'),
    });
  });

  it('rejects reformatting of an untouched paragraph or nested fold inside an edited section', () => {
    const codec = createMarkdownCodec();
    const original = fold('外层', '_原排版_  \n\n段落旧值\n\n' + fold('内层', '*原句*', ' open'));
    const safe = original.replace('段落旧值', '段落新值');
    const lossy = safe
      .replace('_原排版_', '*原排版*')
      .replace('<details open>', '<details class="clipo-details" open>');
    expect(codec.parse(safe).eq(codec.parse(lossy))).toBe(true);
    expect(codec.untouchedBlocksPreserved(original, safe)).toBe(true);
    expect(codec.untouchedBlocksPreserved(original, lossy)).toBe(false);
  });

  it('changes only the open attribute in an imported tag with noncanonical whitespace and quotes', () => {
    const codec = createMarkdownCodec();
    const original =
      "<details CLASS='clipo-details' OPEN='OPEN' >\n<summary>标题</summary>\n\n正文\n\n</details>";
    const canonical = codec.roundTrip(original)!;
    expect(commitRichDraft(original, canonical, canonical.replace(' open>', '>'), codec)).toEqual({
      status: 'committable',
      markdown: original.replace(" OPEN='OPEN'", ''),
    });
  });

  it('saves the first paragraph inside a compact imported empty section', () => {
    const codec = createMarkdownCodec();
    const original = '<details>\n<summary>标题</summary>\n</details>';
    const canonical = codec.roundTrip(original)!;
    const edited = codec.roundTrip('<details>\n<summary>标题</summary>\n第一段\n</details>')!;
    expect(commitRichDraft(original, canonical, edited, codec)).toEqual({
      status: 'committable',
      markdown: '<details>\n<summary>标题</summary>\n第一段\n</details>',
    });
  });

  it('keeps quoted folds in Source when exact nested block bytes cannot be certified', () => {
    const original = fold(
      '外层',
      fold('内层', '_必须保留_')
        .split('\n')
        .map((line) => '> ' + line)
        .join('\n')
    );
    expect(createMarkdownCodec().admit(original).status).toBe('source');
  });
});

describe('fold editor save and reopen', () => {
  function press(editor: Editor, key: string) {
    editor.view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    );
  }

  it.each(['Backspace', 'Delete'])('removes a new empty section with %s', (key) => {
    const editor = mount('');
    expect(runRichCommand(editor, 'details')).toBe(true);
    press(editor, key);
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    expect(editor.getMarkdown()).toBe('');
    editor.commands.insertContent('继续输入');
    expect(editor.getMarkdown()).toBe('继续输入');
  });

  it('unwraps an empty title without losing collapsed body blocks or adjacent text', () => {
    const original = '前文\n\n' + fold('', '**保留**\n\n第二段') + '\n\n后文';
    const editor = mount(original);
    editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize + 2);
    press(editor, 'Backspace');
    const codec = createMarkdownCodec();
    const session = enterRichMode(original, codec);
    if (session.mode !== 'rich') throw new Error('Expected a rich-mode baseline');
    expect(readKnowledgeMarkdown(codec, session, getRichSnapshot(editor, codec))).toEqual({
      markdown: '前文\n\n**保留**\n\n第二段\n\n后文',
    });
    expect(editor.state.selection.$from.parent.textContent).toBe('保留');
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getMarkdown()).toBe(original);
  });

  it('does not insert a fold inside a list item that the rich codec cannot verify', () => {
    const editor = mount('- item');
    editor.commands.setTextSelection(7);
    expect(runRichCommand(editor, 'details')).toBe(false);
    expect(editor.getMarkdown()).toBe('- item');
  });

  it('inserts a fold via the slash registry, saves it and reopens the title and body', () => {
    const codec = createMarkdownCodec();
    const editor = mount('/details');
    editor.commands.setTextSelection(9);
    const query = readSlashQuery(editor)!;
    expect(slashMatches(query).some(({ id }) => id === 'details')).toBe(true);
    expect(runRichCommand(editor, 'details', query)).toBe(true);
    expect(editor.state.selection.$from.parent.type.name).toBe('detailsSummary');
    editor.commands.insertContent('新标题');
    editor.view.dom.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      })
    );
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    editor.commands.insertContent('折叠后的正文');

    const session = enterRichMode('/details', codec);
    if (session.mode !== 'rich') throw new Error('Expected a rich-mode baseline');
    const output = readKnowledgeMarkdown(codec, session, getRichSnapshot(editor, codec));
    if (!('markdown' in output)) throw new Error('Expected saveable Markdown');
    expect(output.markdown).toBe(fold('新标题', '折叠后的正文', ' class="clipo-details" open'));
    const reopened = mount(output.markdown);
    expect(reopened.getJSON()).toEqual(editor.getJSON());
  });

  it('persists changing only the disclosure state, without touching the title, body or neighboring source', () => {
    const codec = createMarkdownCodec();
    const original =
      '#  原标题\r\n\r\n' +
      fold('测试小节', '_原正文_  ', ' class="clipo-details" open').replace(/\n/g, '\r\n') +
      '\r\n\r\n外部  \r\n';
    const editor = mount(original);
    const control = editor.view.dom.querySelector<HTMLButtonElement>(
      'button[aria-expanded="true"]'
    )!;
    expect(control).not.toBeNull();
    control.click();
    expect(control.getAttribute('aria-expanded')).toBe('false');
    const session = enterRichMode(original, codec);
    if (session.mode !== 'rich') throw new Error('Expected a rich-mode baseline');
    const output = readKnowledgeMarkdown(codec, session, getRichSnapshot(editor, codec));
    if (!('markdown' in output)) throw new Error('Expected saveable Markdown');
    expect(output.markdown).toBe(original.replace(' open>', '>'));

    const reopened = mount(output.markdown);
    expect(reopened.getJSON()).toEqual(editor.getJSON());
    const next = reopened.view.dom.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]'
    )!;
    expect(next).not.toBeNull();
    next.click();
    expect(next.getAttribute('aria-expanded')).toBe('true');
    expect(reopened.state.doc.textContent).toContain('原正文');
  });
});

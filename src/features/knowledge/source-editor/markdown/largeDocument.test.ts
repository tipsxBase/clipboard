import { OrderedList, TaskList } from '@tiptap/extension-list';
import { Lexer, Tokenizer } from 'marked';
import { afterEach, expect, it, vi } from 'vitest';
import { createMarkdownCodec } from './createMarkdownExtensions';
import { enterRichMode, openMarkdownDraft } from './draftMode';
import { commitRichDraft } from './markdownCommit';
import * as blockSource from './upstream/blockSource';

afterEach(() => vi.restoreAllMocks());

it('opens, edits and reopens long notes without normalizing untouched Markdown', () => {
  const codec = createMarkdownCodec();
  const body = Array.from({ length: 240 }, (_, i) => i + '正文内容。'.repeat(90)).join('\r\n\r\n');
  const source = '#  长文\r\n\r\n_原样保留_\r\n\r\n' + body + '\r\n\r\n末段\r\n';
  const session = openMarkdownDraft(source, codec);
  if (session.mode !== 'rich') throw new Error(session.reason);
  const edited = session.canonical.replace('末段', '新末段');
  const saved = commitRichDraft(source, session.canonical, edited, codec);
  if (saved.status !== 'committable') throw new Error(saved.status);
  expect(saved.markdown).toBe(source.replace('末段', '新末段'));
  expect(codec.roundTrip(saved.markdown)).toBe(edited);
});

it('defers very large notes until an explicit switch without blocking save validation', () => {
  const codec = createMarkdownCodec();
  const admit = vi.spyOn(codec, 'admit');
  const markdown = '正文。'.repeat(170_000);
  expect(openMarkdownDraft(markdown, codec)).toMatchObject({ mode: 'source', markdown });
  expect(admit).not.toHaveBeenCalled();
  expect(enterRichMode(markdown, codec).mode).toBe('rich');
  expect(codec.roundTrip(markdown)).toBe(markdown);
});

it('identifies NUL in the source fallback and keeps the complete draft', () => {
  const markdown = '前文\0后文';
  expect(enterRichMode(markdown, createMarkdownCodec())).toMatchObject({
    mode: 'source',
    markdown,
    reason: expect.stringContaining('NUL'),
  });
});

it('uses one lexer pass for a noncanonical note, even when React repeats admission', () => {
  const lex = vi.spyOn(Lexer.prototype, 'lex');
  const codec = createMarkdownCodec();
  const source = '#  标题\r\n\r\n原内容和 _格式_  \r\n';
  const result = codec.admit(source);

  expect(result.status).toBe('rich');
  expect(codec.admit(source)).toEqual(result);
  expect(lex.mock.calls.length).toBe(1);
});

it('does not invoke the full list parsers for ordinary blocks in a long document', () => {
  const ordered = vi.spyOn(OrderedList.config.markdownTokenizer!, 'tokenize');
  const task = vi.spyOn(TaskList.config.markdownTokenizer!, 'tokenize');
  const source = Array.from(
    { length: 500 },
    (_, index) => `## 项目 ${index}\n\n详细说明 **范围**、进度和质量。`
  ).join('\n\n');
  const codec = createMarkdownCodec();

  expect(codec.admit(source).status).toBe('rich');
  expect([ordered.mock.calls.length, task.mock.calls.length]).toEqual([0, 0]);
});

it('does not run block regexes that cannot match plain prose', () => {
  const gates = (['html', 'blockquote', 'hr', 'table', 'lheading'] as const).map((rule) =>
    vi.spyOn(Tokenizer.prototype, rule)
  );
  const source = '这里有 --- 和 |，但它们只是一段正文。\n\n没有任何块标记。';
  const doc = createMarkdownCodec().parse(source);

  expect(doc.childCount).toBe(2);
  expect(gates.map((rule) => rule.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
});

it('still renders a nested Setext heading and saves edits without rewriting nearby syntax', () => {
  const codec = createMarkdownCodec();
  const source =
    '> 引用标题\r\n> ====\r\n>\r\n> 保留引用\r\n\r\n* * *\r\n\r\n' +
    '名称 | 状态\r\n--- | :---:\r\n任务 | 待办\r\n\r\n_不改格式_  \r\n\r\n原正文\r\n';
  const opened = codec.admit(source);
  if (opened.status !== 'rich') throw new Error(opened.reason);
  const doc = codec.parse(source);
  expect(doc.child(0).firstChild?.type.name).toBe('heading');
  expect(doc.child(1).type.name).toBe('horizontalRule');
  expect(doc.child(2).type.name).toBe('table');
  expect(
    commitRichDraft(source, opened.canonical, opened.canonical.replace('原正文', '新正文'), codec)
  ).toEqual({
    status: 'committable',
    markdown: source.replace('原正文', '新正文'),
  });
});

it('keeps numbered lists and nested task lists intact', () => {
  const source = '## 第 6 章\n\n3. 范围\n4. 进度\n\n检查清单\n\n- [x] 验收\n  - [ ] 复核';
  const codec = createMarkdownCodec();
  const doc = codec.parse(source);
  expect(doc.child(1).attrs.start).toBe(3);
  const task = doc.child(3).firstChild!;
  expect(task.attrs.checked).toBe(true);
  expect(task.lastChild?.firstChild?.attrs.checked).toBe(false);
});

it('does not send the unrelated suffix after a numbered list to the list parser', () => {
  const ordered = vi.spyOn(OrderedList.config.markdownTokenizer!, 'tokenize');
  const source = '3. 范围\n4. 进度\n\n## 独立章节\n\n章节正文';
  const doc = createMarkdownCodec().parse(source);

  expect(doc.firstChild?.type.name).toBe('orderedList');
  expect(doc.lastChild?.textContent).toBe('章节正文');
  expect(ordered.mock.calls.map(([input]) => input)).toEqual(['3. 范围\n4. 进度\n']);
});

it('opens formatted Markdown without proving every source block, but proves the bytes on save', () => {
  const proof = vi.spyOn(blockSource, 'readBlockSource');
  const codec = createMarkdownCodec();
  const source = '#  标题\r\n\r\n原内容\r\n\r\n_末段_  \r\n';
  const admission = codec.admit(source);
  if (admission.status !== 'rich') throw new Error(admission.reason);
  expect(proof.mock.calls.length).toBe(0);
  expect(admission).toMatchObject({ document: { type: 'doc' } });

  const edited = admission.canonical.replace('原内容', '新内容');
  expect(commitRichDraft(source, admission.canonical, edited, codec)).toEqual({
    status: 'committable',
    markdown: '#  标题\r\n\r\n新内容\r\n\r\n_末段_  \r\n',
  });
  expect(proof.mock.calls.length).toBeGreaterThan(0);
});

it('opens MilkO empty paragraphs, keeps their source on nearby edits and rejects arbitrary HTML', () => {
  const codec = createMarkdownCodec();
  const source = '前文\n\n<br />\n\n后文';
  const opened = codec.admit(source);
  expect(opened.status).toBe('rich');
  if (opened.status !== 'rich') return;
  expect(opened.document.content?.map((n) => n.type)).toEqual([
    'paragraph',
    'paragraph',
    'paragraph',
  ]);
  expect(opened.document.content?.[1].content ?? []).toEqual([]);
  const edited = opened.canonical.replace('后文', '修改');
  expect(commitRichDraft(source, opened.canonical, edited, codec)).toEqual({
    status: 'committable',
    markdown: source.replace('后文', '修改'),
  });
  expect(codec.admit('前文\n\n<br class="custom" />\n\n后文').status).toBe('source');
});

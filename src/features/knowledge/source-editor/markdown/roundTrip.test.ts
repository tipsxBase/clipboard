import { describe, expect, it } from 'vitest';
import { createMarkdownCodec } from './createMarkdownExtensions';
import { commitRichDraft } from './markdownCommit';

const table = '| 名称 | 内容 |\n| --- | --- |\n| A | a\\|b |';

describe('Clipo Markdown through the editing schema', () => {
  it('keeps named anchors and bold inline code intact across an unrelated edit', () => {
    const codec = createMarkdownCodec();
    const source = [
      '[阅读路线](#mini)',
      '<a id="mini"></a>',
      '## 上篇',
      '**在 `Effect.map` 中使用 `Effect<A>`。**',
      '末段',
    ].join('\r\n\r\n');
    const result = codec.admit(source);
    if (result.status !== 'rich') throw new Error(result.reason);
    expect(codec.parse(result.canonical).eq(codec.parse(source))).toBe(true);
    expect(
      commitRichDraft(source, result.canonical, result.canonical.replace('末段', '修改'), codec)
    ).toEqual({ status: 'committable', markdown: source.replace('末段', '修改') });
  });

  it('keeps both marks on a codespan within strong text', () => {
    const codec = createMarkdownCodec();
    const source = '**前 `Effect.Effect<void, never, Scope.Scope>` 后**';
    const marks = codec.parse(source).firstChild!.child(1).marks;
    expect(marks.map((mark) => mark.type.name)).toEqual(['bold', 'code']);
    expect(codec.roundTrip(source)).toBe(source);
  });

  it.each(['<a id="x" onclick="alert(1)"></a>', '<a id="x">正文</a>', '<a href="x"></a>'])(
    'rejects HTML beyond an empty named anchor: %s',
    (source) => expect(createMarkdownCodec().admit(source).status).toBe('source')
  );

  it.each([0, 1, 2])('retains final separators when editing identical paragraph %s', (index) => {
    const codec = createMarkdownCodec();
    const original = '鲸😀\n\n鲸😀\n\n鲸😀\n';
    const parts = ['鲸😀', '鲸😀', '鲸😀'];
    parts[index] = '猫😀';
    const edited = parts.join('\n\n');
    expect(commitRichDraft(original, codec.roundTrip(original)!, edited, codec)).toEqual({
      status: 'committable',
      markdown: edited + '\n',
    });
  });

  it('keeps the untouched blank line after a repeated paragraph', () => {
    const codec = createMarkdownCodec();
    const original = '鲸😀\n\n鲸😀\n\n鲸😀\n\n\nend';
    const canonical = codec.roundTrip(original)!;
    const edited = canonical.replace('鲸😀\n\n鲸😀', '鲸😀\n\n鲸😀x');
    expect(commitRichDraft(original, canonical, edited, codec)).toEqual({
      status: 'committable',
      markdown: '鲸😀\n\n鲸😀x\n\n鲸😀\n\n\nend',
    });
  });
  it.each([
    ['WikiLink', '这篇见 [[项目规划]]，而 `[[普通代码]]` 不解析。', '[[项目规划]]'],
    ['Mermaid', '```mermaid\nflowchart LR\n  A --> B\n```', '```mermaid'],
    ['local image', '![本地图片](/tauri.svg)', '](/tauri.svg)'],
    ['escaped table pipe', table, 'a\\|b'],
  ])('round-trips %s', (_kind, markdown, literal) => {
    const codec = createMarkdownCodec();
    const admission = codec.admit(markdown);
    expect(admission.status).toBe('rich');
    if (admission.status !== 'rich') return;
    expect(admission.canonical).toContain(literal);
    expect(codec.roundTrip(admission.canonical)).toBe(admission.canonical);
  });

  it('preserves the empty task marker without consuming the next bullet', () => {
    const codec = createMarkdownCodec();
    const rich = codec.admit('- [ ]\n- 普通列表');
    if (rich.status === 'rich') {
      expect(codec.parse(rich.canonical).firstChild?.type.name).toBe('taskList');
      expect(codec.parse(rich.canonical).lastChild?.type.name).toBe('bulletList');
    } else {
      expect(rich.status).toBe('source');
    }
  });

  it.each([
    '<section>HTML</section>',
    '见 [链接][id]\n\n[id]: https://example.com',
    'a\r\n\r\nb\n',
  ])('opens unsupported input in Source: %s', (source) =>
    expect(createMarkdownCodec().admit(source).status).toBe('source')
  );

  it('preserves authored formatting around an in-place table edit', () => {
    const codec = createMarkdownCodec();
    const original = '#  标题\r\n\r\n' + table.replace(/\n/g, '\r\n') + '\r\n\r\n尾部 *A*  \r\n';
    const base = codec.roundTrip(original)!;
    const edited = base.replace('a\\|b', '猫\\|b');
    expect(edited).not.toBe(base);
    expect(commitRichDraft(original, base, edited, codec)).toEqual({
      status: 'committable',
      markdown: original.replace('a\\|b', '猫\\|b'),
    });
  });

  it('reuses original blocks when inserting content after a block at EOF', () => {
    const codec = createMarkdownCodec();
    const original = '#  标题\n\n尾部 _A_';
    const base = codec.roundTrip(original)!;
    expect(commitRichDraft(original, base, base + '\n\n新段落', codec)).toEqual({
      status: 'committable',
      markdown: '#  标题\n\n尾部 _A_\n\n新段落',
    });
  });
});

it('preserves the daily template separators after an editor plugin replacement', () => {
  const codec = createMarkdownCodec();
  const original = '# 2026-12-14\n\n';
  const base = codec.roundTrip(original)!;
  const edited = base.replace('12-14', '12-14ABC');
  expect(commitRichDraft(original, base, edited, codec)).toMatchObject({
    status: 'committable',
    markdown: original.replace('12-14', '12-14ABC'),
  });
});

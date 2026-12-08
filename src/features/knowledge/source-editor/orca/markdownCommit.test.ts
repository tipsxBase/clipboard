import { describe, expect, it } from 'vitest';
import { commitRichDraft, type RichDraftCodec } from './markdownCommit';

const canonicalize = (text: string) =>
  text.replace(/\r\n/g, '\n').trimEnd().replace(/^# +/gm, '# ');

const codec: RichDraftCodec = {
  roundTrip: canonicalize,
  untouchedBlocksPreserved: (source, candidate) =>
    !source.startsWith('#  标题') || candidate.startsWith('#  标题'),
};

describe('Orca Markdown commit boundary', () => {
  it('keeps exact CRLF, trailing spaces and blank lines for no-op editing', () => {
    const original = '#  标题\r\n\r\n正文  \r\n';
    const base = canonicalize(original);
    expect(commitRichDraft(original, base, base, codec)).toEqual({
      status: 'unchanged',
      markdown: original,
    });
  });

  it('reconciles one Chinese character after an emoji without rewriting the heading or EOL', () => {
    const original = '#  标题\r\n\r\n这是😀原文。\r\n';
    const base = canonicalize(original);
    expect(commitRichDraft(original, base, base.replace('原文', '正文'), codec)).toEqual({
      status: 'committable',
      markdown: '#  标题\r\n\r\n这是😀正文。\r\n',
    });
  });

  it('edits the specified occurrence of identical paragraphs', () => {
    const original = '#  标题\n\n🐋 一样\n\n🐋 一样\n';
    const base = canonicalize(original);
    expect(commitRichDraft(original, base, '# 标题\n\n🐋 一样\n\n🐋 不同', codec)).toEqual({
      status: 'committable',
      markdown: '#  标题\n\n🐋 一样\n\n🐋 不同\n',
    });
  });

  it('blocks a failed parse proof without providing anything saveable', () => {
    const result = commitRichDraft('before', 'before', 'after', {
      ...codec,
      roundTrip: () => null,
    });
    expect(result).toMatchObject({ status: 'blocked', candidate: 'after' });
    expect(result).not.toHaveProperty('markdown');
  });

  it('blocks even a render-equivalent result when untouched bytes cannot be certified', () => {
    expect(
      commitRichDraft('before', 'before', 'after', {
        ...codec,
        untouchedBlocksPreserved: () => false,
      })
    ).toMatchObject({ status: 'blocked', candidate: 'after' });
  });

  it('blocks rich writes for mixed newline styles instead of normalizing them', () => {
    expect(commitRichDraft('one\r\n\r\ntwo\n', 'one\n\ntwo', 'one\n\nthree', codec)).toMatchObject({
      status: 'blocked',
      candidate: 'one\n\nthree',
    });
  });
});

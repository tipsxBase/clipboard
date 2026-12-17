import { describe, expect, it } from 'vitest';
import { createMarkdownCodec } from './createMarkdownExtensions';
import { enterRichMode } from './draftMode';
import { readKnowledgeMarkdown } from './knowledgeSave';

describe('formal knowledge save boundary', () => {
  const codec = createMarkdownCodec();
  const original = '#  标题\r\n\r\n草稿\r\n';
  const session = enterRichMode(original, codec);
  if (session.mode !== 'rich') throw new Error('Expected rich fixture');

  it('saves exact existing bytes when only note metadata changes', () => {
    expect(
      readKnowledgeMarkdown(codec, session, { canonical: session.canonical, lossless: true })
    ).toEqual({ markdown: original });
  });

  it('takes the current edit instead of the last rendered or debounced result', () => {
    expect(
      readKnowledgeMarkdown(codec, session, {
        canonical: session.canonical.replace('草稿', '最后一键'),
        lossless: true,
      })
    ).toEqual({ markdown: '#  标题\r\n\r\n最后一键\r\n' });
  });

  it('never supplies stale body text to the save request when proof fails', () => {
    expect(
      readKnowledgeMarkdown(codec, session, { canonical: '未保存', lossless: false })
    ).toMatchObject({ blocked: { candidate: '未保存' } });
    expect(readKnowledgeMarkdown(codec, session, null)).toHaveProperty('unavailable', true);
  });
});

import type { JSONContent } from '@tiptap/core';
import type { MarkdownCodec } from './createMarkdownExtensions';
import { commitRichDraft, type RichDraftCommit } from './markdownCommit';

export interface RichSession {
  mode: 'rich';
  original: string;
  canonical: string;
}

export interface RichSnapshot {
  canonical: string;
  lossless: boolean;
}

type SourceDraftOutcome = { mode: 'source'; markdown: string; reason?: string };

// Limit automatic synchronous rendering only. Explicit mode switches and save
// verification must still work when a draft grows past this point.
export function openMarkdownDraft(source: string, codec: MarkdownCodec) {
  if (source.length > 500_000 && !source.includes('\0')) {
    return {
      mode: 'source' as const,
      markdown: source,
      reason: '文章较长，已优先打开源码。可切换到富文本，加载可能需要一些时间。',
    };
  }
  return enterRichMode(source, codec);
}

export function enterRichMode(
  source: string,
  codec: MarkdownCodec
): (RichSession & { document: JSONContent }) | SourceDraftOutcome {
  const result = codec.admit(source);
  return result.status === 'rich'
    ? { mode: 'rich', original: source, canonical: result.canonical, document: result.document }
    : { mode: 'source', markdown: source, reason: result.reason };
}

export function inspectRichCandidate(
  session: RichSession,
  snapshot: RichSnapshot,
  codec: MarkdownCodec
): RichDraftCommit {
  if (!snapshot.lossless) {
    return {
      status: 'blocked',
      candidate: snapshot.canonical,
      reason: '当前排版内容无法无损写成 Markdown。',
    };
  }
  return commitRichDraft(session.original, session.canonical, snapshot.canonical, codec);
}

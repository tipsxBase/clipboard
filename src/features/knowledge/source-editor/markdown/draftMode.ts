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

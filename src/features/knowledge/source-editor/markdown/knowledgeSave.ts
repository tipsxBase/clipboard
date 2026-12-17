import type { MarkdownCodec } from './createMarkdownExtensions';
import { inspectRichCandidate, type RichSession, type RichSnapshot } from './draftMode';
import type { RichDraftCommit } from './markdownCommit';

export type BlockedKnowledgeSave = Extract<RichDraftCommit, { status: 'blocked' }>;
export type KnowledgeMarkdownRead =
  | { markdown: string }
  | { blocked: BlockedKnowledgeSave }
  | { unavailable: true };

export function readKnowledgeMarkdown(
  codec: MarkdownCodec,
  session: RichSession,
  snapshot: RichSnapshot | null
): KnowledgeMarkdownRead {
  if (!snapshot) return { unavailable: true };
  const result = inspectRichCandidate(session, snapshot, codec);
  return result.status === 'blocked' ? { blocked: result } : { markdown: result.markdown };
}

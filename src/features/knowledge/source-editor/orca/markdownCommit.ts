import { reconcileSourcePatch, restoreSourceEol, toLf } from './upstream/sourceReconcile';

export interface RichDraftCodec {
  roundTrip(source: string): string | null;
  untouchedBlocksPreserved(original: string, candidate: string): boolean;
  reconcileBlocks?(original: string, editedCanonical: string): string | null;
}

export type RichDraftCommit =
  | { status: 'unchanged' | 'committable'; markdown: string }
  | { status: 'blocked'; candidate: string; reason: string };

export function commitRichDraft(
  original: string,
  baseCanonical: string,
  editedCanonical: string,
  codec: RichDraftCodec
): RichDraftCommit {
  if (editedCanonical === baseCanonical) return { status: 'unchanged', markdown: original };
  const mixed = original.includes('\r') && /[\r\n]/.test(original.replace(/\r\n/g, ''));
  const unverified = mixed ? editedCanonical : restoreSourceEol(editedCanonical, original);
  const blocked = (reason: string): RichDraftCommit => ({
    status: 'blocked',
    candidate: unverified,
    reason,
  });
  if (mixed) {
    return blocked('原稿使用混合换行，请在源码模式编辑。');
  }

  const prove = (candidate: string | null) => {
    if (candidate === null) return null;
    const reparsed = codec.roundTrip(candidate);
    return reparsed !== null &&
      toLf(reparsed) === toLf(editedCanonical) &&
      codec.untouchedBlocksPreserved(original, candidate)
      ? candidate
      : null;
  };
  try {
    const patched = prove(reconcileSourcePatch(original, baseCanonical, editedCanonical));
    const markdown = patched ?? prove(codec.reconcileBlocks?.(original, editedCanonical) ?? null);
    if (markdown !== null) return { status: 'committable', markdown };
  } catch {
    // A parser/schema failure does not authorize writing the unverified serialization.
  }
  return blocked('无法证明这次修改保留了未编辑的原文。');
}

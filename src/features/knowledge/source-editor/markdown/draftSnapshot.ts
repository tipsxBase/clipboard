import type { Editor } from '@tiptap/core';
import type { MarkdownCodec } from './createMarkdownExtensions';
import type { RichSnapshot } from './draftMode';

export type RichSnapshotReader = (loadedCanonical?: string) => RichSnapshot | null;

export function getRichSnapshot(editor: Editor, codec: MarkdownCodec): RichSnapshot | null {
  if (editor.isDestroyed || editor.view.composing) return null;
  let canonical: string;
  try {
    canonical = editor.getMarkdown();
  } catch {
    return null;
  }
  try {
    // ProseMirror node equality includes schema identity. Compare in the live schema.
    const reparsed = editor.schema.nodeFromJSON(codec.parse(canonical).toJSON());
    return { canonical, lossless: reparsed.eq(editor.state.doc) };
  } catch {
    return { canonical, lossless: false };
  }
}

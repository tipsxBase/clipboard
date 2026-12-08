import { getMarkRange, type Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { Fragment, Slice, type Node } from '@tiptap/pm/model';
import { Selection, TextSelection, type Transaction } from '@tiptap/pm/state';
import { isInTable } from '@tiptap/pm/tables';
import type { EditorImage } from './editorImageFiles';
import type { MediaKind, SlashQuery } from './upstream/slashCommands';

export interface MediaTarget {
  doc: Node;
  from: number;
  to: number;
  href: string;
  replacingQuery: boolean;
}

export function captureMediaTarget(
  editor: Editor,
  kind: MediaKind,
  query?: SlashQuery
): MediaTarget | null {
  if (editor.isDestroyed || editor.view.composing) return null;
  const { doc, selection } = editor.state;
  if (!(selection instanceof TextSelection)) return null;
  const { $from, $to } = selection;
  if ($to.parent.type.spec.code || !$to.parent.inlineContent) return null;
  if (query) {
    return { doc, from: query.from, to: query.to, href: '', replacingQuery: true };
  }
  if (kind === 'image') {
    // Do not erase selected prose just to insert an image.
    return { doc, from: selection.to, to: selection.to, href: '', replacingQuery: false };
  }
  if (!$from.sameParent($to)) return null;
  const code = editor.schema.marks.code;
  if (
    selection.empty
      ? code.isInSet($from.marks())
      : doc.rangeHasMark(selection.from, selection.to, code)
  ) {
    return null;
  }
  const mark = editor.schema.marks.link;
  const existing = getMarkRange($from, mark);
  const range = selection.empty && existing ? existing : selection;
  const href =
    existing && range.from >= existing.from && range.to <= existing.to
      ? String(
          doc.resolve(existing.from).nodeAfter?.marks.find((item) => item.type === mark)?.attrs
            .href ?? ''
        )
      : '';
  return { doc, from: range.from, to: range.to, href, replacingQuery: false };
}

export function mediaTargetIsCurrent(editor: Editor, target: MediaTarget): boolean {
  return (
    !editor.isDestroyed &&
    editor.isEditable &&
    !editor.view.composing &&
    editor.state.doc === target.doc
  );
}

function urlForMarkdown(raw: string, kind: MediaKind): string | null {
  const value = raw.trim();
  if (
    !value ||
    /[\s\\]/u.test(value.replace(/ /g, '')) ||
    [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    return null;
  try {
    const url = new URL(value, 'https://clipo.invalid/');
    const protocols =
      kind === 'image' ? ['http:', 'https:', 'asset:', 'tauri:'] : ['http:', 'https:', 'mailto:'];
    if (!protocols.includes(url.protocol)) return null;
    // Keep relative URLs relative and keep delimiters out of Markdown link destinations.
    return value.replace(
      /[ ()<>"]/g,
      (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase()
    );
  } catch {
    return null;
  }
}

function dispatchRepresentable(editor: Editor, tr: Transaction): boolean {
  if (!tr.docChanged || !editor.markdown) return false;
  try {
    const text = editor.markdown.serialize(tr.doc.toJSON());
    const reparsed = editor.schema.nodeFromJSON(editor.markdown.parse(text));
    if (!reparsed.eq(tr.doc)) return false;
  } catch {
    return false;
  }
  editor.view.dispatch(closeHistory(tr).scrollIntoView());
  return true;
}

export function applyLink(
  editor: Editor,
  target: MediaTarget,
  href: string | null,
  label = ''
): boolean {
  if (!mediaTargetIsCurrent(editor, target)) return false;
  const { from, to } = target;
  const mark = editor.schema.marks.link;
  if (href === null) {
    if (!target.href) return false;
    return dispatchRepresentable(editor, editor.state.tr.removeMark(from, to, mark));
  }
  const url = urlForMarkdown(href, 'link');
  if (!url || !editor.state.doc.resolve(from).parent.type.allowsMarkType(mark)) return false;
  const priorLink = target.href
    ? mark.isInSet(target.doc.resolve(from).nodeAfter?.marks ?? [])
    : undefined;
  if (url === target.href && priorLink) return true;
  const link = mark.create({ ...priorLink?.attrs, href: url });
  const tr = editor.state.tr;
  if (from === to || target.replacingQuery) {
    const text = label.trim() || url;
    tr.replaceWith(from, to, editor.schema.text(text, [link]));
    tr.setSelection(TextSelection.create(tr.doc, from + text.length)).removeStoredMark(mark);
  } else {
    tr.removeMark(from, to, mark).addMark(from, to, link);
  }
  return dispatchRepresentable(editor, tr);
}

export function insertImage(
  editor: Editor,
  target: MediaTarget,
  source: string,
  alt: string
): boolean {
  return insertImages(editor, target, [{ src: source, alt }]);
}

export function insertImages(editor: Editor, target: MediaTarget, images: EditorImage[]): boolean {
  if (!mediaTargetIsCurrent(editor, target)) return false;
  const nodes = images.flatMap(({ src, alt }) => {
    const url = urlForMarkdown(src, 'image');
    return url ? [editor.schema.nodes.image.create({ src: url, alt: alt.trim() })] : [];
  });
  if (!nodes.length || nodes.length !== images.length) return false;
  const { from, to } = target;
  const position = target.doc.resolve(from);
  const entireTextblock = from === position.start() && to === position.end();
  const tr = editor.state.tr;
  const content = Fragment.fromArray(nodes);
  if (isInTable(editor.state) || entireTextblock) {
    tr.replaceWith(from, to, content);
  } else {
    // A standalone image does not inherit or disrupt neighboring Markdown marks.
    const paragraph = editor.schema.nodes.paragraph.create(null, content);
    tr.replaceRange(from, to, new Slice(Fragment.from(paragraph), 0, 0));
  }
  tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(to)), -1));
  return dispatchRepresentable(editor, tr);
}

export function editorImageMarkdown({ src, alt }: EditorImage): string | null {
  const url = urlForMarkdown(src, 'image');
  const label = alt.replace(/[[\]\\]/g, '\\$&');
  return url ? `![${label}](${url})` : null;
}

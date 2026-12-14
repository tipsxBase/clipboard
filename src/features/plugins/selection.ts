import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import type { editor as Monaco } from 'monaco-editor';
import type { SelectionTarget } from './WorkspaceProposal';

export type CaptureSelection = () => SelectionTarget | null;

export function richSelection(editor: Editor, blocked: () => boolean): SelectionTarget | null {
  if (editor.isDestroyed || !editor.isEditable || editor.view.composing || blocked()) return null;
  const { doc, selection } = editor.state;
  if (
    !(selection instanceof TextSelection) ||
    selection.empty ||
    !selection.$from.sameParent(selection.$to)
  )
    return null;
  const { from, to, $from } = selection;
  if (!['paragraph', 'heading'].includes($from.parent.type.name)) return null;
  const slice = doc.slice(from, to).content;
  const node = slice.firstChild;
  if (slice.childCount !== 1 || !node?.isText || node.marks.length || !node.text) return null;
  return {
    text: node.text,
    focus: () => {
      if (!editor.isDestroyed) editor.view.focus();
    },
    replace(value) {
      if (
        editor.isDestroyed ||
        !editor.isEditable ||
        editor.view.composing ||
        blocked() ||
        editor.state.doc !== doc ||
        !selection.eq(editor.state.selection)
      )
        return false;
      const tr = closeHistory(editor.state.tr).insertText(value, from, to);
      editor.view.dispatch(tr);
      editor.view.dispatch(closeHistory(editor.state.tr));
      return true;
    },
  };
}

export function sourceSelection(
  editor: Monaco.IStandaloneCodeEditor,
  blocked: () => boolean
): SelectionTarget | null {
  if (blocked()) return null;
  const model = editor.getModel();
  const ranges = editor.getSelections();
  if (!model || ranges?.length !== 1 || ranges[0].isEmpty()) return null;
  const range = ranges[0];
  const version = model.getVersionId();
  return {
    text: model.getValueInRange(range),
    focus: () => {
      if (!model.isDisposed() && !blocked()) editor.focus();
    },
    replace(value) {
      if (
        blocked() ||
        model.isDisposed() ||
        editor.getModel() !== model ||
        version !== model.getVersionId()
      )
        return false;
      const current = editor.getSelections();
      if (current?.length !== 1 || !range.equalsSelection(current[0])) return false;
      editor.pushUndoStop();
      const applied = editor.executeEdits('clipo.editor.replaceSelection', [{ range, text: value }]);
      editor.pushUndoStop();
      return applied;
    },
  };
}

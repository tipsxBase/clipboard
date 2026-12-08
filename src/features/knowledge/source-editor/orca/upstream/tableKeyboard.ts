// Adapted from Orca, MIT, Copyright (c) 2026 Lovecast Inc. See LICENSE.
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { isInTable, moveCellForward, nextCell, selectionCell } from '@tiptap/pm/tables';
import type { EditorView } from '@tiptap/pm/view';

export function isImeOwnedKey(event: KeyboardEvent, view: EditorView): boolean {
  return event.isComposing || view.composing || event.keyCode === 229 || event.key === 'Process';
}

function moveDown(editor: Editor): boolean {
  const { state, view } = editor;
  const cell = nextCell(selectionCell(state), 'vert', 1);
  if (!cell) return false;
  view.dispatch(
    state.tr.setSelection(TextSelection.between(cell, moveCellForward(cell))).scrollIntoView()
  );
  return true;
}

/** Adapt Orca's grid navigation; GFM cannot serialize multi-paragraph cells. */
export function handleOrcaTableKey(editor: Editor, event: KeyboardEvent): boolean {
  if (isImeOwnedKey(event, editor.view) || !isInTable(editor.state)) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.key === 'Tab') {
    if (event.shiftKey) {
      editor.commands.goToPreviousCell();
    } else if (!editor.commands.goToNextCell() && editor.can().addRowAfter()) {
      editor.chain().addRowAfter().goToNextCell().run();
    }
    return true;
  }
  if (event.key !== 'Enter') return false;
  if (!moveDown(editor) && editor.can().addRowAfter()) {
    editor.commands.addRowAfter();
    moveDown(editor);
  }
  return true;
}

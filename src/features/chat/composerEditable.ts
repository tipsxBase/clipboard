// DOM traversal and mention rendering adapted from OpenCode v2.4.4
// packages/app/src/composer/editor/{editor.tsx,dom.ts}. See licenses/OpenCode-MIT.txt.
import { encodeChatMention, splitChatMentions, type ChatMention } from './chatMentions';

type DomPoint = { node: Node; offset: number };
type EditorPiece = {
  value: string;
  before: DomPoint;
  after: DomPoint;
  text?: Text;
  mention?: HTMLElement;
};

const mentionParts = new WeakMap<HTMLElement, ChatMention>();
const pastedText = new WeakSet<Text>();

function isBlock(node: Node | null): node is HTMLElement {
  return node instanceof HTMLElement && (node.tagName === 'DIV' || node.tagName === 'P');
}

function isBreak(node: Node | null): boolean {
  return node instanceof HTMLElement && node.tagName === 'BR';
}

function endsLine(node: Node | null): boolean {
  return node instanceof Text ? node.data.endsWith('\n') : isBreak(node);
}

// The original parser walks the editor's text, mentions and breaks in DOM order. Share
// that walk with selection mapping so encoded references and block breaks count alike.
function* parseComposerEditor(
  parent: HTMLElement | DocumentFragment,
  canHavePlaceholder = true
): Generator<EditorPiece> {
  let index = 0;
  for (let node = parent.firstChild; node; node = node.nextSibling, index++) {
    const before = { node: parent, offset: index };
    const after = { node: parent, offset: index + 1 };
    if (node instanceof Text) {
      // Chromium with white-space: pre-wrap can use a separate newline text node
      // in place of the terminal BR.
      if (
        canHavePlaceholder &&
        !node.nextSibling &&
        node.data === '\n' &&
        endsLine(node.previousSibling) &&
        !pastedText.has(node)
      ) {
        continue;
      }
      if (node.length) yield { value: node.data, before, after, text: node };
      continue;
    }
    if (!(node instanceof HTMLElement)) continue;

    const mention = mentionParts.get(node);
    if (mention) {
      yield { value: encodeChatMention(mention), before, after, mention: node };
      continue;
    }

    if (isBreak(node)) {
      // Browsers append an empty BR to hold the caret on the last visual line.
      if (
        !canHavePlaceholder ||
        node.nextSibling ||
        (node.previousSibling && !endsLine(node.previousSibling))
      ) {
        yield { value: '\n', before, after };
      }
      continue;
    }

    const block = isBlock(node);
    if (
      block &&
      node.previousSibling &&
      !isBlock(node.previousSibling) &&
      !endsLine(node.previousSibling)
    ) {
      yield { value: '\n', before, after: { node, offset: 0 } };
    }
    yield* parseComposerEditor(node, block);
    if (block && node.nextSibling) {
      yield { value: '\n', before: { node, offset: node.childNodes.length }, after };
    }
  }
}

export function isEditorDomBlank(node: Node): boolean {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child instanceof Text) {
      if (/[^\n\u200b]/u.test(child.data)) return false;
    } else if (
      child instanceof HTMLElement &&
      (mentionParts.has(child) || (!isBreak(child) && !isEditorDomBlank(child)))
    ) {
      return false;
    }
  }
  return true;
}

export function readComposerEditable(root: HTMLElement | DocumentFragment): string {
  let text = '';
  for (const part of parseComposerEditor(root)) text += part.value;
  return text;
}

export function writeComposerEditable(root: HTMLElement, text: string): void {
  // As in OpenCode, syncing the user's own edit must keep the DOM and native undo.
  if (readComposerEditable(root) === text) return;
  const document = root.ownerDocument;
  const active = document.activeElement === root;
  root.replaceChildren(
    ...splitChatMentions(text).flatMap<Node>((part) => {
      if (typeof part === 'string') return part ? [document.createTextNode(part)] : [];

      const mention = document.createElement('span');
      mentionParts.set(mention, part);
      mention.textContent = `@${part.title}`;
      mention.setAttribute('contenteditable', 'false');
      mention.dir = 'auto';
      mention.style.unicodeBidi = 'isolate';
      mention.dataset.chatMentionId = String(part.id);
      mention.title = part.title;
      return [mention];
    })
  );

  if (active && text) setComposerSelection(root, text.length);
}

function getCursorPosition(root: HTMLElement, node: Node, offset: number): number {
  const cursor = root.ownerDocument.createRange();
  cursor.setStart(node, offset);
  cursor.collapse(true);
  let position = 0;
  for (const part of parseComposerEditor(root)) {
    if (part.text === node) return position + offset;
    if (part.mention?.contains(node)) return offset === 0 ? position : position + part.value.length;
    if (cursor.comparePoint(part.after.node, part.after.offset) > 0) return position;
    position += part.value.length;
  }
  return position;
}

export function getComposerSelection(root: HTMLElement): { start: number; end: number } {
  const selection = root.ownerDocument.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
  if (!range || !root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    const end = readComposerEditable(root).length;
    return { start: end, end };
  }
  const start = getCursorPosition(root, range.startContainer, range.startOffset);
  const end = range.collapsed
    ? start
    : getCursorPosition(root, range.endContainer, range.endOffset);
  return { start, end };
}

// OpenCode's setRangeBoundary maps text offsets directly and snaps atomic parts to
// either side. Block separators also carry their distinct start and end positions.
function setRangeBoundary(
  range: Range,
  parent: HTMLElement,
  position: number,
  edge: 'start' | 'end'
) {
  const apply = ({ node, offset }: DomPoint) => {
    if (edge === 'start') range.setStart(node, offset);
    else range.setEnd(node, offset);
  };

  let remaining = Math.max(0, position);
  for (const part of parseComposerEditor(parent)) {
    const length = part.value.length;
    if (remaining <= length) {
      if (part.text) {
        apply({ node: part.text, offset: remaining });
        return;
      }
      apply(remaining === 0 ? part.before : part.after);
      return;
    }
    remaining -= length;
  }

  apply({ node: parent, offset: parent.childNodes.length });
}

export function setComposerSelection(root: HTMLElement, start: number, end = start): void {
  const selection = root.ownerDocument.getSelection();
  if (!selection) return;
  const range = root.ownerDocument.createRange();
  setRangeBoundary(range, root, start, 'start');
  if (end > start) setRangeBoundary(range, root, end, 'end');
  else range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function insertComposerText(root: HTMLElement, text: string): boolean {
  if (!text) return false;
  const document = root.ownerDocument;
  const selection = document.getSelection();
  if (!selection?.rangeCount) return false;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return false;

  // Multiline insertText emits input per line. Escaped HTML inserts it once and
  // preserves the browser's selection and undo history.
  const normalized = text.replace(/\r\n?/g, '\n');
  const multiline = normalized.includes('\n');
  const value = multiline
    ? normalized.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    : normalized;
  if (
    typeof document.execCommand === 'function' &&
    document.execCommand(multiline ? 'insertHTML' : 'insertText', false, value)
  ) {
    return true;
  }

  range.deleteContents();
  const node = document.createTextNode(normalized);
  pastedText.add(node);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  root.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: normalized })
  );
  return true;
}

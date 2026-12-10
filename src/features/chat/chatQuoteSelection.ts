import { MAX_CHAT_QUOTE_LENGTH } from './chatQuotes';

const MARKDOWN = '[data-chat-markdown]';
const CHROME = '[data-chat-markdown-control], button, [aria-hidden="true"], [hidden]';
const BLOCK = 'p, div, pre, h1, h2, h3, h4, h5, h6, li, blockquote, figcaption, td, th, tr';
const MATH = '[data-chat-math-source]';

export interface ChatQuoteSelection {
  text: string;
  truncated: boolean;
  range: Range;
  pieces: Range[];
  backward: boolean;
}

export function sameQuoteRange(first: Range, second: Range) {
  return (
    first.startContainer === second.startContainer &&
    first.startOffset === second.startOffset &&
    first.endContainer === second.endContainer &&
    first.endOffset === second.endOffset
  );
}

export function readChatQuoteSelection(
  selection: Selection,
  timeline: HTMLElement
): ChatQuoteSelection | undefined {
  if (selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(timeline)) return;

  const output: string[] = [];
  const pieces: Range[] = [];
  let length = 0;
  let previous: { root: HTMLElement; block: Element } | undefined;
  const append = (text: string) => {
    const remaining = Math.max(0, MAX_CHAT_QUOTE_LENGTH + 1 - length);
    output.push(text.slice(0, remaining));
    length += text.length;
  };

  for (const root of timeline.querySelectorAll<HTMLElement>(MARKDOWN)) {
    if (!range.intersectsNode(root) || root.closest(`${CHROME}, [data-chat-reasoning]`)) continue;
    const document = root.ownerDocument;
    const { NodeFilter, Text } = window;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
        if (node instanceof Text) return NodeFilter.FILTER_ACCEPT;
        if (!(node instanceof Element) || node.matches(CHROME)) return NodeFilter.FILTER_REJECT;
        if (node.closest(MATH) && !node.matches(MATH)) return NodeFilter.FILTER_REJECT;
        return node.matches(`br, ${MATH}`) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });

    for (
      let node = walker.nextNode();
      node && length <= MAX_CHAT_QUOTE_LENGTH;
      node = walker.nextNode()
    ) {
      const element = node instanceof Element ? node : node.parentElement;
      if (!element || element.closest(CHROME) || (node instanceof Text && element.closest(MATH))) {
        continue;
      }
      const block = element.closest(BLOCK) ?? root;
      const preformatted = !!element.closest('pre');
      const piece = document.createRange();
      let text: string;
      if (node instanceof Text) {
        const start = node === range.startContainer ? range.startOffset : 0;
        const end = node === range.endContainer ? range.endOffset : node.length;
        if (start === end) continue;
        piece.setStart(node, start);
        piece.setEnd(node, end);
        const raw = node.data.slice(start, end);
        text = preformatted ? raw : raw.replace(/\s+/g, ' ');
      } else {
        piece.selectNode(node);
        text = element.getAttribute('data-chat-math-source') ?? '\n';
      }
      if (!text || (!preformatted && text === ' ' && previous?.block !== block)) continue;

      const endsWithBreak = output[output.length - 1]?.endsWith('\n');
      if (previous && previous.root !== root) append(endsWithBreak ? '\n' : '\n\n');
      else if (previous && previous.block !== block && !endsWithBreak) {
        append(
          block.matches('td, th') && block.parentElement === previous.block.parentElement
            ? '\t'
            : '\n'
        );
      }
      append(text);
      previous = { root, block };
      pieces.push(piece);
    }

    if (length > MAX_CHAT_QUOTE_LENGTH) break;
  }

  const text = output.join('').trim();
  if (!text) return;
  return {
    text,
    truncated: length > MAX_CHAT_QUOTE_LENGTH,
    range: range.cloneRange(),
    pieces,
    backward:
      !!selection.anchorNode &&
      (selection.anchorNode !== range.startContainer ||
        selection.anchorOffset !== range.startOffset),
  };
}

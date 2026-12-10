const TEXT_BODY = '[data-chat-find-text], [data-chat-markdown]';
const EXCLUDED =
  '[data-chat-find-skip], [data-chat-markdown-control], button, [aria-hidden="true"], [hidden]';
const TEXT_BLOCK =
  'p, div, pre, h1, h2, h3, h4, h5, h6, li, blockquote, summary, figcaption, td, th';

export function moveChatTimelineFind(index: number, count: number, direction: -1 | 1) {
  return count ? (index + direction + count) % count : 0;
}

function isVisibleText(parent: HTMLElement) {
  if (parent.closest(EXCLUDED)) return false;
  for (
    let fold = parent.closest('details:not([open])');
    fold;
    fold = fold.parentElement?.closest('details:not([open])')
  ) {
    if (!fold.querySelector(':scope > summary')?.contains(parent)) return false;
  }
  return true;
}

export function findChatTimelineRanges(root: HTMLElement, query: string): Range[] {
  const term = query.trim();
  if (!term) return [];
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const document = root.ownerDocument;
  const { NodeFilter } = window;
  const ranges: Range[] = [];

  for (const body of root.querySelectorAll<HTMLElement>(TEXT_BODY)) {
    if (body.parentElement?.closest(TEXT_BODY) || !isVisibleText(body)) continue;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let previous: Element | undefined;
    let segments: { node: Text; start: number; end: number }[] = [];
    let text = '';

    const collect = () => {
      let segment = 0;
      for (const match of text.matchAll(pattern)) {
        const start = match.index;
        const end = start + match[0].length;
        while (segments[segment].end <= start) segment += 1;
        const first = segments[segment];
        while (segments[segment].end < end) segment += 1;
        const last = segments[segment];
        const range = document.createRange();
        range.setStart(first.node, start - first.start);
        range.setEnd(last.node, end - last.start);
        ranges.push(range);
      }
      text = '';
      segments = [];
    };

    for (let node = walker.nextNode() as Text; node; node = walker.nextNode() as Text) {
      const parent = node.parentElement;
      if (!parent || !node.length || !isVisibleText(parent)) continue;
      const block = parent.closest(TEXT_BLOCK) ?? body;
      if (previous && previous !== block) collect();
      previous = block;
      segments.push({ node, start: text.length, end: text.length + node.length });
      text += node.data;
    }
    collect();
  }
  return ranges;
}

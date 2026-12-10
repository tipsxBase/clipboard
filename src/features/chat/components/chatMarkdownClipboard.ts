import type { ClipboardEvent } from 'react';

// Adapted from OpenCode v2.4.4 markdown-clipboard.ts (licenses/OpenCode-MIT.txt).
const semanticTags = new Set(
  'A B BLOCKQUOTE CODE DEL EM H1 H2 H3 H4 H5 H6 I KBD LI OL P PRE S STRONG TABLE TBODY TD TH THEAD TR UL'.split(
    ' '
  )
);
const contentAttributes = new Set(['alt', 'colspan', 'rowspan', 'start']);

function keepAddress(element: Element, name: string, value: string) {
  const link = element.tagName === 'A' && name === 'href';
  const media = element.tagName === 'IMG' && name === 'src';
  if (!link && !media) return false;
  try {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      (url.protocol === 'https:' ||
        url.protocol === 'http:' ||
        (link && url.protocol === 'mailto:'))
    );
  } catch {
    return false;
  }
}

export function copyMarkdownSelection(event: ClipboardEvent<HTMLDivElement>) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const root = event.currentTarget;
  const ancestor = range.commonAncestorContainer;
  if (!root.contains(ancestor)) return;

  let content: Node = range.cloneContents();
  for (
    let element = ancestor instanceof Element ? ancestor : ancestor.parentElement;
    element && element !== root && root.contains(element);
    element = element.parentElement
  ) {
    if (!semanticTags.has(element.tagName)) continue;
    const wrapper = element.cloneNode(false);
    wrapper.appendChild(content);
    content = wrapper;
  }

  const container = document.createElement('div');
  container.append(content);
  container.querySelectorAll('button.chat-markdown-image-trigger').forEach((button) => {
    button.replaceWith(...button.childNodes);
  });
  container
    .querySelectorAll(
      'button, input, textarea, select, script, style, template, svg, [aria-hidden="true"], .sr-only, [data-chat-markdown-control]'
    )
    .forEach((element) => element.remove());
  container.querySelectorAll('*').forEach((element) => {
    for (const { name, value } of Array.from(element.attributes)) {
      if (!contentAttributes.has(name) && !keepAddress(element, name, value))
        element.removeAttribute(name);
    }
  });
  event.preventDefault();
  event.clipboardData.setData('text/plain', selection.toString());
  event.clipboardData.setData('text/html', `<meta charset="utf-8">${container.innerHTML}`);
}

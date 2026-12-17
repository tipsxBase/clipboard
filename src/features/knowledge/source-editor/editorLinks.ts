import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { isMac } from '@/lib/is';

function webAddress(link: Element): URL | null {
  // Read the authored href. Resolving a relative path against the WebView
  // origin would turn it into a different, apparently valid, web address.
  const href = link.getAttribute('href') ?? '';
  if (
    !/^https?:\/\/[^/]/i.test(href) ||
    [...href].some((char) => char <= ' ' || char === '\\' || char === '\u007f')
  )
    return null;
  try {
    const url = new URL(href);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

// MilkO nodes belong to another window, so instanceof Element is unreliable here.
function linkAt(event: Event) {
  return (event.target as Element | null)?.closest?.('a[href]');
}

export function bindEditorLinks(
  root: HTMLElement | Document,
  container: HTMLElement,
  editable: () => boolean,
  onError: (message: string) => void,
  navigate?: (href: string) => void
) {
  const doc = root.ownerDocument ?? root;
  const hint = document.createElement('div');
  hint.className = 'editor-link-hint';
  hint.setAttribute('role', 'status');
  const hide = () => hint.remove();
  const keepTarget = (event: Event) => {
    // Selecting a table cell can reveal the table toolbar between mousedown
    // and mouseup, moving the link out from under the pointer.
    if (
      (event as MouseEvent).button === 0 &&
      linkAt(event)?.getAttribute('href')?.startsWith('#')
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const hover = (event: Event) => {
    const link = linkAt(event);
    const url = link && webAddress(link);
    if (!url) return;
    const action = editable() ? (isMac() ? '⌘ + 单击' : 'Ctrl + 单击') : '单击';
    hint.textContent = `${action}打开 · ${url.href}`;
    container.append(hint);
  };
  const click = (event: Event) => {
    const link = linkAt(event);
    if (!link) return;
    // Keep navigation out of the WebView. Leave selection and editor handlers intact.
    event.preventDefault();
    hide();
    const { button, metaKey, ctrlKey } = event as MouseEvent;
    if (button !== 0) return;
    const href = link.getAttribute('href') ?? '';
    if (href.startsWith('#')) {
      navigate?.(href);
      return;
    }
    if (editable() && !metaKey && !ctrlKey) return;
    const url = webAddress(link);
    if (!url) return;
    if (isTauri()) {
      void openUrl(url.href).catch(() => onError('无法打开链接，请检查系统默认浏览器。'));
    } else {
      window.open(url.href, '_blank', 'noopener,noreferrer');
    }
  };
  root.addEventListener('mousedown', keepTarget, true);
  root.addEventListener('click', click, true);
  root.addEventListener('auxclick', click, true);
  root.addEventListener('mouseover', hover);
  root.addEventListener('mouseout', hide);
  root.addEventListener('keydown', hide, true);
  doc.addEventListener('scroll', hide, true);
  return () => {
    hide();
    root.removeEventListener('mousedown', keepTarget, true);
    root.removeEventListener('click', click, true);
    root.removeEventListener('auxclick', click, true);
    root.removeEventListener('mouseover', hover);
    root.removeEventListener('mouseout', hide);
    root.removeEventListener('keydown', hide, true);
    doc.removeEventListener('scroll', hide, true);
  };
}

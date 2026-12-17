import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';

// In-page document outline. A collapsible rail on the left lists the document's headings;
// clicking an entry moves the caret to that heading and scrolls it into view, and a scroll
// spy highlights the heading currently near the top of the viewport.
//
// Like the find bar, the rail lives on document.body — outside the editor root — so Crepe
// rebuilds (theme/placeholder changes) don't tear it down. IDE shortcuts don't reliably reach
// a focused editor frame, so the toggle is both an on-page button and an in-page keyboard entry.
//
// Navigation dispatches a selection-only transaction: the doc is untouched, so this is not a
// user edit and never travels back to the host.

export interface OutlineHost {
  // Current ProseMirror view, or undefined while the editor is (re)building.
  getView(): EditorView | undefined;
}

export interface Outline {
  setOpen(open: boolean): void;
  dispose(): void;
  // Re-reads headings from the current document; cheap when they are unchanged.
  refresh(): void;
}

interface HeadingEntry {
  // Document position before the heading node; the caret target is pos + 1.
  pos: number;
  level: number;
  text: string;
}

// Viewport y below which a heading counts as "the current one" for the scroll spy.
const SPY_LINE_PX = 120;
// Indentation per level in the rail, capped so h6 does not push text out of the panel.
const MAX_INDENT_STEPS = 4;

export function installOutline(host: OutlineHost): Outline {
  const events = new AbortController();
  let disposed = false;
  let open = false;
  let entries: HeadingEntry[] = [];
  let activeIndex = -1;
  // Rendering skips when only positions changed (an edit elsewhere in the doc); the entries
  // still carry fresh positions for navigation and scroll spying.
  let fingerprint = '';
  let spyScheduled = false;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'milko-outline-toggle';
  button.title = 'Outline (Ctrl/Cmd+Shift+O)';
  button.setAttribute('aria-label', 'Toggle outline');
  button.setAttribute('aria-expanded', 'false');
  button.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M5.5 3.5h9M5.5 8h9M5.5 12.5h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
    '<circle cx="2" cy="3.5" r="1.2" fill="currentColor"/>' +
    '<circle cx="2" cy="8" r="1.2" fill="currentColor"/>' +
    '<circle cx="2" cy="12.5" r="1.2" fill="currentColor"/></svg>';

  const rail = document.createElement('nav');
  rail.className = 'milko-outline';
  rail.hidden = true;
  rail.setAttribute('aria-label', 'Document outline');
  rail.innerHTML = `
    <div class="milko-outline-header">Outline</div>
    <div class="milko-outline-items"></div>
    <div class="milko-outline-empty" hidden>No headings</div>
  `;

  const itemsEl = rail.querySelector<HTMLDivElement>('.milko-outline-items')!;
  const emptyEl = rail.querySelector<HTMLDivElement>('.milko-outline-empty')!;

  function collectHeadings(doc: ProseMirrorNode): HeadingEntry[] {
    const found: HeadingEntry[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name === 'heading') {
        found.push({
          pos,
          level: Number(node.attrs.level ?? 1),
          text: node.textContent.trim(),
        });
      }
    });
    return found;
  }

  function domFor(entry: HeadingEntry): HTMLElement | undefined {
    const view = host.getView();
    if (!view) {
      return undefined;
    }
    const dom = view.nodeDOM(entry.pos);
    return dom instanceof HTMLElement ? dom : undefined;
  }

  function setActive(index: number) {
    if (index === activeIndex) {
      return;
    }
    activeIndex = index;
    for (let i = 0; i < itemsEl.children.length; i++) {
      const item = itemsEl.children[i];
      const active = i === index;
      item.classList.toggle('milko-outline-active', active);
      if (active) {
        item.setAttribute('aria-current', 'true');
        // Keep the highlighted entry visible inside the rail without scrolling the page.
        item.scrollIntoView?.({ block: 'nearest' });
      } else {
        item.removeAttribute('aria-current');
      }
    }
  }

  /** Picks the last heading above the spy line, or the first heading before any has passed it. */
  function updateActiveFromViewport() {
    if (disposed) return;
    spyScheduled = false;
    let next = -1;
    if (open && entries.length > 0) {
      next = 0;
      for (let i = 0; i < entries.length; i++) {
        const dom = domFor(entries[i]);
        if (!dom) {
          break;
        }
        if (dom.getBoundingClientRect().top <= SPY_LINE_PX) {
          next = i;
        } else {
          break;
        }
      }
    }
    setActive(next);
  }

  function scheduleSpy() {
    if (!open || spyScheduled) {
      return;
    }
    spyScheduled = true;
    requestAnimationFrame(updateActiveFromViewport);
  }

  function renderItems() {
    activeIndex = -1;
    const fragment = document.createDocumentFragment();
    entries.forEach((entry, index) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'milko-outline-item';
      item.textContent = entry.text || '(untitled)';
      item.title = entry.text;
      // Inline style rather than per-level classes: levels are unbounded in the schema.
      item.style.paddingLeft = `${8 + Math.min(entry.level - 1, MAX_INDENT_STEPS) * 12}px`;
      item.addEventListener('click', () => {
        const current = entries[index];
        if (current) navigate(current);
      });
      fragment.append(item);
    });
    itemsEl.replaceChildren(fragment);
    emptyEl.hidden = entries.length > 0;
  }

  function navigate(entry: HeadingEntry) {
    const view = host.getView();
    if (!view) {
      return;
    }
    const position = Math.min(entry.pos + 1, view.state.doc.content.size);
    view.dispatch(
      view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(position), 1))
    );
    // Scroll the heading itself rather than using tr.scrollIntoView(): block-start alignment
    // lands the heading below the toggle button and above the spy line.
    domFor(entry)?.scrollIntoView?.({ block: 'start' });
    view.focus();
    updateActiveFromViewport();
  }

  function setOpen(value: boolean) {
    open = value;
    rail.hidden = !value;
    button.setAttribute('aria-expanded', String(value));
    document.body.classList.toggle('milko-outline-open', value);
    if (!value) {
      host.getView()?.focus();
    } else {
      updateActiveFromViewport();
    }
  }

  button.addEventListener('click', () => setOpen(!open));

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        setOpen(!open);
        return;
      }
      if (event.key === 'Escape' && open && rail.contains(document.activeElement)) {
        event.preventDefault();
        setOpen(false);
      }
    },
    { capture: true, signal: events.signal }
  );

  // Scroll events do not bubble, but capture on window sees every scroller, including nested
  // CodeMirror blocks whose scrolling can move headings underneath the spy line.
  window.addEventListener('scroll', scheduleSpy, {
    capture: true,
    passive: true,
    signal: events.signal,
  });

  const header = document.querySelector<HTMLElement>('.app-header');
  (header ?? document.body).prepend(button);
  document.body.append(rail);
  // The tool buttons can wrap in narrow panes. Keep heading jumps and the
  // outline below the actual header, including after a resize.
  const updateHeight = () => {
    if (header) {
      document.documentElement.style.setProperty(
        '--milko-header-height',
        `${header.getBoundingClientRect().height}px`
      );
    }
  };
  const observer = header ? new ResizeObserver(updateHeight) : null;
  if (header) {
    updateHeight();
    observer?.observe(header);
  }

  const style = document.createElement('style');
  style.textContent = `
    .milko-outline-toggle {
      flex: none;
      margin: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--background);
      color: var(--foreground);
      cursor: pointer;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15);
    }

    .milko-outline-toggle:hover {
      border-color: var(--crepe-color-primary, #3574f0);
    }

    .milko-outline {
      position: fixed;
      top: var(--milko-header-height, 0px);
      bottom: 0;
      left: 0;
      z-index: 100;
      width: 232px;
      box-sizing: border-box;
      overflow-y: auto;
      padding: 10px 10px 16px;
      border-right: 1px solid var(--border);
      background: var(--background);
      color: var(--foreground);
      font-family: system-ui, sans-serif;
      font-size: 13px;
    }

    /* Push the content instead of covering it, so writing continues beside the rail. */
    body.milko-outline-open #app {
      padding-left: 256px;
    }

    #app {
      transition: padding-left 0.18s ease;
    }

    .milko-outline-header {
      margin-bottom: 6px;
      color: var(--crepe-color-on-surface-variant, var(--foreground));
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    .milko-outline-item {
      display: block;
      width: 100%;
      box-sizing: border-box;
      padding: 4px 8px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      cursor: pointer;
    }

    .milko-outline-item:hover {
      background: color-mix(in srgb, var(--crepe-color-primary, #3574f0) 10%, transparent);
    }

    .milko-outline-item.milko-outline-active {
      background: color-mix(in srgb, var(--crepe-color-primary, #3574f0) 16%, transparent);
      color: var(--crepe-color-on-surface, var(--foreground));
      font-weight: 600;
    }

    .milko-outline-empty {
      padding: 4px 8px;
      opacity: 0.6;
    }
  `;
  document.head.append(style);

  return {
    setOpen,
    dispose() {
      disposed = true;
      events.abort();
      observer?.disconnect();
      document.documentElement.style.removeProperty('--milko-header-height');
      button.remove();
      rail.remove();
      style.remove();
      document.body.classList.remove('milko-outline-open');
    },
    refresh() {
      const view = host.getView();
      entries = view ? collectHeadings(view.state.doc) : [];
      const mark = entries.map((entry) => `${entry.level}:${entry.text}`).join('\n');
      if (mark !== fingerprint) {
        fingerprint = mark;
        renderItems();
      }
      scheduleSpy();
    },
  };
}

import { Quote } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { type ChatQuote } from './chatQuotes';
import {
  readChatQuoteSelection,
  sameQuoteRange,
  type ChatQuoteSelection,
} from './chatQuoteSelection';
import './chatQuote.css';

const SETTLE_MS = 150;
const GAP = 8;
const COMMENT_WIDTH = 320;
const HIGHLIGHT = 'clipo-chat-quote';

type QuoteEditor = {
  id: string;
  sessionKey: string;
  anchor?: HTMLElement;
  selection?: ChatQuoteSelection;
};

type SelectionOptions = {
  timeline: RefObject<HTMLElement | null>;
  sessionKey: string;
  enabled: boolean;
  quotes: readonly ChatQuote[];
  onAdd: (quote: ChatQuote) => void;
  onChange: (id: string, comment: string) => void;
  onSubmit?: (id: string, comment: string) => Promise<boolean>;
  submitLabel?: string;
  onFocusComposer?: () => void;
};

export function useChatQuoteSelection({
  timeline,
  sessionKey,
  enabled,
  quotes,
  onAdd,
  onChange,
  onSubmit,
  submitLabel,
  onFocusComposer,
}: SelectionOptions) {
  const [selection, setSelection] = useState<ChatQuoteSelection>();
  const [editor, setEditor] = useState<QuoteEditor>();
  const overlay = useRef<HTMLDivElement>(null);
  const dismissed = useRef<Range | undefined>(undefined);
  const activeEditor = enabled && editor?.sessionKey === sessionKey ? editor : undefined;
  const editedQuote = activeEditor && quotes.find((quote) => quote.id === activeEditor.id);

  useEffect(() => {
    dismissed.current = undefined;
    setSelection(undefined);
    setEditor(undefined);
  }, [enabled, sessionKey]);

  useEffect(() => {
    if (!enabled || editedQuote) return;
    let pressed = false;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let clear: ReturnType<typeof setTimeout> | undefined;

    const read = () => {
      const root = timeline.current;
      const current = window.getSelection();
      if (!root || !current || !current.rangeCount || current.isCollapsed) {
        dismissed.current = undefined;
        setSelection(undefined);
        return;
      }
      if (dismissed.current && sameQuoteRange(current.getRangeAt(0), dismissed.current)) return;
      dismissed.current = undefined;
      setSelection(readChatQuoteSelection(current, root));
    };

    const changed = () => {
      clearTimeout(settle);
      if (window.getSelection()?.isCollapsed !== false) read();
      else if (!pressed) settle = setTimeout(read, SETTLE_MS);
    };

    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || overlay.current?.contains(event.target as Node)) return;
      pressed = true;
      clearTimeout(settle);
      clearTimeout(clear);
      const current = window.getSelection();
      if (!current?.rangeCount || current.isCollapsed) {
        dismissed.current = undefined;
        return;
      }
      const previous = current.getRangeAt(0).cloneRange();
      const insideSelection = rectangles(previous).some(
        (rect) =>
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
      );
      if (event.shiftKey || insideSelection) return;
      // Non-selectable chrome can leave the selection intact after a click.
      clear = setTimeout(() => {
        if (current.rangeCount && sameQuoteRange(current.getRangeAt(0), previous)) {
          current.removeAllRanges();
        }
      });
    };

    const release = () => {
      if (!pressed) return;
      pressed = false;
      changed();
    };
    const pointerMove = (event: PointerEvent) => {
      if (!(event.buttons & 1)) release();
    };

    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const root = timeline.current;
      const active = document.activeElement;
      const box = overlay.current;
      if (event.key === 'Escape' && box?.getAttribute('role') === 'toolbar') {
        event.preventDefault();
        const current = window.getSelection();
        dismissed.current = current?.rangeCount ? current.getRangeAt(0).cloneRange() : undefined;
        clearTimeout(settle);
        setSelection(undefined);
        if (box.contains(active)) root?.focus({ preventScroll: true });
      }
      if (
        event.key === 'Tab' &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (active === root || active === document.body) &&
        box?.style.visibility !== 'hidden'
      ) {
        const action = box?.querySelector<HTMLButtonElement>('button:not(:disabled)');
        if (action) {
          event.preventDefault();
          action.focus();
        }
      }
    };

    document.addEventListener('selectionchange', changed);
    document.addEventListener('pointerdown', pointerDown);
    document.addEventListener('pointerup', release);
    document.addEventListener('pointercancel', release);
    document.addEventListener('pointermove', pointerMove, { passive: true });
    document.addEventListener('contextmenu', release);
    document.addEventListener('dragend', release);
    document.addEventListener('keydown', keydown);
    window.addEventListener('blur', release);
    return () => {
      clearTimeout(settle);
      clearTimeout(clear);
      document.removeEventListener('selectionchange', changed);
      document.removeEventListener('pointerdown', pointerDown);
      document.removeEventListener('pointerup', release);
      document.removeEventListener('pointercancel', release);
      document.removeEventListener('pointermove', pointerMove);
      document.removeEventListener('contextmenu', release);
      document.removeEventListener('dragend', release);
      document.removeEventListener('keydown', keydown);
      window.removeEventListener('blur', release);
    };
  }, [editedQuote, enabled, sessionKey, timeline]);

  const openComment = (id: string, anchor: HTMLElement) => {
    window.getSelection()?.removeAllRanges();
    setSelection(undefined);
    setEditor((current) =>
      current?.id === id && current.anchor === anchor ? undefined : { id, sessionKey, anchor }
    );
  };

  const add = (skipComment: boolean) => {
    if (!selection || selection.truncated) return;
    const quote = { id: window.crypto.randomUUID(), text: selection.text };
    window.getSelection()?.removeAllRanges();
    setSelection(undefined);
    onAdd(quote);
    if (skipComment) onFocusComposer?.();
    else setEditor({ id: quote.id, selection, sessionKey });
  };

  const closeEditor = (focus: boolean) => {
    setEditor(undefined);
    if (!focus) return;
    const card =
      activeEditor?.anchor ??
      Array.from(document.querySelectorAll<HTMLElement>('[data-chat-quote-id]')).find(
        (item) => item.dataset.chatQuoteId === activeEditor?.id
      );
    if (card?.isConnected) card.focus({ preventScroll: true });
    else onFocusComposer?.();
  };

  const overlayNode =
    enabled &&
    (activeEditor && editedQuote ? (
      <QuoteComment
        key={editedQuote.id}
        quote={editedQuote}
        editor={activeEditor}
        overlay={overlay}
        timeline={timeline}
        onClose={closeEditor}
        onSave={(comment) => {
          onChange(editedQuote.id, comment);
          closeEditor(true);
        }}
        onSubmit={onSubmit && ((comment) => onSubmit(editedQuote.id, comment))}
        submitLabel={submitLabel}
      />
    ) : selection ? (
      <SelectionToolbar selection={selection} overlay={overlay} timeline={timeline} onAdd={add} />
    ) : null);

  return { overlay: overlayNode ? createPortal(overlayNode, document.body) : null, openComment };
}

function SelectionToolbar({
  selection,
  overlay,
  timeline,
  onAdd,
}: {
  selection: ChatQuoteSelection;
  overlay: RefObject<HTMLDivElement | null>;
  timeline: RefObject<HTMLElement | null>;
  onAdd: (skipComment: boolean) => void;
}) {
  const { t } = useTranslation();
  useOverlayPosition(overlay, timeline, selection);
  return (
    <div
      ref={overlay}
      role="toolbar"
      aria-label={t('chat.quoteActions')}
      className="fixed z-50 flex items-center gap-1 rounded-lg border border-border bg-popover p-0.5 shadow-md"
      onMouseDown={(event) => event.preventDefault()}
    >
      {selection.truncated && (
        <span className="px-2 text-xs text-muted-foreground">{t('chat.quoteTooLong')}</span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={selection.truncated}
        title={t('chat.quoteShortcut')}
        onClick={(event) => onAdd(event.altKey)}
      >
        <Quote aria-hidden="true" />
        {t('chat.addQuote')}
      </Button>
    </div>
  );
}

function QuoteComment({
  quote,
  editor,
  overlay,
  timeline,
  onClose,
  onSave,
  onSubmit,
  submitLabel,
}: {
  quote: ChatQuote;
  editor: QuoteEditor;
  overlay: RefObject<HTMLDivElement | null>;
  timeline: RefObject<HTMLElement | null>;
  onClose: (focus: boolean) => void;
  onSave: (comment: string) => void;
  onSubmit?: (comment: string) => Promise<boolean>;
  submitLabel?: string;
}) {
  const { t } = useTranslation();
  const [comment, setComment] = useState(quote.comment ?? '');
  const input = useRef<HTMLTextAreaElement>(null);
  const [status, setStatus] = useState<'editing' | 'sending' | 'failed'>('editing');
  const sending = useRef(false);
  const mounted = useRef(false);
  useOverlayPosition(overlay, timeline, editor.selection, editor.anchor, true);

  useLayoutEffect(() => {
    mounted.current = true;
    const field = input.current;
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(field.value.length, field.value.length);
    const registry = window.CSS?.highlights;
    const pieces = editor.selection?.pieces;
    if (registry && window.Highlight && pieces)
      registry.set(HIGHLIGHT, new window.Highlight(...pieces));
    return () => {
      mounted.current = false;
      if (pieces) registry?.delete(HIGHLIGHT);
    };
  }, [editor.selection]);

  const unchanged = comment.trim() === (quote.comment ?? '').trim();
  useEffect(() => {
    if (!unchanged || status === 'sending') return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!overlay.current?.contains(target) && !editor.anchor?.contains(target)) onClose(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [editor.anchor, onClose, overlay, status, unchanged]);

  const submit = async () => {
    if (!onSubmit || sending.current) return;
    sending.current = true;
    setStatus('sending');
    const accepted = await Promise.resolve()
      .then(() => onSubmit(comment.trim()))
      .catch(() => false);
    if (!mounted.current) return;
    sending.current = false;
    if (accepted) onClose(false);
    else setStatus('failed');
  };

  return (
    <div
      ref={overlay}
      role="dialog"
      aria-label={t('chat.quoteComment')}
      className="fixed z-50 overflow-y-auto rounded-xl border border-border bg-popover p-2 shadow-lg"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (!sending.current) onClose(true);
        }
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!sending.current) onSave(comment.trim());
        }}
      >
        <blockquote
          dir="auto"
          className="mb-2 line-clamp-4 border-l-2 border-border px-2 text-xs wrap-break-word whitespace-pre-wrap text-muted-foreground"
        >
          {quote.text}
        </blockquote>
        <textarea
          ref={input}
          rows={2}
          dir="auto"
          aria-label={t('chat.quoteComment')}
          placeholder={t('chat.quoteCommentPlaceholder')}
          className="block min-h-12 w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
          value={comment}
          readOnly={status === 'sending'}
          onChange={(event) => {
            setComment(event.target.value);
            setStatus('editing');
          }}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              event.key !== 'Enter' ||
              event.shiftKey
            )
              return;
            event.preventDefault();
            if (event.metaKey || event.ctrlKey) void submit();
            else event.currentTarget.form?.requestSubmit();
          }}
        />
        {status === 'failed' && (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {t('chat.quoteSendFailed')}
          </p>
        )}
        <div className="mt-1.5 flex flex-wrap justify-end gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={status === 'sending'}
            onClick={() => onClose(true)}
          >
            {t('settings.cancel')}
          </Button>
          <Button type="submit" variant="secondary" size="sm" disabled={status === 'sending'}>
            {t(
              quote.comment
                ? 'chat.quoteSave'
                : comment.trim()
                  ? 'chat.quoteAddComment'
                  : 'chat.quoteDone'
            )}
          </Button>
          {onSubmit && (
            <Button
              type="button"
              size="sm"
              disabled={status === 'sending'}
              onClick={() => void submit()}
            >
              {submitLabel || t('chat.send')}
              <kbd aria-hidden="true" className="text-xs opacity-75">
                {/(Mac|iPhone|iPad)/i.test(navigator.platform) ? '⌘↵' : 'Ctrl ↵'}
              </kbd>
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}

function rectangles(range: Range): DOMRect[] {
  if (!range.startContainer.isConnected || !range.endContainer.isConnected) return [];
  return Array.from(range.getClientRects?.() ?? []).filter(
    (rect) => rect.width > 0 && rect.height > 0
  );
}

function useOverlayPosition(
  overlay: RefObject<HTMLDivElement | null>,
  timeline: RefObject<HTMLElement | null>,
  selection?: ChatQuoteSelection,
  anchor?: HTMLElement,
  comment = false
) {
  useLayoutEffect(() => {
    const element = overlay.current;
    if (!element) return;
    let frame = 0;
    const measure = () => {
      const root = timeline.current?.getBoundingClientRect();
      const bounds =
        root && !anchor
          ? {
              top: Math.max(root.top, 0),
              bottom: Math.min(root.bottom, window.innerHeight),
              left: Math.max(root.left, 0),
              right: Math.min(root.right, window.innerWidth),
            }
          : { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
      const availableWidth = bounds.right - bounds.left - GAP * 2;
      if (comment)
        element.style.width = `${Math.max(0, Math.min(COMMENT_WIDTH, availableWidth))}px`;
      element.style.maxHeight = `${Math.max(0, bounds.bottom - bounds.top - GAP * 2)}px`;
      const rects = selection?.pieces.flatMap(rectangles) ?? [];
      const anchorRect = anchor?.isConnected ? anchor.getBoundingClientRect() : undefined;
      const { width, height } = element.getBoundingClientRect();
      const pinned = Math.max(bounds.top + GAP, bounds.bottom - height - GAP);
      const visible = rects.filter((rect) => rect.bottom > bounds.top && rect.top < bounds.bottom);
      element.style.visibility = !comment && !visible.length ? 'hidden' : '';
      const dock = window.matchMedia?.('(hover: none)').matches;
      const first = rects[0];
      const last = rects[rects.length - 1];
      const top = anchorRect?.top ?? first?.top;
      const bottom = anchorRect?.bottom ?? last?.bottom;
      const above = top === undefined ? pinned : top - height - GAP;
      const below = bottom === undefined ? pinned : bottom + GAP;
      const fitsAbove = above >= bounds.top + GAP && above <= pinned;
      const fitsBelow = below <= pinned && below >= bounds.top + GAP;
      const preferAbove =
        !first || !last || last.bottom - first.top < first.height * 3.5 || selection?.backward;
      const aboveTop = fitsAbove ? above : undefined;
      const belowTop = fitsBelow ? below : undefined;
      const nearby = preferAbove ? (aboveTop ?? belowTop) : (belowTop ?? aboveTop);
      const desiredTop =
        (dock && !anchor) || (!visible.length && !anchor) ? pinned : (nearby ?? pinned);
      const center =
        dock && !anchor
          ? (bounds.left + bounds.right) / 2
          : visible.length
            ? (Math.min(...visible.map((rect) => rect.left)) +
                Math.max(...visible.map((rect) => rect.right))) /
              2
            : (bounds.left + bounds.right) / 2;
      const left = Math.min(
        Math.max(anchorRect?.left ?? center - width / 2, bounds.left + GAP),
        Math.max(bounds.left + GAP, bounds.right - width - GAP)
      );
      element.style.top = `${desiredTop}px`;
      element.style.left = `${left}px`;
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    measure();
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    const resize = window.ResizeObserver ? new ResizeObserver(schedule) : undefined;
    resize?.observe(element);
    if (timeline.current) resize?.observe(timeline.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', schedule, true);
      resize?.disconnect();
    };
  }, [anchor, comment, overlay, selection, timeline]);
}

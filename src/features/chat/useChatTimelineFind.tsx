import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { findChatTimelineRanges, moveChatTimelineFind } from './chatTimelineFind';
import './chatTimelineFind.css';

const ALL_MATCHES = 'clipo-chat-find-match';
const ACTIVE_MATCH = 'clipo-chat-find-current';

function clearHighlights() {
  window.CSS?.highlights?.delete(ALL_MATCHES);
  window.CSS?.highlights?.delete(ACTIVE_MATCH);
}

function showHighlights(ranges: readonly Range[], current: number) {
  const registry = window.CSS?.highlights;
  if (!registry || !window.Highlight) return;
  const other = new window.Highlight();
  ranges.forEach((range, index) => {
    if (index !== current) other.add(range);
  });
  registry.set(ALL_MATCHES, other);
  registry.set(
    ACTIVE_MATCH,
    ranges[current] ? new window.Highlight(ranges[current]) : new window.Highlight()
  );
}

function sameMatch(first: Range, second: Range) {
  return first.startContainer === second.startContainer && first.startOffset === second.startOffset;
}

type FindResults = { ranges: Range[]; index: number; query: string; sessionKey: string };

export function useChatTimelineFind({
  timeline,
  sessionKey,
  enabled,
  onReveal,
}: {
  timeline: RefObject<HTMLElement | null>;
  sessionKey: string;
  enabled: boolean;
  onReveal?: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [count, setCount] = useState(0);
  const [position, setPosition] = useState(0);
  const results = useRef<FindResults | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const onRevealRef = useRef(onReveal);
  const isOpen = open && enabled;
  const query = value.trim();

  useLayoutEffect(() => {
    onRevealRef.current = onReveal;
  }, [onReveal]);

  const reveal = useCallback(
    (range?: Range) => {
      const root = timeline.current;
      if (!range?.startContainer.isConnected || !root) return;
      const match = range.getBoundingClientRect?.();
      if (!match) return;
      const viewport = root.getBoundingClientRect();
      onRevealRef.current?.();
      root.scrollTop += match.top - viewport.top - (viewport.height - match.height) / 2;
    },
    [timeline]
  );

  useLayoutEffect(() => {
    if (!isOpen) return;
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [isOpen]);

  useLayoutEffect(() => {
    const root = timeline.current;
    if (!isOpen || !query || !root) {
      results.current = undefined;
      setCount(0);
      setPosition(0);
      clearHighlights();
      return;
    }

    let frame = 0;
    const synchronize = () => {
      const ranges = findChatTimelineRanges(root, query);
      const previous = results.current;
      const sameQuery =
        previous?.query.toLowerCase() === query.toLowerCase() && previous.sessionKey === sessionKey;
      const selected = sameQuery ? previous.ranges[previous.index] : undefined;
      const index = Math.max(
        0,
        selected ? ranges.findIndex((range) => sameMatch(range, selected)) : 0
      );
      results.current = { ranges, index, query, sessionKey };
      setCount(ranges.length);
      setPosition(ranges.length ? index + 1 : 0);
      showHighlights(ranges, index);
      if (!sameQuery || (!previous.ranges.length && ranges.length)) reveal(ranges[index]);
    };
    synchronize();
    const observer = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        synchronize();
      });
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['open', 'hidden', 'aria-hidden'],
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      clearHighlights();
    };
  }, [isOpen, query, reveal, sessionKey, timeline]);

  const openFind = useCallback(
    (trigger?: HTMLElement) => {
      if (!enabled) return;
      if (open) {
        input.current?.focus({ preventScroll: true });
        input.current?.select();
        return;
      }
      previousFocus.current =
        trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setOpen(true);
    },
    [enabled, open]
  );

  const close = () => {
    setOpen(false);
    setValue('');
    const target = previousFocus.current;
    previousFocus.current = null;
    if (target?.isConnected && target !== document.body) target.focus({ preventScroll: true });
    else timeline.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!enabled) return;
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== 'f' ||
        (event.target instanceof Element && event.target.closest('[role="dialog"]'))
      )
        return;
      event.preventDefault();
      openFind();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [enabled, openFind]);

  const move = (direction: -1 | 1) => {
    const current = results.current;
    if (!current?.ranges.length) return;
    const index = moveChatTimelineFind(current.index, current.ranges.length, direction);
    results.current = { ...current, index };
    setPosition(index + 1);
    showHighlights(current.ranges, index);
    reveal(current.ranges[index]);
  };

  const bar = isOpen ? (
    <div
      role="search"
      aria-label={t('chat.findInConversation')}
      className="flex h-8 w-64 min-w-0 shrink items-center gap-0.5 rounded-md border border-input bg-background px-1.5"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229)
          return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <Search aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <input
        ref={input}
        type="search"
        aria-label={t('chat.findInConversation')}
        placeholder={t('chat.findInConversation')}
        className="h-full min-w-0 flex-1 bg-transparent pl-1 text-xs outline-none [&::-webkit-search-cancel-button]:hidden"
        value={value}
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.keyCode === 229 ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey
          )
            return;
          if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            move(event.key === 'ArrowUp' || (event.key === 'Enter' && event.shiftKey) ? -1 : 1);
          }
        }}
      />
      {value && (
        <span role="status" className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
          {position}/{count}
        </span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={!count}
        aria-label={t('chat.findPreviousMatch')}
        title={t('chat.findPreviousMatch')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => move(-1)}
      >
        <ChevronUp aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={!count}
        aria-label={t('chat.findNextMatch')}
        title={t('chat.findNextMatch')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => move(1)}
      >
        <ChevronDown aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t('chat.findClose')}
        title={t('chat.findClose')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={close}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  ) : null;

  return { bar, openFind, isOpen };
}

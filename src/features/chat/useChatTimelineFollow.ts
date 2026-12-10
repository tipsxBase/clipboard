import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  type TouchEvent,
  type UIEvent,
  type WheelEvent,
} from 'react';
import {
  createFollowState,
  END_EPSILON,
  isFollowing,
  isTouchHeld,
  MIN_OVERFLOW,
  needsEndProbe,
  transitionFollow,
  ZOOM_SLACK,
  type FollowEvent,
} from './chatTimelineFollowMachine';

type ScrollEvent = Extract<FollowEvent, { type: 'scroll' }>;
type ScrollGeometry = Pick<ScrollEvent, 'scrollTop' | 'maxScroll'>;

const scrollSettleDelay = 150;

function maxScroll(element: HTMLElement) {
  return element.scrollHeight - element.clientHeight;
}

// OpenCode's zoom limit probe from packages/app/src/session/timeline/virtualizer.tsx.
function atReachableEnd(element: HTMLElement) {
  const top = element.scrollTop;
  const distance = maxScroll(element) - top;
  if (distance <= END_EPSILON) return true;
  if (distance > ZOOM_SLACK) return false;
  element.scrollTop = element.scrollHeight;
  if (element.scrollTop === top) return true;
  element.scrollTop = top;
  return false;
}

function nestedScrollport(root: HTMLElement, target: EventTarget | null) {
  for (
    let element = target instanceof Element ? target : null;
    element && element !== root && root.contains(element);
    element = element.parentElement
  ) {
    if (
      element instanceof HTMLElement &&
      maxScroll(element) > MIN_OVERFLOW &&
      /^(auto|scroll|overlay)$/.test(getComputedStyle(element).overflowY)
    )
      return element;
  }
}

// OpenCode's scroll-view keyboard steps applied to Clipo's native transcript element.
function scrollKey(event: KeyboardEvent<HTMLDivElement>, root: HTMLDivElement) {
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    (event.shiftKey && event.key !== ' ')
  )
    return;
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
    return;

  const page = ['PageUp', 'PageDown', ' '].includes(event.key);
  if (page && target?.closest('button, a[href], [role="button"]')) return;
  switch (event.key) {
    case 'Home':
      return 0;
    case 'End':
      return root.scrollHeight;
    case 'PageUp':
    case 'PageDown':
    case ' ':
      return (
        root.scrollTop + root.clientHeight * (event.key === 'PageUp' || event.shiftKey ? -0.8 : 0.8)
      );
    case 'ArrowUp':
      return root.scrollTop - 40;
    case 'ArrowDown':
      return root.scrollTop + 40;
  }
}

export function useChatTimelineFollow({
  transcript,
  content,
  sessionKey,
}: {
  transcript: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  sessionKey: string;
}) {
  const [showJump, setShowJump] = useState(false);
  const machine = useRef(createFollowState());
  const geometry = useRef<ScrollGeometry>({ scrollTop: 0, maxScroll: 0 });
  const nextAttempt = useRef(0);
  const returnFrame = useRef<number | undefined>(undefined);
  const settleTimer = useRef<number | undefined>(undefined);
  const releaseTouch = useRef<(() => void) | undefined>(undefined);

  const dispatch = useCallback((event: FollowEvent) => {
    const previous = machine.current;
    machine.current = transitionFollow(previous, event);
    return machine.current !== previous;
  }, []);

  const updateGeometry = useCallback(
    (root: HTMLDivElement) => {
      const previous = geometry.current;
      const current = { scrollTop: root.scrollTop, maxScroll: maxScroll(root) };
      geometry.current = current;
      dispatch({
        type: 'scroll',
        ...current,
        previousTop: previous.scrollTop,
        previousMaxScroll: previous.maxScroll,
      });
      setShowJump(
        !isFollowing(machine.current) &&
          current.maxScroll - current.scrollTop > Math.max(400, root.clientHeight)
      );
    },
    [dispatch]
  );

  const pin = useCallback((root: HTMLDivElement) => {
    if (!atReachableEnd(root)) root.scrollTop = root.scrollHeight;
    geometry.current = { scrollTop: root.scrollTop, maxScroll: maxScroll(root) };
    setShowJump(false);
  }, []);

  const settle = useCallback(
    (root: HTMLDivElement) => {
      window.clearTimeout(settleTimer.current);
      settleTimer.current = undefined;
      dispatch({
        type: 'scroll.settled',
        atReachableEnd: needsEndProbe(machine.current) && atReachableEnd(root),
      });
      if (isFollowing(machine.current)) setShowJump(false);
    },
    [dispatch]
  );

  const detach = useCallback(() => {
    dispatch({ type: 'detach' });
  }, [dispatch]);

  const jump = useCallback(() => {
    const attempt = ++nextAttempt.current;
    dispatch({ type: 'return.start', attempt });
    setShowJump(false);
    if (returnFrame.current !== undefined) cancelAnimationFrame(returnFrame.current);
    returnFrame.current = requestAnimationFrame(() => {
      returnFrame.current = undefined;
      if (dispatch({ type: 'return.run', attempt }) && transcript.current) pin(transcript.current);
    });
  }, [dispatch, pin, transcript]);

  useLayoutEffect(() => {
    const root = transcript.current;
    if (!root) return;
    machine.current = createFollowState();
    geometry.current = { scrollTop: 0, maxScroll: 0 };
    pin(root);

    const resized = () => {
      if (machine.current.type === 'following') pin(root);
      else updateGeometry(root);
    };
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(resized);
    observer?.observe(root);
    if (content.current) observer?.observe(content.current);

    const releasePointer = () => dispatch({ type: 'pointer.up' });
    const loseContact = () => {
      releaseTouch.current?.();
      dispatch({ type: 'contact.lost' });
      settle(root);
    };
    const loseHiddenContact = () => {
      if (document.visibilityState === 'hidden') loseContact();
    };
    const onScrollEnd = () => settle(root);
    window.addEventListener('pointerup', releasePointer);
    window.addEventListener('pointercancel', releasePointer);
    window.addEventListener('blur', loseContact);
    document.addEventListener('visibilitychange', loseHiddenContact);
    root.addEventListener('scrollend', onScrollEnd);
    return () => {
      observer?.disconnect();
      releaseTouch.current?.();
      window.clearTimeout(settleTimer.current);
      settleTimer.current = undefined;
      if (returnFrame.current !== undefined) cancelAnimationFrame(returnFrame.current);
      returnFrame.current = undefined;
      window.removeEventListener('pointerup', releasePointer);
      window.removeEventListener('pointercancel', releasePointer);
      window.removeEventListener('blur', loseContact);
      document.removeEventListener('visibilitychange', loseHiddenContact);
      root.removeEventListener('scrollend', onScrollEnd);
    };
  }, [content, dispatch, pin, sessionKey, settle, transcript, updateGeometry]);

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const root = event.currentTarget;
    // A native scroll event can report the new range before ResizeObserver delivers it.
    if (machine.current.type === 'following' && maxScroll(root) !== geometry.current.maxScroll)
      pin(root);
    else updateGeometry(root);
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => settle(root), scrollSettleDelay);
  };

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.deltaY >= 0) return;
    dispatch({
      type: 'scroll.intent',
      upward: true,
      overflow: maxScroll(event.currentTarget) > MIN_OVERFLOW,
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const root = event.currentTarget;
    const next = scrollKey(event, root);
    if (next === undefined) return;
    const upward = next < root.scrollTop;
    const nested = nestedScrollport(root, event.target);
    if (nested && (upward ? nested.scrollTop > 0 : nested.scrollTop < maxScroll(nested))) return;
    const overflow = maxScroll(root) > MIN_OVERFLOW;
    if (!overflow) return;
    event.preventDefault();
    dispatch({ type: 'scroll.intent', upward, overflow });
    root.scrollTop = next;
    updateGeometry(root);
  };

  const onPointerDownCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 2 && event.pointerType !== 'touch') dispatch({ type: 'pointer.down' });
  };

  const onTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    if (!touch) return;
    releaseTouch.current?.();
    const root = event.currentTarget;
    const target = event.target;
    let previousY = touch.clientY;
    dispatch({ type: 'touch.start', nested: Boolean(nestedScrollport(root, target)) });

    // The original target may be replaced by a streaming render while native touch still owns it.
    const move = (native: Event) => {
      const currentY = (native as globalThis.TouchEvent).touches[0]?.clientY;
      if (currentY === undefined || !isTouchHeld(machine.current)) return;
      if (currentY > previousY)
        dispatch({ type: 'touch.drag', overflow: maxScroll(root) > MIN_OVERFLOW });
      previousY = currentY;
    };
    const release = () => {
      target.removeEventListener('touchmove', move);
      target.removeEventListener('touchend', end);
      target.removeEventListener('touchcancel', end);
      releaseTouch.current = undefined;
    };
    const end = () => {
      release();
      const scrolling = settleTimer.current !== undefined;
      dispatch({ type: 'touch.end', scrolling });
      if (!scrolling) settle(root);
    };
    releaseTouch.current = release;
    target.addEventListener('touchmove', move, { passive: true });
    target.addEventListener('touchend', end, { passive: true });
    target.addEventListener('touchcancel', end, { passive: true });
  };

  return {
    showJump,
    detach,
    jump,
    handlers: { onScroll, onWheel, onKeyDown, onPointerDownCapture, onTouchStart },
  };
}

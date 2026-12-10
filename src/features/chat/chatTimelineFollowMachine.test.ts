import { expect, it } from 'vitest';
import {
  createFollowState,
  isFollowing,
  needsEndProbe,
  transitionFollow,
  type FollowEvent,
} from './chatTimelineFollowMachine';

function run(...events: FollowEvent[]) {
  return events.reduce(transitionFollow, createFollowState());
}

const onePixelUp = {
  type: 'scroll',
  previousTop: 880,
  previousMaxScroll: 880,
  scrollTop: 879,
  maxScroll: 880,
} as const;

it('distinguishes an upward pointer drag from the same change in layout geometry', () => {
  expect(isFollowing(run(onePixelUp))).toBe(true);
  expect(isFollowing(run({ type: 'pointer.down' }, onePixelUp))).toBe(false);
});

it('keeps the view detached near the end until it reaches the browser’s scroll limit', () => {
  const state = run(
    { type: 'scroll.intent', upward: true, overflow: true },
    { ...onePixelUp, previousTop: 800 }
  );
  expect(needsEndProbe(state)).toBe(true);
  expect(
    isFollowing(transitionFollow(state, { type: 'scroll.settled', atReachableEnd: false }))
  ).toBe(false);
  expect(
    isFollowing(transitionFollow(state, { type: 'scroll.settled', atReachableEnd: true }))
  ).toBe(true);
});

it('lets upward intent cancel a queued return', () => {
  expect(
    isFollowing(
      run(
        { type: 'return.start', attempt: 1 },
        { type: 'scroll.intent', upward: true, overflow: true },
        { type: 'return.run', attempt: 1 }
      )
    )
  ).toBe(false);
});

import { expect, it } from 'vitest';
import type { ChatSession } from '@/hooks/useAiChat';
import { groupChatSessions, searchChatSessions } from './chatSessionGroups';

it('sorts pinned and recent sessions, and keeps archived results searchable on their own', () => {
  const now = new Date(2026, 11, 6, 15);
  const stamp = (day: number) => new Date(2026, 11, day, 12).getTime();
  const sessions: ChatSession[] = [
    { id: 'old', title: 'Travel Plan', time: { created: stamp(1) } },
    { id: 'new', title: 'Trip expenses', time: { updated: stamp(6) } },
    {
      id: 'pinned',
      title: 'Hotel notes',
      metadata: { clipoPinnedAt: stamp(3) },
      time: { updated: stamp(1) },
    },
    {
      id: 'archived',
      title: 'Archived travel',
      metadata: { clipoPinnedAt: stamp(5) },
      time: { archived: stamp(6) },
    },
    { id: 'yesterday', title: 'Train', time: { updated: stamp(5) } },
  ];
  const grouped = groupChatSessions(sessions, false, now);
  expect(grouped.map(({ key, items }) => [key, items.map(({ id }) => id)])).toEqual([
    ['pinned', ['pinned']],
    ['today', ['new']],
    ['yesterday', ['yesterday']],
    ['pastWeek', ['old']],
  ]);
  expect(groupChatSessions(sessions, true, now)[0].items.map(({ id }) => id)).toEqual(['archived']);
  expect(searchChatSessions(sessions, '  ＴＲＡＶＥＬ  ', 'New chat').map(({ id }) => id)).toEqual([
    'old',
    'archived',
  ]);
  expect(searchChatSessions(sessions, 'notes hotel', 'New chat').map(({ id }) => id)).toEqual([
    'pinned',
  ]);
});

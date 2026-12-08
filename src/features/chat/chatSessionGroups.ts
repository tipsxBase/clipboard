import type { ChatSession } from '@/hooks/useAiChat';

type GroupKey = 'pinned' | 'today' | 'yesterday' | 'pastWeek' | 'earlier' | 'archived';
interface SessionGroup {
  key: GroupKey;
  items: ChatSession[];
}

const activity = (session: ChatSession) => session.time?.updated ?? session.time?.created ?? 0;

export function groupChatSessions(
  sessions: ChatSession[],
  archived: boolean,
  now = new Date()
): SessionGroup[] {
  const matches = sessions
    .filter((session) => Boolean(session.time?.archived) === archived)
    .sort(
      (a, b) =>
        (archived ? (b.time?.archived ?? 0) - (a.time?.archived ?? 0) : 0) ||
        activity(b) - activity(a)
    );
  if (!matches.length) return [];
  if (archived) return [{ key: 'archived', items: matches }];

  const day = (offset: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset).getTime();
  const today = day(0);
  const yesterday = day(1);
  const week = day(6);
  const groups: SessionGroup[] = [
    { key: 'pinned', items: [] },
    { key: 'today', items: [] },
    { key: 'yesterday', items: [] },
    { key: 'pastWeek', items: [] },
    { key: 'earlier', items: [] },
  ];
  for (const session of matches) {
    const time = activity(session);
    const index = session.metadata?.clipoPinnedAt
      ? 0
      : time >= today
        ? 1
        : time >= yesterday
          ? 2
          : time >= week
            ? 3
            : 4;
    groups[index].items.push(session);
  }
  groups[0].items.sort(
    (a, b) => (b.metadata?.clipoPinnedAt ?? 0) - (a.metadata?.clipoPinnedAt ?? 0)
  );
  return groups.filter((group) => group.items.length > 0);
}

const normalizeTitle = (text: string) =>
  text.normalize('NFKC').toLocaleLowerCase().trim().replace(/\s+/gu, ' ');

export function searchChatSessions(sessions: ChatSession[], query: string, fallbackTitle: string) {
  const phrase = normalizeTitle(query);
  const words = phrase.split(' ');
  const results = sessions.flatMap((session) => {
    const title = normalizeTitle(session.title || fallbackTitle);
    if (phrase && !words.every((word) => title.includes(word))) return [];
    const rank = !phrase
      ? 0
      : title === phrase
        ? 3
        : title.startsWith(phrase)
          ? 2
          : title.includes(phrase)
            ? 1
            : 0;
    return [{ session, rank }];
  });
  results.sort((a, b) => b.rank - a.rank || activity(b.session) - activity(a.session));
  return (phrase ? results : results.slice(0, 8)).map(({ session }) => session);
}

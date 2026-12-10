import { parseSourceId, type ChatSource } from './chatSources';

export interface ChatMention {
  id: number;
  title: string;
}

const mentionPattern = /@\[((?:\\[\\[\]]|[^\\\]\r\n])+)\]\(\/knowledge\?source=([1-9]\d*)\)/gu;

export function encodeChatMention({ id, title }: ChatMention) {
  const label = title.replace(/[\p{Cc}]/gu, ' ').trim() || String(id);
  return `@[${label.replace(/[\\[\]]/gu, '\\$&')}](/knowledge?source=${id})`;
}

export function splitChatMentions(text: string): (string | ChatMention)[] {
  const parts: (string | ChatMention)[] = [];
  let offset = 0;
  for (const match of text.matchAll(mentionPattern)) {
    const id = parseSourceId(match[2]);
    if (id === null) continue;
    const title = match[1].replace(/\\([\\[\]])/gu, '$1');
    if (match[0] !== encodeChatMention({ id, title })) continue;
    const start = match.index!;
    if (offset < start) parts.push(text.slice(offset, start));
    parts.push({ id, title });
    offset = start + match[0].length;
  }
  if (offset < text.length) parts.push(text.slice(offset));
  return parts;
}

export function chatMentionSources(text: string): ChatSource[] {
  return splitChatMentions(text).flatMap((part) =>
    typeof part === 'string' ? [] : [{ kind: 'knowledge', id: part.id }]
  );
}

export function withoutChatMentionSources(text: string, sources: readonly ChatSource[]) {
  const ids = new Set(chatMentionSources(text).map(({ id }) => id));
  return sources.filter((source) => source.kind !== 'knowledge' || !ids.has(source.id));
}

export function chatMentionLabel(text: string) {
  return splitChatMentions(text)
    .map((part) => (typeof part === 'string' ? part : `@${part.title}`))
    .join('');
}

export function maskChatMentions(text: string) {
  // Keep the encoded offsets without treating a previously inserted mention as an active search.
  return splitChatMentions(text)
    .map((part) =>
      typeof part === 'string' ? part : '\ufffc'.repeat(encodeChatMention(part).length)
    )
    .join('');
}

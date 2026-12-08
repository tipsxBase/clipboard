export interface ChatSource {
  kind: 'clipboard' | 'knowledge';
  id: number;
}

export interface StagedChatSource extends ChatSource {
  title?: string;
}

export const MAX_CHAT_SOURCES = 20;
const sourceSeparator = '\n\nClipo source references (read by ID):\n';

export function parseSourceId(value: string | null): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

export function chatSourceUrl({ kind, id }: ChatSource): string {
  return kind === 'clipboard' ? `/?clipboard=${id}` : `/knowledge?source=${id}`;
}

export function parseChatSourceUrl(value: string | undefined): ChatSource | null {
  const match = value?.match(/^(\/\?clipboard=|\/knowledge\?source=)([1-9]\d*)$/);
  if (!match) return null;
  const id = parseSourceId(match[2]);
  return id === null ? null : { kind: match[1] === '/?clipboard=' ? 'clipboard' : 'knowledge', id };
}

export function encodeChatSources(text: string, sources: readonly ChatSource[]): string {
  return sources.length ? text + sourceSeparator + sources.map(chatSourceUrl).join('\n') : text;
}

export function splitChatSources(input: string): { text: string; sources: ChatSource[] } {
  const separator = input.lastIndexOf(sourceSeparator);
  if (separator !== -1) {
    const refs = input.slice(separator + sourceSeparator.length).split('\n');
    if (refs.length <= MAX_CHAT_SOURCES) {
      const sources = refs.map(parseChatSourceUrl);
      if (sources.every((source) => source !== null)) {
        return { text: input.slice(0, separator), sources };
      }
    }
  }
  return { text: input, sources: [] };
}

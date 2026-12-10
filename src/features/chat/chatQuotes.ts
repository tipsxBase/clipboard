export interface ChatQuote {
  id: string;
  text: string;
  comment?: string;
}

// OpenCode Desktop v2.4.4 bounds the selected text to about 5,000 tokens.
export const MAX_CHAT_QUOTE_LENGTH = 20_000;

const quoteHeading = 'Clipo quoted conversation excerpts (JSON):\n';
const quoteSeparator = `\n\n${quoteHeading}`;

function isQuoteText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_CHAT_QUOTE_LENGTH && !!value.trim();
}

export function parseChatQuotes(value: unknown): ChatQuote[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  const quotes: ChatQuote[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, text, comment } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || !id || ids.has(id) || !isQuoteText(text)) continue;
    ids.add(id);
    quotes.push({ id, text, ...(typeof comment === 'string' && comment ? { comment } : {}) });
  }
  return quotes;
}

export function encodeChatQuotes(text: string, quotes: readonly ChatQuote[]): string {
  if (!quotes.length) return text;
  // Keep the excerpt and optional user comment distinct in the existing plain-text request.
  const excerpts = quotes.map(({ text: quote, comment }) => ({
    quote,
    comment: comment || undefined,
  }));
  return `${text ? text + quoteSeparator : quoteHeading}${JSON.stringify(excerpts)}`;
}

export function splitChatQuotes(input: string): { text: string; quotes: ChatQuote[] } {
  const separator = input.lastIndexOf(quoteSeparator);
  const start = separator === -1 && input.startsWith(quoteHeading) ? quoteHeading.length : -1;
  const offset = separator === -1 ? start : separator + quoteSeparator.length;
  const unchanged: { text: string; quotes: ChatQuote[] } = { text: input, quotes: [] };
  if (offset === -1) return unchanged;

  try {
    const entries: unknown = JSON.parse(input.slice(offset));
    if (!Array.isArray(entries) || !entries.length) return unchanged;
    const quotes: ChatQuote[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return unchanged;
      const { quote, comment } = entry as Record<string, unknown>;
      if (Object.keys(entry).some((key) => key !== 'quote' && key !== 'comment')) return unchanged;
      if (!isQuoteText(quote) || (comment !== undefined && typeof comment !== 'string')) {
        return unchanged;
      }
      quotes.push({
        id: `saved-${quotes.length}`,
        text: quote,
        ...(typeof comment === 'string' && comment ? { comment } : {}),
      });
    }
    return { text: separator === -1 ? '' : input.slice(0, separator), quotes };
  } catch {
    return unchanged;
  }
}

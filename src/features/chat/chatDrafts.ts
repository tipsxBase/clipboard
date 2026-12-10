import { parseChatQuotes, type ChatQuote } from './chatQuotes';

const storageKey = 'clipo-chat-drafts';
const quoteStorageKey = 'clipo-chat-quote-drafts';
const isDraftKey = (id: string) => id === '' || /^ses[\w-]+$/.test(id);

export function loadChatDrafts(): Record<string, string> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const drafts: unknown = JSON.parse(raw);
    if (!drafts || typeof drafts !== 'object' || Array.isArray(drafts)) return {};
    return Object.fromEntries(
      Object.entries(drafts).filter(([id, draft]) => isDraftKey(id) && typeof draft === 'string')
    );
  } catch {
    return {};
  }
}

export function loadChatQuoteDrafts(): Record<string, ChatQuote[]> {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(quoteStorageKey) ?? 'null');
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return Object.fromEntries(
      Object.entries(data).flatMap(([id, value]) => {
        const quotes = parseChatQuotes(value);
        return isDraftKey(id) && quotes.length ? [[id, quotes]] : [];
      })
    );
  } catch {
    return {};
  }
}

export function storeChatQuoteDrafts(drafts: Record<string, ChatQuote[]>) {
  try {
    const pending = Object.entries(drafts).filter(([, quotes]) => quotes.length);
    if (pending.length)
      localStorage.setItem(quoteStorageKey, JSON.stringify(Object.fromEntries(pending)));
    else localStorage.removeItem(quoteStorageKey);
  } catch {
    // Quotes remain in memory if WebView storage is unavailable.
  }
}

export function storeChatDrafts(drafts: Record<string, string>) {
  try {
    const pending = Object.entries(drafts).filter(([, draft]) => draft !== '');
    if (pending.length)
      localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(pending)));
    else localStorage.removeItem(storageKey);
  } catch {
    // The composer retains the in-memory draft if WebView storage is unavailable.
  }
}

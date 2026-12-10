import { Quote, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { ChatQuote } from '../chatQuotes';

export function ChatQuoteCards({
  quotes,
  onOpen,
  onRemove,
}: {
  quotes: readonly ChatQuote[];
  onOpen?: (id: string, anchor: HTMLElement) => void;
  onRemove?: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (!quotes.length) return null;

  return (
    <ul
      aria-label={t('chat.quotes')}
      className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto p-0.5"
    >
      {quotes.map((quote) => (
        <li
          key={quote.id}
          className="flex min-w-0 max-w-full items-center rounded-lg border border-border bg-muted/45 text-xs"
        >
          {onOpen ? (
            <button
              type="button"
              data-chat-quote-id={quote.id}
              aria-haspopup="dialog"
              aria-label={`${t('chat.quoteComment')} · ${quote.text}`}
              title={quote.comment ? `${quote.text}\n\n${quote.comment}` : quote.text}
              className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-ring"
              onClick={(event) => onOpen(quote.id, event.currentTarget)}
            >
              <Quote className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0">
                <span dir="auto" className="block max-w-64 truncate">
                  {quote.text}
                </span>
                {quote.comment && (
                  <span dir="auto" className="block max-w-64 truncate text-muted-foreground">
                    {quote.comment}
                  </span>
                )}
              </span>
            </button>
          ) : (
            <details className="min-w-0 max-w-full px-2 py-1.5">
              <summary className="cursor-pointer truncate" dir="auto" title={quote.text}>
                <Quote className="mx-1 inline size-3 text-muted-foreground" aria-hidden="true" />
                {quote.text}
              </summary>
              <blockquote
                dir="auto"
                className="mt-1 border-l-2 border-border pl-2 wrap-break-word whitespace-pre-wrap text-muted-foreground"
              >
                {quote.text}
              </blockquote>
              {quote.comment && (
                <p dir="auto" className="mt-1 wrap-break-word whitespace-pre-wrap">
                  {quote.comment}
                </p>
              )}
            </details>
          )}
          {onRemove && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="mr-0.5 shrink-0 text-muted-foreground"
              aria-label={t('chat.quoteRemove')}
              title={t('chat.quoteRemove')}
              onClick={() => onRemove(quote.id)}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

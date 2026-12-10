import { ListOrdered, Play, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { QueuedChatInput } from '@/hooks/useAiChat';
import { chatMentionLabel } from '../chatMentions';
import { splitChatSources } from '../chatSources';
import { splitChatQuotes } from '../chatQuotes';
import { restoreChatAttachments } from '../chatAttachments';
import { ChatAttachmentCards } from './ChatAttachmentCards';

export function ChatPendingQueue({
  items,
  streaming,
  busy,
  onContinue,
  onWithdraw,
}: {
  items: QueuedChatInput[];
  streaming: boolean;
  busy: boolean;
  onContinue: (input: QueuedChatInput) => void;
  onWithdraw: (input: QueuedChatInput) => void;
}) {
  const { t } = useTranslation();
  if (!items.length) return null;

  return (
    <section aria-label={t('chat.queueTitle')} className="shrink-0 px-3 pb-2 sm:px-6">
      <div className="mx-auto max-w-3xl rounded-xl border border-border/75 bg-muted/25">
        <div className="flex items-center justify-between gap-2 border-b border-border/70 px-2.5 py-1.5">
          <h2 className="flex items-center gap-1.5 text-xs font-medium">
            <ListOrdered className="size-3.5" aria-hidden="true" />
            {t('chat.queueTitle')}
          </h2>
          {!streaming && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => onContinue(items[0])}
            >
              <Play aria-hidden="true" />
              {t('chat.resumeQueue')}
            </Button>
          )}
        </div>
        <ul className="max-h-28 divide-y divide-border/60 overflow-y-auto px-2.5">
          {items.map((item) => {
            const { text, quotes } = splitChatQuotes(splitChatSources(item.text).text);
            const preview = chatMentionLabel(text) || quotes[0]?.text;
            const attachments = restoreChatAttachments(item.files, item.id);
            return (
              <li key={item.id} className="flex items-center gap-2 py-1 text-xs">
                <div className="min-w-0 flex-1">
                  {preview && (
                    <span className="block truncate" title={preview}>
                      {preview}
                    </span>
                  )}
                  <ChatAttachmentCards attachments={attachments} />
                </div>
                <span className="shrink-0 text-muted-foreground">
                  {t(item.delivery === 'steer' ? 'chat.steerWaiting' : 'chat.queued')}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  aria-label={t('chat.withdrawInput')}
                  title={t('chat.withdrawInput')}
                  onClick={() => onWithdraw(item)}
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

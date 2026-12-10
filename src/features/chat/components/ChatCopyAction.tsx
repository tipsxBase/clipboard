import { invoke } from '@tauri-apps/api/core';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

export const chatMessageActionClass =
  'inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-ring';

export function ChatCopyAction({ text, code = false }: { text: string; code?: boolean }) {
  const { t } = useTranslation();
  const [feedback, setFeedback] = useState<{ text: string; status: 'copied' | 'copyFailed' }>();
  const status = feedback?.text === text ? feedback.status : undefined;
  const label = t(code ? 'chat.copyCode' : 'chat.copyMessage');

  return (
    <div className="flex shrink-0 select-none items-center gap-1" data-chat-markdown-control="">
      <button
        type="button"
        aria-label={label}
        title={label}
        className={chatMessageActionClass}
        onClick={async () => {
          setFeedback(undefined);
          try {
            await invoke('copy_chat_text', { text });
            setFeedback({ text, status: 'copied' });
          } catch {
            setFeedback({ text, status: 'copyFailed' });
          }
        }}
      >
        {status === 'copied' ? (
          <Check className="size-3" aria-hidden="true" />
        ) : (
          <Copy className="size-3" aria-hidden="true" />
        )}
      </button>
      <span role="status" className="text-xs text-muted-foreground">
        {status && t(`chat.${status}`)}
      </span>
    </div>
  );
}

import { ArrowUp, CornerUpRight, ListPlus, Settings2, Square } from 'lucide-react';
import { useLayoutEffect, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

interface ChatComposerProps {
  input: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  error: string;
  busy: boolean;
  streaming: boolean;
  sendDisabled?: boolean;
  model?: string;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onSteer?: () => void;
  onOpenSettings?: () => void;
}

export function ChatComposer({
  input,
  draft,
  error,
  busy,
  streaming,
  sendDisabled,
  model,
  onDraftChange,
  onSend,
  onStop,
  onSteer,
  onOpenSettings,
}: ChatComposerProps) {
  const { t } = useTranslation();

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = '0px';
    field.style.height = `${field.scrollHeight}px`;
  }, [draft, input]);

  return (
    <div className="px-3 pt-1 pb-3 sm:px-6">
      <form
        className="mx-auto max-w-3xl"
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        {error && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="rounded-2xl border border-border bg-card p-2 shadow-sm transition-colors focus-within:border-[var(--accent-blue)]">
          <textarea
            ref={input}
            aria-label={t('chat.message')}
            placeholder={t('chat.placeholder')}
            value={draft}
            readOnly={busy}
            rows={1}
            className="block max-h-40 min-h-10 w-full resize-none bg-transparent px-2 py-2 text-sm leading-5 outline-none"
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                onSend();
              }
            }}
          />
          <div className="flex items-center justify-between gap-2 px-1">
            {onOpenSettings ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-w-0 justify-start gap-1.5 text-xs text-muted-foreground"
                title={model || t('chat.model')}
                aria-label={model ? `${t('chat.model')} · ${model}` : t('chat.model')}
                onClick={onOpenSettings}
              >
                <Settings2 aria-hidden="true" />
                <span className="truncate">{model || t('chat.model')}</span>
              </Button>
            ) : (
              <span />
            )}
            {streaming ? (
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="submit"
                  size="sm"
                  variant="ghost"
                  className="gap-1 px-2"
                  disabled={sendDisabled || !draft.trim()}
                  aria-label={t('chat.queue')}
                  title={t('chat.queue')}
                >
                  <ListPlus aria-hidden="true" />
                  <span className="hidden sm:inline">{t('chat.queue')}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="gap-1 px-2"
                  disabled={sendDisabled || !draft.trim()}
                  aria-label={t('chat.steer')}
                  title={t('chat.steerDescription')}
                  onClick={onSteer}
                >
                  <CornerUpRight aria-hidden="true" />
                  <span className="hidden sm:inline">{t('chat.steer')}</span>
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="rounded-xl"
                  onClick={onStop}
                >
                  <Square aria-hidden="true" />
                  {t('chat.stop')}
                </Button>
              </div>
            ) : (
              <Button
                type="submit"
                size="icon-sm"
                className="shrink-0 rounded-xl"
                title={t('chat.send')}
                aria-label={t('chat.send')}
                disabled={busy || sendDisabled || !draft.trim()}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}

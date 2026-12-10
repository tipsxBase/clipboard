import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import ReactMarkdown from 'react-markdown';

export interface ChatQuestionRequest {
  id: string;
  session_id: string;
  fields: {
    id: string;
    title: string;
    description: string;
    type: 'string' | 'multiselect';
    options: { value: string; label: string; description?: string }[];
    custom: boolean;
  }[];
}

export type ChatQuestionAnswer = Record<string, string[]>;

export function ChatQuestion({
  request,
  onReply,
}: {
  request: ChatQuestionRequest;
  onReply: (answer: ChatQuestionAnswer | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const name = useId();
  const form = useRef<HTMLFormElement>(null);
  const pending = useRef(false);
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState<ChatQuestionAnswer>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [minimized, setMinimized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = request.fields[step];

  useLayoutEffect(() => {
    if (minimized) return;
    form.current
      ?.querySelector<HTMLElement>('input:checked, input, textarea')
      ?.focus({ preventScroll: true });
  }, [minimized, step]);

  if (!field) return null;
  const multiple = field.type === 'multiselect';
  const last = step === request.fields.length - 1;
  const values = selected[field.id] ?? [];
  const answer = Object.fromEntries(
    request.fields.flatMap((question) => {
      const typed = custom[question.id]?.trim();
      const picks = selected[question.id] ?? [];
      const items =
        question.type === 'multiselect'
          ? [...new Set([...picks, ...(typed ? [typed] : [])])]
          : typed
            ? [typed]
            : picks;
      return items.length ? [[question.id, items]] : [];
    })
  );

  const pick = (value: string) => {
    if (multiple) {
      setSelected({
        ...selected,
        [field.id]: values.includes(value)
          ? values.filter((item) => item !== value)
          : [...values, value],
      });
    } else {
      setSelected({ ...selected, [field.id]: [value] });
      setCustom({ ...custom, [field.id]: '' });
    }
  };

  const submit = async (reply: ChatQuestionAnswer | null) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await onReply(reply);
    } catch (failure) {
      setError(String(failure));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="shrink-0 px-3 pb-3 sm:px-6">
      <form
        ref={form}
        aria-label={t('chat.question.label')}
        aria-busy={busy}
        className="mx-auto max-w-3xl space-y-3 rounded-2xl border bg-card p-3 shadow-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (!answer[field.id] || busy) return;
          if (last) void submit(answer);
          else setStep(step + 1);
        }}
        onKeyDown={(event) => {
          if (busy || event.nativeEvent.isComposing || event.keyCode === 229 || minimized) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            setMinimized(true);
          } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            form.current?.requestSubmit();
          } else if (
            !(event.target instanceof HTMLTextAreaElement) &&
            /^[1-9]$/.test(event.key) &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey
          ) {
            const option = field.options[Number(event.key) - 1];
            if (!option) return;
            event.preventDefault();
            pick(option.value);
          }
        }}
      >
        <header className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">{field.title || t('chat.question.label')}</h2>
            <div id={`${name}-prompt`} className="wrap-anywhere text-sm [&_code]:font-mono">
              <ReactMarkdown components={{ a: ({ children }) => <>{children}</> }}>
                {field.description}
              </ReactMarkdown>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setMinimized(!minimized)}
          >
            {t(minimized ? 'chat.question.restore' : 'chat.question.minimize')}
          </Button>
        </header>
        {!minimized && (
          <fieldset
            disabled={busy}
            aria-describedby={`${name}-prompt`}
            className="max-h-[min(16rem,40dvh)] space-y-1.5 overflow-y-auto"
          >
            <legend className="pb-1 text-xs text-muted-foreground">
              {t(multiple ? 'chat.question.multiple' : 'chat.question.single')}
            </legend>
            {field.options.map((option, index) => (
              <label
                key={option.value}
                className="flex cursor-pointer items-start gap-2 rounded-lg border border-transparent px-2 py-1.5 hover:bg-muted focus-within:border-ring has-checked:bg-muted"
              >
                <input
                  type={multiple ? 'checkbox' : 'radio'}
                  name={`${name}-${field.id}`}
                  className="mt-1"
                  checked={values.includes(option.value)}
                  onChange={() => pick(option.value)}
                />
                <span className="min-w-0 flex-1 wrap-anywhere text-sm">
                  {option.label}
                  {option.description && (
                    <span className="block text-xs text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </span>
                {index < 9 && (
                  <kbd aria-hidden="true" className="text-xs text-muted-foreground">
                    {index + 1}
                  </kbd>
                )}
              </label>
            ))}
            {field.custom && (
              <textarea
                aria-label={t('chat.question.custom')}
                placeholder={t('chat.question.custom')}
                value={custom[field.id] ?? ''}
                rows={2}
                className="block w-full resize-y rounded-lg border bg-background px-2.5 py-2 text-sm"
                onChange={(event) => {
                  setCustom({ ...custom, [field.id]: event.currentTarget.value });
                  if (!multiple) setSelected({ ...selected, [field.id]: [] });
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    event.preventDefault();
                    form.current?.requestSubmit();
                  }
                }}
              />
            )}
          </fieldset>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <footer className="flex flex-wrap items-center justify-end gap-2">
          {request.fields.length > 1 && (
            <span className="mr-auto text-xs text-muted-foreground">
              {step + 1} / {request.fields.length}
            </span>
          )}
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void submit(null)}>
            {t('chat.question.dismiss')}
          </Button>
          {step > 0 && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setStep(step - 1)}
            >
              {t('chat.question.back')}
            </Button>
          )}
          <Button type="submit" disabled={busy || !answer[field.id]}>
            {t(last ? 'chat.question.submit' : 'chat.question.next')}
          </Button>
        </footer>
      </form>
    </div>
  );
}

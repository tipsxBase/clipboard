import { invoke } from '@tauri-apps/api/core';
import { Bot, Check, Copy, LoaderCircle, Pencil, RotateCcw } from 'lucide-react';
import {
  isValidElement,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import { Link } from 'react-router-dom';
import { chatSourceUrl, parseChatSourceUrl, splitChatSources } from '../chatSources';
import remarkGfm from 'remark-gfm';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import type { AiMessage, MessageBlock } from '@/hooks/useAiChat';
import { CollapsibleBlock } from '@/features/knowledge/components/CollapsibleBlock';
import { ChatToolActivity } from './ChatToolActivity';

const messageActionClass =
  'inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-ring';

interface MessageEditor {
  value: string;
  disabled: boolean;
  error?: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}

function InlineMessageEditor({ editor, original }: { editor: MessageEditor; original: string }) {
  const { t } = useTranslation();
  const input = useRef<HTMLTextAreaElement>(null);
  const text = editor.value.trim();
  const canSave = !editor.disabled && Boolean(text) && text !== original.trim();

  useLayoutEffect(() => {
    const field = input.current;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }, []);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = '0px';
    field.style.height = `${field.scrollHeight}px`;
  }, [editor.value]);

  return (
    <form
      className="w-full max-w-[90%] space-y-2 rounded-2xl rounded-br-sm border border-border/75 bg-[var(--accent-blue-soft)] p-3 sm:max-w-[82%]"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) editor.onSave();
      }}
    >
      <textarea
        ref={input}
        aria-label={t('chat.editMessage')}
        rows={2}
        value={editor.value}
        readOnly={editor.disabled}
        className="block max-h-48 min-h-10 w-full resize-none bg-transparent px-1 text-sm leading-5 outline-none"
        onChange={(event) => editor.onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            editor.onCancel();
          } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {editor.error && (
        <p role="alert" className="text-xs text-destructive">
          {editor.error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button type="button" variant="outline" size="sm" onClick={editor.onCancel}>
          {t('settings.cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!canSave}>
          {t('chat.resendEdit')}
        </Button>
      </div>
      <p className="text-right text-xs text-muted-foreground">{t('chat.editDescription')}</p>
    </form>
  );
}

function CopyAction({ text, code = false }: { text: string; code?: boolean }) {
  const { t } = useTranslation();
  const [feedback, setFeedback] = useState<'copied' | 'copyFailed'>();
  const label = t(code ? 'chat.copyCode' : 'chat.copyMessage');

  return (
    <div className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        aria-label={label}
        title={label}
        className={messageActionClass}
        onClick={async () => {
          setFeedback(undefined);
          try {
            await invoke('copy_chat_text', { text });
            setFeedback('copied');
          } catch {
            setFeedback('copyFailed');
          }
        }}
      >
        {feedback === 'copied' ? (
          <Check className="size-3" aria-hidden="true" />
        ) : (
          <Copy className="size-3" aria-hidden="true" />
        )}
      </button>
      <span role="status" className="text-xs text-muted-foreground">
        {feedback && t(`chat.${feedback}`)}
      </span>
    </div>
  );
}

function CodeBlock({ children }: { children: ReactNode }) {
  const props = isValidElement<{ className?: string; children?: string }>(children)
    ? children.props
    : undefined;
  const language = props?.className
    ?.split(/\s+/)
    .find((name) => name.startsWith('language-'))
    ?.slice(9);
  const text = typeof props?.children === 'string' ? props.children : '';

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-border/80 bg-muted/45">
      <div className="flex min-h-9 items-center justify-between gap-2 border-b border-border/80 px-2.5">
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{language}</span>
        {text && <CopyAction text={text.replace(/\n$/, '')} code />}
      </div>
      <pre className="overflow-x-auto px-3 py-3 text-xs">{children}</pre>
    </div>
  );
}

const markdownComponents: ComponentProps<typeof ReactMarkdown>['components'] = {
  p: ({ children }) => <p className="mb-2 last:mb-0 wrap-break-word">{children}</p>,
  ul: ({ children }) => <ul className="list-disc list-inside mb-2 space-y-0.5 pl-1">{children}</ul>,
  ol: ({ children }) => (
    <ol className="list-decimal list-inside mb-2 space-y-0.5 pl-1">{children}</ol>
  ),
  li: ({ children }) => <li className="text-sm">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="line-through opacity-70">{children}</del>,
  table: ({ children }) => (
    <div className="overflow-x-auto my-2">
      <table className="w-full text-xs border-collapse border border-border/50">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-muted/60">{children}</thead>,
  tbody: ({ children }) => <tbody>{children}</tbody>,
  tr: ({ children }) => <tr className="border-b border-border/40 even:bg-muted/20">{children}</tr>,
  th: ({ children }) => (
    <th className="px-2 py-1 text-left font-semibold border border-border/40">{children}</th>
  ),
  td: ({ children }) => <td className="px-2 py-1 border border-border/40">{children}</td>,
  code: ({ className, children }) => <code className={cn('font-mono', className)}>{children}</code>,
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-current/30 pl-3 italic my-2">{children}</blockquote>
  ),
  h1: ({ children }) => <h1 className="text-base font-bold mb-2 mt-1">{children}</h1>,
  h2: ({ children }) => <h2 className="text-sm font-bold mb-1.5 mt-1">{children}</h2>,
  h3: ({ children }) => <h3 className="text-sm font-semibold mb-1 mt-1">{children}</h3>,
  a: ({ href, children }) =>
    parseChatSourceUrl(href) && href ? (
      <Link to={href} className="underline underline-offset-2">
        {children}
      </Link>
    ) : (
      <a
        href={href}
        className="underline underline-offset-2"
        target="_blank"
        rel="noopener noreferrer"
      >
        {children}
      </a>
    ),
  hr: () => <hr className="my-3 border-current/20" />,
};

function AssistantBlock({ block }: { block: Exclude<MessageBlock, { type: 'tool_use' }> }) {
  const { t } = useTranslation();

  if (block.type === 'thinking') {
    return (
      <CollapsibleBlock title={t('chat.reasoning')}>
        <p className="whitespace-pre-wrap wrap-break-word leading-relaxed text-muted-foreground">
          {block.content}
        </p>
      </CollapsibleBlock>
    );
  }
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
      {block.content}
    </ReactMarkdown>
  );
}

export function ChatMessageBubble({
  message,
  onEdit,
  onRetry,
  editor,
}: {
  message: AiMessage;
  onEdit?: () => void;
  onRetry?: () => void;
  editor?: MessageEditor;
}) {
  const { t } = useTranslation();
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const editing = Boolean(editor);
  const isUser = message.role === 'user';
  const blocks = message.blocks?.length ? message.blocks : undefined;

  useLayoutEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus({ preventScroll: true });
    wasEditing.current = editing;
  }, [editing]);

  if (isUser) {
    const { text, sources } = splitChatSources(message.content);
    return (
      <article aria-label={t('chat.you')} className="flex flex-col items-end gap-0.5">
        {editor ? (
          <InlineMessageEditor editor={editor} original={text} />
        ) : (
          <>
            <p className="max-w-[90%] rounded-2xl rounded-br-sm bg-[var(--accent-blue-soft)] px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word sm:max-w-[82%]">
              {text}
            </p>
            {sources.length > 0 && (
              <ul
                aria-label={t('chat.attachedSources')}
                className="flex max-w-full flex-wrap justify-end gap-1"
              >
                {sources.map((source) => (
                  <li key={chatSourceUrl(source)}>
                    <Link
                      to={chatSourceUrl(source)}
                      className="inline-block rounded bg-muted px-2 py-1 text-xs hover:underline"
                    >
                      {t(
                        source.kind === 'clipboard'
                          ? 'chat.clipboardSource'
                          : 'chat.knowledgeSource'
                      )}{' '}
                      #{source.id}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-0.5">
              {onEdit && (
                <button
                  ref={editButton}
                  type="button"
                  aria-label={t('chat.editLastInput')}
                  title={t('chat.editLastInput')}
                  className={messageActionClass}
                  onClick={onEdit}
                >
                  <Pencil className="size-3" aria-hidden="true" />
                </button>
              )}
              {onRetry && (
                <button
                  type="button"
                  aria-label={t('chat.retryLastInput')}
                  title={t('chat.retryLastInput')}
                  className={messageActionClass}
                  onClick={onRetry}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                </button>
              )}
              <CopyAction text={text} />
            </div>
          </>
        )}
      </article>
    );
  }

  const text = blocks
    ? blocks.flatMap((block) => (block.type === 'text' ? [block.content] : [])).join('\n\n')
    : message.content;
  const tools = blocks?.filter((block) => block.type === 'tool_use') ?? [];

  return (
    <article aria-label={t('chat.agent')} className="flex min-w-0 flex-col gap-2">
      <div
        aria-hidden="true"
        className="flex items-center gap-2 text-xs font-semibold text-foreground"
      >
        <div className="flex size-7 items-center justify-center rounded-lg bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]">
          <Bot className="size-4" />
        </div>
        {t('chat.agent')}
      </div>
      <div
        className={cn(
          'min-w-0 text-sm leading-[1.75] wrap-break-word [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5',
          message.isError && 'text-destructive'
        )}
      >
        {tools.length > 0 && (
          <ChatToolActivity tools={tools} streaming={Boolean(message.isStreaming)} />
        )}
        {blocks ? (
          blocks.map((block, index) =>
            block.type === 'tool_use' ? null : <AssistantBlock key={index} block={block} />
          )
        ) : (
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {message.content}
          </ReactMarkdown>
        )}
        {message.isStreaming && !tools.some((tool) => tool.status === 'running') && (
          <div role="status" className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            {t('chat.working')}
          </div>
        )}
      </div>
      {!message.isStreaming && Boolean(text.trim()) && <CopyAction text={text} />}
    </article>
  );
}

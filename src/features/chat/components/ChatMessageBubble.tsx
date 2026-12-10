import { Bot, LoaderCircle, Pencil, RotateCcw } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { chatMentionLabel, splitChatMentions, withoutChatMentionSources } from '../chatMentions';
import {
  insertComposerText,
  readComposerEditable,
  setComposerSelection,
  writeComposerEditable,
} from '../composerEditable';
import { chatSourceUrl, splitChatSources } from '../chatSources';
import { splitChatQuotes } from '../chatQuotes';
import { reasoningHeading } from '../chatReasoningHeading';
import { IDLE_TURN_PHASE, transitionTurnPhase, viewTurnPhase } from '../chatTurnPhase';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import type { AiMessage, ChatSession, MessageBlock, ToolActivityBlock } from '@/hooks/useAiChat';
import { CollapsibleBlock } from '@/features/knowledge/components/CollapsibleBlock';
import { ChatToolActivity } from './ChatToolActivity';

import { ChatCopyAction, chatMessageActionClass } from './ChatCopyAction';
import { ChatMarkdown } from './ChatMarkdown';
import { ChatQuoteCards } from './ChatQuoteCards';
import { ChatAttachmentCards } from './ChatAttachmentCards';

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
  const input = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const composing = useRef(false);
  const text = editor.value.trim();
  const canSave = !editor.disabled && Boolean(text) && text !== original.trim();

  useLayoutEffect(() => {
    const field = input.current;
    if (field && !composing.current) writeComposerEditable(field, editor.value);
  }, [editor.value]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    setComposerSelection(field, readComposerEditable(field).length);
  }, []);

  return (
    <form
      ref={form}
      className="w-full max-w-[90%] space-y-2 rounded-2xl rounded-br-sm border border-border/75 bg-[var(--accent-blue-soft)] p-3 sm:max-w-[82%]"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) editor.onSave();
      }}
    >
      <div
        ref={input}
        data-chat-inline-editor=""
        role="textbox"
        aria-label={t('chat.editMessage')}
        aria-multiline="true"
        aria-readonly={editor.disabled}
        contentEditable={!editor.disabled}
        className="block max-h-48 min-h-10 w-full overflow-y-auto bg-transparent px-1 text-sm leading-5 whitespace-pre-wrap wrap-anywhere outline-none [&_[data-chat-mention-id]]:rounded [&_[data-chat-mention-id]]:bg-background/70"
        style={{ unicodeBidi: 'plaintext' }}
        onInput={(event) => {
          if (!composing.current) editor.onChange(readComposerEditable(event.currentTarget));
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          editor.onChange(readComposerEditable(event.currentTarget));
        }}
        onPaste={(event) => {
          event.preventDefault();
          if (!editor.disabled) {
            insertComposerText(event.currentTarget, event.clipboardData.getData('text/plain'));
          }
        }}
        onKeyDown={(event) => {
          if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            editor.onCancel();
          } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            form.current?.requestSubmit();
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

type AssistantTextBlock = Exclude<MessageBlock, ToolActivityBlock>;
type TimelineBlock =
  | (AssistantTextBlock & { id: string })
  | {
      type: 'tools';
      tools: ToolActivityBlock[];
    };

function groupTimeline(blocks: MessageBlock[]): TimelineBlock[] {
  const timeline: TimelineBlock[] = [];
  for (const [index, block] of blocks.entries()) {
    if (block.type !== 'tool_use') {
      if (block.content.trim()) timeline.push({ ...block, id: String(index) });
      continue;
    }
    const previous = timeline[timeline.length - 1];
    if (previous?.type === 'tools') previous.tools.push(block);
    else timeline.push({ type: 'tools', tools: [block] });
  }
  return timeline;
}

function AssistantBlock({ block, live }: { block: AssistantTextBlock; live: boolean }) {
  const { t } = useTranslation();

  if (block.type === 'thinking') {
    const heading = live ? reasoningHeading(block.content) : undefined;
    return (
      <div data-chat-reasoning="" data-chat-find-skip="">
        <CollapsibleBlock
          title={
            <>
              {t(live ? 'chat.reasoningActive' : 'chat.reasoning')}
              {heading && <span className="group-aria-expanded:hidden"> · {heading}</span>}
            </>
          }
          className="w-fit max-w-full border-transparent"
          headerClassName={cn(
            'group rounded-md',
            live && 'ai-shimmer motion-reduce:after:animate-none'
          )}
        >
          <div className="min-w-0 leading-relaxed text-muted-foreground">
            <ChatMarkdown source={block.content} streaming={live} />
          </div>
        </CollapsibleBlock>
      </div>
    );
  }
  return <ChatMarkdown source={block.content} streaming={live} />;
}

export function ChatMessageBubble({
  message,
  onEdit,
  onRetry,
  onRevert,
  sessions,
  onOpenSession,
  editor,
}: {
  message: AiMessage;
  onEdit?: () => void;
  onRetry?: () => void;
  onRevert?: () => void;
  sessions?: readonly ChatSession[];
  onOpenSession?: (id: string) => void;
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
    const { text: withQuotes, sources } = splitChatSources(message.content);
    const { text, quotes } = splitChatQuotes(withQuotes);
    const attachedSources = withoutChatMentionSources(text, sources);
    return (
      <article aria-label={t('chat.you')} className="flex flex-col items-end gap-0.5">
        {editor ? (
          <InlineMessageEditor editor={editor} original={text} />
        ) : (
          <>
            {quotes.length > 0 && <ChatQuoteCards quotes={quotes} />}
            <ChatAttachmentCards attachments={message.attachments ?? []} />
            {text && (
              <p
                data-chat-find-text=""
                className="max-w-[90%] rounded-2xl rounded-br-sm bg-[var(--accent-blue-soft)] px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word sm:max-w-[82%]"
              >
                {splitChatMentions(text).map((part, index) =>
                  typeof part === 'string' ? (
                    <Fragment key={index}>
                      {part.split(/(@session:ses_[A-Za-z0-9_-]+)(?![\w/-])/g).map((chunk, i) => {
                        const id = chunk.startsWith('@session:') ? chunk.slice(9) : null;
                        const session = id && sessions?.find((item) => item.id === id);
                        return session && onOpenSession ? (
                          <button
                            key={i}
                            type="button"
                            className="inline rounded bg-background/70 px-1.5 font-medium underline-offset-2 hover:underline"
                            onClick={() => onOpenSession(session.id)}
                          >
                            {session.title || session.id}
                          </button>
                        ) : (
                          chunk
                        );
                      })}
                    </Fragment>
                  ) : (
                    <Link
                      key={index}
                      to={chatSourceUrl({ kind: 'knowledge', id: part.id })}
                      className="inline rounded bg-background/70 px-1.5 font-medium underline-offset-2 hover:underline"
                    >
                      @{part.title}
                    </Link>
                  )
                )}
              </p>
            )}
            {attachedSources.length > 0 && (
              <ul
                aria-label={t('chat.attachedSources')}
                className="flex max-w-full flex-wrap justify-end gap-1"
              >
                {attachedSources.map((source) => (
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
                  className={chatMessageActionClass}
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
                  className={chatMessageActionClass}
                  onClick={onRetry}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                </button>
              )}
              {onRevert && (
                <button
                  type="button"
                  aria-label={t('chat.revert')}
                  title={t('chat.revert')}
                  className={chatMessageActionClass}
                  onClick={onRevert}
                >
                  <RotateCcw className="size-3 -scale-x-100" aria-hidden="true" />
                </button>
              )}
              {Boolean(text.trim()) && <ChatCopyAction text={chatMentionLabel(text)} />}
            </div>
          </>
        )}
      </article>
    );
  }

  const text = blocks
    ? blocks.flatMap((block) => (block.type === 'text' ? [block.content] : [])).join('\n\n')
    : message.content;
  const timeline = blocks && groupTimeline(blocks);
  const last = timeline && timeline[timeline.length - 1];
  const active = Boolean(message.isStreaming);
  const phase = viewTurnPhase(
    transitionTurnPhase(IDLE_TURN_PHASE, {
      type: 'step',
      active,
      session: active ? 'busy' : 'idle',
      completed: !active,
      reasoning:
        last?.type === 'thinking'
          ? { ref: { messageID: message.id, partID: last.id }, placement: 'separate' }
          : undefined,
      error: !active && message.isError ? { interrupted: false, info: { text } } : undefined,
    })
  );
  const showWorking =
    phase.live &&
    ((!last && !text.trim()) ||
      (last?.type === 'tools' &&
        !blocks?.some((block) => block.type === 'tool_use' && block.status === 'running')));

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
          'min-w-0 text-sm leading-[1.75] wrap-break-word',
          message.isError && 'text-destructive'
        )}
      >
        {timeline ? (
          timeline.map((block) =>
            block.type === 'tools' ? (
              <ChatToolActivity
                key={block.tools[0].id}
                tools={block.tools}
                streaming={phase.live}
              />
            ) : (
              <AssistantBlock
                key={block.id}
                block={block}
                live={
                  block.type === 'thinking'
                    ? phase.separateThinkingRef?.partID === block.id
                    : phase.live && block === last
                }
              />
            )
          )
        ) : (
          <ChatMarkdown source={message.content} streaming={phase.live} />
        )}
        {showWorking && (
          <div role="status" className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            {t('chat.working')}
          </div>
        )}
      </div>
      {!phase.hideCopy && Boolean(text.trim()) && <ChatCopyAction text={text} />}
    </article>
  );
}

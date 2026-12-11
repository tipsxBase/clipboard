// Adapted from OpenCode v2.4.4 packages/app/src/composer/editor/editor.tsx.
// Copyright (c) 2025 opencode. See licenses/OpenCode-MIT.txt.
import { ArrowUp, CornerUpRight, ListPlus, Paperclip, Settings2, Square } from 'lucide-react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { allowedChatAttachmentTypes } from '../chatAttachments';
import { chatMentionLabel, encodeChatMention } from '../chatMentions';
import {
  getComposerSelection,
  insertComposerText,
  isEditorDomBlank,
  readComposerEditable,
  setComposerSelection,
  writeComposerEditable,
} from '../composerEditable';
import type { StagedChatSource } from '../chatSources';
import { useChatComposerMenu, type ChatComposerCommand } from '../useChatComposerMenu';
import {
  INITIAL_EDITOR_SYNC_STATE,
  INPUT_PARSED,
  INPUT_PARSED_BLANK,
  storeChanged,
  transitionEditorSync,
} from './vendor/opencode/composer-editor-sync';

interface ComposerEditorProps {
  input: RefObject<HTMLDivElement | null>;
  draft: string;
  hasContext?: boolean;
  contextCards?: ReactNode;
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
  onAttachFiles?: (files: File[]) => void;
  history?: readonly string[];
  sessionKey?: string;
  commands?: readonly ChatComposerCommand[];
  onInsertMention?: (source: StagedChatSource) => boolean;
}

type HistoryStep = { entries: string[]; index: number; original: string; cursor: number };

function recentPrompts(history: readonly string[]) {
  return history
    .filter((text, index) => text.trim() && text !== history[index - 1])
    .slice(-200)
    .reverse();
}

export function ComposerEditor({
  input,
  draft,
  hasContext,
  contextCards,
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
  onAttachFiles,
  history = [],
  sessionKey,
  commands = [],
  onInsertMention,
}: ComposerEditorProps) {
  const { t } = useTranslation();
  const picker = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const historyId = `${menuId}-history`;
  const historySearch = useRef<HTMLInputElement>(null);
  const historyPopover = useRef<HTMLDivElement>(null);
  const restoreHistoryFocus = useRef(false);
  const browsing = useRef<HistoryStep | undefined>(undefined);
  const composing = useRef(false);
  const sync = useRef(INITIAL_EDITOR_SYNC_STATE);
  const pasteFrame = useRef<number | undefined>(undefined);
  const activeSession = useRef(sessionKey);
  const pendingCaret = useRef<{ value: string; position: number } | undefined>(undefined);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [historyQuery, setHistoryQuery] = useState<string | null>(null);
  const [historyHighlight, setHistoryHighlight] = useState(0);
  const historyOpen = historyQuery !== null && !busy;
  const historyOptions = historyOpen
    ? recentPrompts(history).filter((text) =>
        chatMentionLabel(text).toLowerCase().includes(historyQuery.trim().toLowerCase())
      )
    : [];
  const historyIndex = Math.min(historyHighlight, Math.max(0, historyOptions.length - 1));
  const preview = historyOptions[historyIndex];
  const shownDraft = historyOpen ? (preview ?? draft) : draft;
  const { trigger, choices, status } = useChatComposerMenu(
    draft,
    caret,
    focused && !busy && !historyOpen && dismissed !== draft,
    commands
  );
  const menuOpen = Boolean(trigger && (choices.length || trigger.mode === 'mention'));
  const selectedIndex = Math.min(highlight, Math.max(0, choices.length - 1));
  const canSend = Boolean(draft.trim() || hasContext) && !sendDisabled;
  const submit = (alternate = false) => {
    if (busy || historyOpen || !canSend) return;
    browsing.current = undefined;
    if (alternate && streaming && onSteer) onSteer();
    else onSend();
  };

  // React's synthetic beforeinput doesn't reliably expose native inputType.
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const beforeInput = (event: InputEvent) => {
      if (
        event.inputType !== 'insertParagraph' ||
        event.isComposing ||
        composing.current ||
        typeof field.ownerDocument.execCommand !== 'function'
      )
        return;
      event.preventDefault();
      field.ownerDocument.execCommand('insertLineBreak');
    };
    field.addEventListener('beforeinput', beforeInput);
    return () => {
      field.removeEventListener('beforeinput', beforeInput);
      if (pasteFrame.current !== undefined) cancelAnimationFrame(pasteFrame.current);
    };
  }, [input]);

  useLayoutEffect(() => {
    browsing.current = undefined;
    restoreHistoryFocus.current = false;
    pendingCaret.current = undefined;
    setHistoryQuery(null);
    setDismissed(null);
  }, [sessionKey]);

  useLayoutEffect(() => {
    if (busy) {
      browsing.current = undefined;
      setHistoryQuery(null);
    }
  }, [busy]);

  useLayoutEffect(() => {
    if (historyOpen) historySearch.current?.focus({ preventScroll: true });
  }, [historyOpen]);

  const showHistoryText = (value: string, position: number) => {
    setDismissed(value);
    if (input.current && readComposerEditable(input.current) === value) {
      setComposerSelection(input.current, position);
      setCaret(position);
    } else pendingCaret.current = { value, position };
    onDraftChange(value);
  };

  const stepHistory = (field: HTMLDivElement, direction: -1 | 1) => {
    const valueBefore = readComposerEditable(field);
    const { start: cursor, end } = getComposerSelection(field);
    if (cursor !== end) return false;
    if (browsing.current?.entries[browsing.current.index] !== valueBefore)
      browsing.current = undefined;
    const current = browsing.current;
    // Desktop starts history on an empty prompt. While browsing, arrows at either end step through it.
    if (
      current
        ? cursor !== 0 && cursor !== valueBefore.length
        : direction === 1 || valueBefore.length !== 0
    )
      return false;
    if (direction === 1 && current?.index === 0) {
      browsing.current = undefined;
      showHistoryText(current.original, current.cursor);
      return true;
    }
    const entries = current?.entries ?? recentPrompts(history);
    const index = (current?.index ?? -1) - direction;
    const value = entries[index];
    if (value === undefined) return false;
    browsing.current = {
      entries,
      index,
      original: current?.original ?? valueBefore,
      cursor: current?.cursor ?? cursor,
    };
    showHistoryText(value, direction === -1 ? 0 : value.length);
    return true;
  };

  const closeHistory = (selection?: string) => {
    const value = selection ?? draft;
    restoreHistoryFocus.current = true;
    pendingCaret.current = { value, position: value.length };
    setHistoryQuery(null);
    if (selection !== undefined) {
      browsing.current = undefined;
      setDismissed(selection);
      onDraftChange(selection);
    }
  };

  useEffect(() => {
    if (!historyOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || historyPopover.current?.contains(event.target)) return;
      if (event.target === input.current && preview !== undefined) {
        browsing.current = undefined;
        setDismissed(preview);
        onDraftChange(preview);
      }
      setHistoryQuery(null);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [historyOpen, input, onDraftChange, preview]);

  const choose = (index: number) => {
    const choice = choices[index];
    if (!trigger || !choice) return;
    if (choice.kind === 'source' && !onInsertMention?.(choice.source)) return;
    const insertion =
      choice.kind === 'source'
        ? `${encodeChatMention({ id: choice.source.id, title: choice.label })} `
        : '';
    const next = draft.slice(0, trigger.start) + insertion + draft.slice(caret);
    browsing.current = undefined;
    setDismissed(next);
    setHighlight(0);
    if (choice.kind === 'command') {
      onDraftChange(next);
      choice.run();
    } else {
      input.current?.focus({ preventScroll: true });
      const position = trigger.start + insertion.length;
      pendingCaret.current = { value: next, position };
      onDraftChange(next);
    }
  };

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const switchedSession = activeSession.current !== sessionKey;
    if (switchedSession) {
      activeSession.current = sessionKey;
      composing.current = false;
      sync.current = INITIAL_EDITOR_SYNC_STATE;
      // A different draft must not inherit the previous draft’s local blank lines.
      field.replaceChildren();
    }
    if (composing.current) return;
    const pending = pendingCaret.current;
    const transition = transitionEditorSync(
      sync.current,
      storeChanged(
        readComposerEditable(field) === shownDraft,
        !shownDraft && isEditorDomBlank(field)
      )
    );
    sync.current = transition.state;
    if (transition.render) writeComposerEditable(field, shownDraft);
    if (!historyOpen && restoreHistoryFocus.current) {
      restoreHistoryFocus.current = false;
      field.focus({ preventScroll: true });
    }
    if (pending && pending.value === shownDraft) {
      pendingCaret.current = undefined;
      setComposerSelection(field, pending.position);
      setCaret(pending.position);
    }
  }, [shownDraft, input, historyOpen, sessionKey]);

  const updateFromEditor = (field: HTMLDivElement) => {
    const localBlank = Boolean(field.firstChild && isEditorDomBlank(field));
    const value = localBlank ? '' : readComposerEditable(field);
    sync.current = transitionEditorSync(
      sync.current,
      localBlank ? INPUT_PARSED_BLANK : INPUT_PARSED
    ).state;
    browsing.current = undefined;
    setCaret(localBlank ? 0 : getComposerSelection(field).start);
    setDismissed(null);
    setHighlight(0);
    onDraftChange(value);
  };

  return (
    <div className="px-3 pt-1 pb-3 sm:px-6">
      <form
        className="mx-auto max-w-3xl"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {error && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <div
          className="relative rounded-2xl border border-border bg-card p-2 shadow-sm transition-colors focus-within:border-[var(--accent-blue)]"
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect =
              !busy && event.dataTransfer.types.includes('Files') ? 'copy' : 'none';
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (!busy && event.dataTransfer.files.length)
              onAttachFiles?.(Array.from(event.dataTransfer.files));
          }}
        >
          {historyOpen && (
            <div
              ref={historyPopover}
              className="absolute inset-x-0 bottom-full z-20 mb-1 rounded-xl border bg-popover p-1 text-popover-foreground shadow-md"
            >
              <input
                ref={historySearch}
                type="search"
                aria-label={t('chat.promptHistory')}
                aria-controls={historyId}
                aria-activedescendant={
                  preview !== undefined ? `${historyId}-${historyIndex}` : undefined
                }
                autoComplete="off"
                placeholder={t('chat.searchPromptHistory')}
                className="mb-1 h-8 w-full rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={historyQuery}
                onChange={(event) => {
                  setHistoryQuery(event.currentTarget.value);
                  setHistoryHighlight(0);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    closeHistory();
                    return;
                  }
                  if (event.altKey || event.metaKey || event.ctrlKey) return;
                  if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
                    event.preventDefault();
                    if (preview !== undefined) closeHistory(preview);
                    return;
                  }
                  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                    event.preventDefault();
                    if (!historyOptions.length) return;
                    const direction = event.key === 'ArrowDown' ? 1 : -1;
                    const next =
                      (historyIndex + direction + historyOptions.length) % historyOptions.length;
                    setHistoryHighlight(next);
                    document
                      .getElementById(`${historyId}-${next}`)
                      ?.scrollIntoView?.({ block: 'nearest' });
                  }
                }}
              />
              <ul
                id={historyId}
                role="listbox"
                aria-label={t('chat.promptHistory')}
                className="max-h-56 overflow-y-auto"
              >
                {historyOptions.map((text, index) => (
                  <li
                    key={`${text}-${index}`}
                    id={`${historyId}-${index}`}
                    role="option"
                    aria-selected={index === historyIndex}
                    className="cursor-pointer truncate rounded-lg px-2.5 py-1.5 text-sm aria-selected:bg-accent aria-selected:text-accent-foreground"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setHistoryHighlight(index)}
                    onClick={() => closeHistory(text)}
                  >
                    {chatMentionLabel(text)}
                  </li>
                ))}
              </ul>
              {!historyOptions.length && (
                <p role="status" className="px-2 py-1.5 text-sm text-muted-foreground">
                  {t('chat.noPromptHistoryMatches')}
                </p>
              )}
            </div>
          )}
          {menuOpen && (
            <ul
              id={menuId}
              role="listbox"
              aria-label={t(
                trigger && trigger.mode === 'command' ? 'chat.commandMenu' : 'chat.mentionMenu'
              )}
              className="absolute inset-x-0 bottom-full z-20 mb-1 max-h-56 overflow-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-md"
            >
              {choices.map((choice, index) => (
                <li
                  key={choice.key}
                  id={`${menuId}-${index}`}
                  role="option"
                  aria-selected={index === selectedIndex}
                  className="cursor-pointer rounded-lg px-2.5 py-1.5 text-sm aria-selected:bg-accent aria-selected:text-accent-foreground"
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setHighlight(index)}
                  onClick={() => choose(index)}
                >
                  <div className="truncate">{choice.label}</div>
                  {choice.description && (
                    <div className="truncate text-xs text-muted-foreground">
                      {choice.description}
                    </div>
                  )}
                </li>
              ))}
              {!choices.length && status && (
                <li role="presentation" className="px-2.5 py-1.5 text-sm text-muted-foreground">
                  <span role="status">{t(`chat.${status}`)}</span>
                </li>
              )}
            </ul>
          )}
          {contextCards}
          <div
            ref={input}
            data-chat-editor=""
            data-empty={!shownDraft}
            data-placeholder={t('chat.placeholder')}
            role="textbox"
            aria-multiline="true"
            aria-readonly={busy || historyOpen}
            aria-label={t('chat.message')}
            aria-controls={menuOpen ? menuId : undefined}
            aria-activedescendant={
              menuOpen && choices.length ? `${menuId}-${selectedIndex}` : undefined
            }
            aria-autocomplete="list"
            aria-placeholder={t('chat.placeholder')}
            contentEditable={!busy && !historyOpen}
            dir="auto"
            tabIndex={0}
            spellCheck
            autoCapitalize="sentences"
            className="block max-h-40 min-h-10 w-full overflow-y-auto bg-transparent px-2 py-2 text-sm leading-5 whitespace-pre-wrap wrap-anywhere outline-none data-[empty=true]:before:pointer-events-none data-[empty=true]:before:absolute data-[empty=true]:before:text-muted-foreground data-[empty=true]:before:content-[attr(data-placeholder)] [&_[data-chat-mention-id]]:rounded [&_[data-chat-mention-id]]:bg-accent [&_[data-chat-mention-id]]:text-accent-foreground"
            style={{ unicodeBidi: 'plaintext' }}
            onInput={(event) => {
              if (!composing.current) updateFromEditor(event.currentTarget);
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(event) => {
              composing.current = false;
              updateFromEditor(event.currentTarget);
            }}
            onKeyUp={(event) => setCaret(getComposerSelection(event.currentTarget).start)}
            onPointerUp={(event) => setCaret(getComposerSelection(event.currentTarget).start)}
            onFocus={(event) => {
              setFocused(true);
              setCaret(getComposerSelection(event.currentTarget).start);
            }}
            onBlur={() => setFocused(false)}
            onPaste={(event) => {
              if (event.clipboardData.files.length && onAttachFiles) {
                event.preventDefault();
                if (!busy) onAttachFiles(Array.from(event.clipboardData.files));
                return;
              }
              const text = event.clipboardData.getData('text/plain');
              if (!text || busy || historyOpen) return;
              event.preventDefault();
              const field = event.currentTarget;
              if (!insertComposerText(field, text)) return;

              // Programmatic multiline insertion may leave the caret outside the scroll viewport.
              if (pasteFrame.current !== undefined) cancelAnimationFrame(pasteFrame.current);
              pasteFrame.current = requestAnimationFrame(() => {
                pasteFrame.current = undefined;
                const selection = field.ownerDocument.getSelection();
                if (
                  !selection?.isCollapsed ||
                  !selection.rangeCount ||
                  !field.contains(selection.anchorNode)
                )
                  return;
                const caret = selection.getRangeAt(0).getBoundingClientRect?.();
                if (!caret?.height) return;
                const bounds = field.getBoundingClientRect();
                if (caret.bottom > bounds.bottom - 8)
                  field.scrollTop += caret.bottom - bounds.bottom + 8;
                if (caret.top < bounds.top + 8) field.scrollTop += caret.top - bounds.top - 8;
              });
            }}
            onKeyDown={(event) => {
              if (
                busy ||
                composing.current ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              )
                return;
              const mod = event.metaKey || event.ctrlKey;
              const touch =
                !('__TAURI_INTERNALS__' in window) &&
                window.matchMedia?.('(hover: none) and (pointer: coarse)').matches;
              if (touch && event.key === 'Enter' && !mod) return;
              if (
                menuOpen &&
                choices.length &&
                (event.key === 'ArrowDown' || event.key === 'ArrowUp')
              ) {
                event.preventDefault();
                const direction = event.key === 'ArrowDown' ? 1 : -1;
                const next = (selectedIndex + direction + choices.length) % choices.length;
                setHighlight(next);
                document
                  .getElementById(`${menuId}-${next}`)
                  ?.scrollIntoView?.({ block: 'nearest' });
                return;
              }
              if (
                menuOpen &&
                !event.shiftKey &&
                (event.key === 'Enter' || (choices.length > 0 && event.key === 'Tab'))
              ) {
                event.preventDefault();
                choose(selectedIndex);
                return;
              }
              if (trigger && event.key === 'Escape') {
                event.preventDefault();
                setDismissed(draft);
                return;
              }
              if (
                !busy &&
                !trigger &&
                !event.altKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                (event.key === 'ArrowUp' || event.key === 'ArrowDown')
              ) {
                if (event.shiftKey) {
                  if (event.key === 'ArrowUp' && !draft && recentPrompts(history).length) {
                    event.preventDefault();
                    setHistoryHighlight(0);
                    setHistoryQuery('');
                  }
                } else if (stepHistory(event.currentTarget, event.key === 'ArrowUp' ? -1 : 1)) {
                  event.preventDefault();
                }
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                if (!event.repeat) submit(mod && !touch);
              }
            }}
          />
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex min-w-0 items-center gap-1">
              {onAttachFiles && (
                <>
                  <input
                    ref={picker}
                    type="file"
                    accept={allowedChatAttachmentTypes}
                    multiple
                    hidden
                    onChange={(event) => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      event.currentTarget.value = '';
                      if (files.length && !busy) onAttachFiles(files);
                      input.current?.focus();
                    }}
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('chat.attachFiles')}
                    title={t('chat.attachFiles')}
                    disabled={busy}
                    onClick={() => picker.current?.click()}
                  >
                    <Paperclip aria-hidden="true" />
                  </Button>
                </>
              )}
              {onOpenSettings && (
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
              )}
            </div>
            {streaming ? (
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="submit"
                  size="sm"
                  variant="ghost"
                  className="gap-1 px-2"
                  disabled={!canSend}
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
                  disabled={!canSend}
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
                disabled={busy || !canSend}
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

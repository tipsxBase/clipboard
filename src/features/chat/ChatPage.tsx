import { invoke } from '@tauri-apps/api/core';
import {
  ArrowDown,
  BookmarkPlus,
  Clipboard,
  FilePenLine,
  GitBranch,
  LoaderCircle,
  MoreHorizontal,
  Notebook,
  PanelLeftOpen,
  Search,
  SquarePen,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import type { WorkspaceOutletContext } from '@/components/root-layout/workspaceContext';
import {
  useAiChat,
  type AiMessage,
  type ChatDelivery,
  type ChatSession,
  type QueuedChatInput,
} from '@/hooks/useAiChat';
import { cn } from '@/lib/utils';
import type { KnowledgeGroup } from '@/types';
import { KnowledgeGroupPicker } from '@/features/knowledge/components/KnowledgeGroupPicker';
import { KnowledgeWriteApproval } from '@/features/knowledge/components/KnowledgeWriteApproval';
import { ChatComposer } from './components/ChatComposer';
import { ChatMessageBubble } from './components/ChatMessageBubble';
import { ChatPendingQueue } from './components/ChatPendingQueue';
import { ChatSearch } from './components/ChatSearch';
import { ChatSessionList, ChatSessionMenuItems } from './components/ChatSessionList';
import { chatSourceUrl, encodeChatSources, splitChatSources } from './chatSources';
import { useChatSources } from './useChatSources';

const suggestions = [
  { id: 'clipboard', icon: Clipboard },
  { id: 'notes', icon: Notebook },
  { id: 'organize', icon: FilePenLine },
] as const;

export function ChatPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<WorkspaceOutletContext>();
  const chat = useAiChat();
  const { sources, remove: removeSources } = useChatSources();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [showArchived, setShowArchived] = useState(false);
  const [panel, setPanel] = useState<'history' | 'search'>('history');
  const [panelOpen, setPanelOpen] = useState(false);
  const [renaming, setRenaming] = useState<ChatSession | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState('');
  const [deleting, setDeleting] = useState<ChatSession | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string; showError?: boolean } | null>(
    null
  );
  const [inboxBusy, setInboxBusy] = useState(false);
  const inboxOperation = useRef(false);
  const [note, setNote] = useState<{
    title: string;
    content: string;
    groups: KnowledgeGroup[];
  } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const panelReturnFocus = useRef<HTMLElement | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const busy = chat.isLoading || chat.isStreaming || renameBusy || deleteBusy || inboxBusy;
  const session = chat.sessions.find((item) => item.id === chat.selectedId);
  const title = session?.title || t('chat.new');
  const archived = Boolean(session?.time?.archived);
  const model = shell?.settings.config.ai_model?.trim();
  const draftKey = chat.selectedId ?? '';
  const draft = drafts[draftKey] ?? '';
  const lastInput = [...chat.messages].reverse().find((message) => message.role === 'user');

  useLayoutEffect(() => {
    const area = transcript.current;
    if (area && followLatest.current) area.scrollTop = area.scrollHeight;
  }, [chat.messages, chat.isLoading, chat.approval]);

  const setDraft = (value: string) => {
    setDrafts((current) => ({ ...current, [draftKey]: value }));
  };

  const jumpToLatest = () => {
    followLatest.current = true;
    setShowJump(false);
    const area = transcript.current;
    if (area) area.scrollTop = area.scrollHeight;
  };

  const openChat = (id: string | null) => {
    if (id === chat.selectedId) return;
    followLatest.current = true;
    setShowJump(false);
    setActionError('');
    setEditing(null);
    void chat.load(id);
  };

  const submitDraft = async (text: string) => {
    if (busy || editing || archived || chat.inbox.length > 0) return;
    setDraft('');
    setActionError('');
    jumpToLatest();
    removeSources(sources);
    const { draftSession } = await chat.send(encodeChatSources(text, sources));
    if (draftSession !== undefined) {
      useChatSources.getState().add(sources);
      const key = draftSession ?? '';
      setDrafts((current) => (current[key] ? current : { ...current, [key]: draft }));
    }
  };

  const resendInput = async (message: AiMessage, revisedText?: string) => {
    if (busy || archived || chat.inbox.length > 0 || message.id !== lastInput?.id) return;
    const original = splitChatSources(message.content);
    const text = revisedText?.trim() ?? original.text;
    if (!text || (revisedText !== undefined && text === original.text.trim())) return;
    setEditing(null);
    setActionError('');
    jumpToLatest();
    const { draftSession } = await chat.send(encodeChatSources(text, original.sources), {
      edit: { message_id: message.id, backup_title: t('chat.editBackupTitle', { title }) },
    });
    if (draftSession === draftKey && revisedText !== undefined) {
      setEditing({ id: message.id, text: revisedText, showError: true });
    }
  };

  const cancelEdit = () => setEditing(null);

  const manageInbox = async (operation: () => Promise<void>) => {
    if (inboxOperation.current) return;
    inboxOperation.current = true;
    setInboxBusy(true);
    setActionError('');
    try {
      await operation();
    } catch (error) {
      setActionError(String(error));
    } finally {
      inboxOperation.current = false;
      setInboxBusy(false);
    }
  };

  const sendDraft = (delivery: ChatDelivery = 'queue') => {
    const text = draft.trim();
    if (!text) return;
    if (!chat.isStreaming) {
      void submitDraft(text);
    } else if (chat.ready) {
      void manageInbox(async () => {
        await chat.enqueue(encodeChatSources(text, sources), delivery);
        removeSources(sources);
        setDrafts((current) =>
          current[draftKey] === draft ? { ...current, [draftKey]: '' } : current
        );
      });
    }
  };

  const resumeQueue = (queued: QueuedChatInput) => {
    if (busy || archived || inboxOperation.current) return;
    if (editing) cancelEdit();
    setActionError('');
    jumpToLatest();
    void chat.send(queued.text, { resumeId: queued.id });
  };

  const saveNote = async () => {
    setActionError('');
    try {
      const groups = await invoke<KnowledgeGroup[]>('get_knowledge_groups');
      setNote({
        title,
        groups,
        content: chat.messages
          .filter((message) => !message.isError && message.content.trim())
          .map(
            (message) =>
              '**' +
              t(message.role === 'user' ? 'chat.you' : 'chat.agent') +
              '**\n\n' +
              message.content
          )
          .join('\n\n'),
      });
    } catch (error) {
      setActionError(String(error));
    }
  };

  const showSearch = useCallback(
    (trigger?: HTMLElement) => {
      if (!panelOpen) {
        panelReturnFocus.current =
          trigger ??
          (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      }
      setPanel('search');
      setPanelOpen(true);
    },
    [panelOpen]
  );

  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'k' ||
        busy ||
        renaming ||
        deleting ||
        note
      )
        return;

      event.preventDefault();
      showSearch();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [busy, deleting, note, renaming, showSearch]);

  const startNew = () => {
    setShowArchived(false);
    openChat(null);
    if (panelOpen) {
      panelReturnFocus.current = input.current;
      setPanelOpen(false);
    } else {
      input.current?.focus({ preventScroll: true });
    }
  };

  const sessionActions = {
    pin: (item: ChatSession) => {
      void manageInbox(() => chat.pin(item.id, !item.metadata?.clipoPinnedAt));
    },
    rename: (item: ChatSession) => {
      setPanelOpen(false);
      setRenameError('');
      setNewTitle(item.title ?? '');
      setRenaming(item);
    },
    archive: (item: ChatSession) => {
      void manageInbox(async () => {
        if (editing?.id && item.id === chat.selectedId) cancelEdit();
        await chat.archive(item.id, !item.time?.archived);
      });
    },
    remove: (item: ChatSession) => {
      setPanelOpen(false);
      setDeleting(item);
    },
  };

  const sessionList = (
    <ChatSessionList
      sessions={chat.sessions}
      selectedId={chat.selectedId}
      archived={showArchived}
      busy={busy}
      loading={chat.sessionsLoading}
      onSearch={showSearch}
      onArchiveView={setShowArchived}
      onNew={startNew}
      onOpen={(id) => {
        setPanelOpen(false);
        openChat(id);
      }}
      actions={sessionActions}
    />
  );

  return (
    <div className="flex h-full min-w-0">
      {!shell?.sidebarCollapsed && (
        <aside
          aria-label={t('chat.history')}
          className="workspace-module-sidebar hidden min-h-0 shrink-0 flex-col border-r border-border/50 sm:flex"
        >
          {sessionList}
        </aside>
      )}
      <Dialog
        open={panelOpen}
        onOpenChange={(open) => {
          if (!open) setPanelOpen(false);
        }}
      >
        <DialogContent
          className={cn(
            'flex max-h-[80vh] flex-col gap-0 overflow-hidden p-0',
            panel === 'search' ? 'sm:max-w-lg' : 'sm:max-w-sm'
          )}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!renaming && !deleting) panelReturnFocus.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader className="px-3 pt-3 pr-10">
            <DialogTitle>{t(panel === 'search' ? 'chat.search' : 'chat.history')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t(panel === 'search' ? 'chat.searchDescription' : 'chat.historyDescription')}
            </DialogDescription>
          </DialogHeader>
          {panel === 'search' ? (
            <ChatSearch
              sessions={chat.sessions}
              loading={chat.sessionsLoading}
              busy={busy}
              onOpen={(item) => {
                setShowArchived(Boolean(item.time?.archived));
                setPanelOpen(false);
                openChat(item.id);
              }}
            />
          ) : (
            sessionList
          )}
        </DialogContent>
      </Dialog>

      <section
        aria-label={t('chat.workspace')}
        className="workspace-content flex min-w-0 flex-1 flex-col bg-background"
      >
        <header className="flex min-h-12 items-center justify-between gap-2 border-b border-border/60 px-3 sm:px-5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div
              className={cn(
                'flex shrink-0 items-center gap-0.5',
                !shell?.sidebarCollapsed && 'sm:hidden'
              )}
            >
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('chat.openHistory')}
                title={t('chat.openHistory')}
                aria-haspopup="dialog"
                aria-expanded={panelOpen && panel === 'history'}
                onClick={(event) => {
                  panelReturnFocus.current = event.currentTarget;
                  setPanel('history');
                  setPanelOpen(true);
                }}
              >
                <PanelLeftOpen aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('chat.search')}
                title={t('chat.search')}
                aria-haspopup="dialog"
                disabled={busy}
                onClick={(event) => showSearch(event.currentTarget)}
              >
                <Search aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('chat.new')}
                title={t('chat.new')}
                disabled={busy}
                onClick={startNew}
              >
                <SquarePen aria-hidden="true" />
              </Button>
            </div>
            <h1 className="truncate text-sm font-semibold" title={title}>
              {title}
            </h1>
            {Boolean(session?.fork) && (
              <span className="shrink-0 text-xs text-muted-foreground">{t('chat.branch')}</span>
            )}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('chat.options')}
                title={t('chat.options')}
              >
                <MoreHorizontal aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              {session && (
                <DropdownMenuItem
                  disabled={busy}
                  onSelect={() =>
                    void manageInbox(async () => {
                      if (editing) cancelEdit();
                      await chat.fork(session.id);
                      setShowArchived(false);
                    })
                  }
                >
                  <GitBranch className="mr-2 size-4" aria-hidden="true" />
                  {t('chat.forkConversation')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                disabled={busy || !chat.messages.length}
                onSelect={() => void saveNote()}
              >
                <BookmarkPlus className="mr-2 size-4" aria-hidden="true" />
                {t('chat.saveNote')}
              </DropdownMenuItem>
              {session && (
                <ChatSessionMenuItems session={session} disabled={busy} actions={sessionActions} />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        <div className="relative min-h-0 flex-1">
          <div
            ref={transcript}
            className="h-full overflow-y-auto overscroll-contain px-3 sm:px-6"
            role="region"
            aria-label={t('chat.transcript')}
            tabIndex={0}
            aria-busy={chat.isLoading}
            onScroll={(event) => {
              const area = event.currentTarget;
              const nearBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 72;
              followLatest.current = nearBottom;
              setShowJump(!nearBottom);
            }}
          >
            <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-7 py-6">
              {chat.isLoading && !chat.messages.length && (
                <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                  {t('chat.loading')}
                </p>
              )}
              {!busy && !chat.messages.length && (
                <div className="my-auto flex flex-col gap-5 py-4">
                  <h2 className="max-w-md text-xl font-semibold tracking-tight sm:text-2xl">
                    {t('chat.empty')}
                  </h2>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {suggestions.map(({ id, icon: Icon }) => (
                      <button
                        type="button"
                        key={id}
                        disabled={Boolean(draft.trim())}
                        className="flex min-h-12 min-w-0 items-center gap-2 rounded-xl border border-border/80 bg-card px-3 py-2.5 text-left text-sm shadow-xs hover:border-[var(--accent-blue)] hover:bg-[var(--accent-blue-soft)] focus-visible:outline-ring disabled:opacity-50 sm:min-h-20 sm:flex-col sm:items-start sm:justify-center"
                        onClick={() => {
                          setDraft(t(`chat.suggestions.${id}.prompt`));
                          input.current?.focus();
                        }}
                      >
                        <Icon
                          className="size-4 shrink-0 text-[var(--accent-blue)]"
                          aria-hidden="true"
                        />
                        {t(`chat.suggestions.${id}.title`)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {chat.messages.map((message) => {
                const canRevise =
                  !busy && !archived && chat.inbox.length === 0 && message.id === lastInput?.id;
                const editor = editing?.id === message.id ? editing : undefined;
                return (
                  <ChatMessageBubble
                    key={message.id}
                    message={message}
                    onEdit={
                      canRevise
                        ? () =>
                            setEditing({
                              id: message.id,
                              text: splitChatSources(message.content).text,
                            })
                        : undefined
                    }
                    onRetry={canRevise && !editing ? () => void resendInput(message) : undefined}
                    editor={
                      editor && {
                        value: editor.text,
                        disabled: !canRevise,
                        error: editor.showError ? chat.error : undefined,
                        onChange: (text) => setEditing({ ...editor, text }),
                        onCancel: cancelEdit,
                        onSave: () => void resendInput(message, editor.text),
                      }
                    }
                  />
                );
              })}
            </div>
          </div>
          {showJump && chat.messages.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-background shadow-sm"
              onClick={jumpToLatest}
            >
              <ArrowDown aria-hidden="true" />
              {t('chat.jump')}
            </Button>
          )}
        </div>

        {chat.approval && (
          <KnowledgeWriteApproval
            preview={chat.approval}
            busy={approvalBusy}
            onReply={async (approved) => {
              const preview = chat.approval;
              if (!preview || approvalBusy) return;
              setApprovalBusy(true);
              setActionError('');
              try {
                await chat.replyToWrite(preview, approved);
              } catch (error) {
                setActionError(String(error));
              } finally {
                setApprovalBusy(false);
              }
            }}
          />
        )}

        <ChatPendingQueue
          items={chat.inbox}
          streaming={chat.isStreaming}
          busy={archived || inboxBusy || chat.isLoading || (chat.isStreaming && !chat.ready)}
          onContinue={resumeQueue}
          onWithdraw={(item) => void manageInbox(() => chat.withdraw(item.id))}
        />
        {sources.length > 0 && (
          <ul
            aria-label={t('chat.attachedSources')}
            className="mx-auto flex max-h-28 w-full max-w-3xl flex-wrap gap-1.5 overflow-y-auto px-4 pb-2"
          >
            {sources.map((source) => (
              <li
                key={chatSourceUrl(source)}
                className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs"
              >
                <Link to={chatSourceUrl(source)} className="truncate hover:underline">
                  {source.title ||
                    t(
                      source.kind === 'clipboard' ? 'chat.clipboardSource' : 'chat.knowledgeSource'
                    ) +
                      ' #' +
                      source.id}
                </Link>
                <button
                  type="button"
                  className="rounded p-1 hover:bg-background"
                  aria-label={t('chat.removeSource')}
                  onClick={() => removeSources([source])}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <ChatComposer
          input={input}
          draft={draft}
          error={actionError || (editing?.showError ? '' : chat.error)}
          busy={archived || (chat.isStreaming ? !chat.ready : busy)}
          streaming={chat.isStreaming}
          sendDisabled={
            inboxBusy ||
            Boolean(editing) ||
            (chat.isStreaming ? !chat.ready : chat.inbox.length > 0)
          }
          model={model}
          onDraftChange={setDraft}
          onSend={sendDraft}
          onSteer={() => sendDraft('steer')}
          onStop={chat.cancel}
          onOpenSettings={shell?.settings.openSettings}
        />
      </section>

      <Dialog
        open={Boolean(renaming)}
        onOpenChange={(open) => {
          if (!open && !renameBusy) setRenaming(null);
        }}
      >
        <DialogContent className="sm:max-w-sm" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t('chat.rename')}</DialogTitle>
            <DialogDescription>{t('chat.renameDescription')}</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              const nextTitle = newTitle.trim();
              if (!renaming || !nextTitle || renameBusy) return;
              setRenameBusy(true);
              setRenameError('');
              try {
                await chat.rename(renaming.id, nextTitle);
                setRenaming(null);
              } catch (error) {
                setRenameError(String(error));
              } finally {
                setRenameBusy(false);
              }
            }}
          >
            <Input
              aria-label={t('chat.title')}
              value={newTitle}
              readOnly={renameBusy}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setNewTitle(event.target.value)}
            />
            {renameError && (
              <p role="alert" className="text-sm text-destructive">
                {renameError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={renameBusy}
                onClick={() => setRenaming(null)}
              >
                {t('settings.cancel')}
              </Button>
              <Button type="submit" disabled={renameBusy || !newTitle.trim()}>
                {renameBusy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                {t('chat.save')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('chat.delete')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('chat.deleteDescription', { title: deleting?.title || t('chat.new') })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteBusy}>{t('settings.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteBusy}
              onClick={async (event) => {
                event.preventDefault();
                if (!deleting || deleteBusy) return;
                setDeleteBusy(true);
                try {
                  await chat.remove(deleting.id);
                  setDeleting(null);
                } catch (error) {
                  setActionError(String(error));
                  setDeleting(null);
                } finally {
                  setDeleteBusy(false);
                }
              }}
            >
              {deleteBusy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
              {t('chat.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {note && (
        <KnowledgeGroupPicker
          groups={note.groups}
          onCancel={() => setNote(null)}
          onChoose={async (groupId) => {
            await invoke('create_knowledge_item', {
              title: note.title,
              content: note.content,
              knowledgeGroupId: groupId,
              sourceKind: 'ai_conversation',
              tags: ['ai-chat'],
            });
            setNote(null);
          }}
        />
      )}
    </div>
  );
}

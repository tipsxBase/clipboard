import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { KnowledgeWritePreview } from '@/features/knowledge/components/KnowledgeWriteApproval';

export type MessageBlock = { type: 'text' | 'thinking'; content: string } | ToolActivityBlock;

export interface ToolActivityBlock {
  type: 'tool_use';
  id: string;
  name: string;
  status: 'running' | 'done' | 'failed' | 'declined' | 'interrupted';
}

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  blocks?: MessageBlock[];
  isStreaming?: boolean;
  isError?: boolean;
}

export interface ChatSession {
  id: string;
  title?: string;
  fork?: unknown;
  time?: { archived?: number; updated?: number; created?: number };
  metadata?: { clipoPinnedAt?: number };
}

export type ChatDelivery = 'queue' | 'steer';

export interface QueuedChatInput {
  id: string;
  text: string;
  delivery: ChatDelivery;
}

type NativeMessage =
  | { type: 'user'; id: string; text: string }
  | {
      type: 'assistant';
      id: string;
      error?: unknown;
      content: (
        | { type: 'text' | 'reasoning'; text: string }
        | { type: 'tool'; name: string; state: { status: string; error?: { message?: string } } }
      )[];
    };

type StreamEvent =
  | { kind: 'SessionStarted'; id: string; turn: number }
  | { kind: 'SessionReady'; input_id: string }
  | { kind: 'InboxQueued'; input: QueuedChatInput }
  | { kind: 'InboxRemoved'; id: string; delivered: boolean }
  | { kind: 'InboxDeliveryChanged'; id: string; delivery: ChatDelivery }
  | { kind: 'TextDelta' | 'ThinkingDelta'; text: string }
  | { kind: 'ToolUseStart'; id: string; tool_name: string }
  | { kind: 'ToolUseDone'; id: string; status: 'done' | 'failed' | 'declined' }
  | { kind: 'Error'; message: string }
  | { kind: 'Done' };

function restoreMessages(messages: NativeMessage[]): AiMessage[] {
  const restored: AiMessage[] = [];
  for (const message of messages) {
    if (message.type === 'user') {
      restored.push({ id: message.id, role: 'user', content: message.text });
      continue;
    }
    if (message.type !== 'assistant') continue;
    const blocks: MessageBlock[] = message.content.map((part, index) => {
      if (part.type === 'tool') {
        let status: ToolActivityBlock['status'] = 'interrupted';
        if (part.state.status === 'completed') status = 'done';
        if (part.state.status === 'error') {
          status = part.state.error?.message?.includes('The user declined this write')
            ? 'declined'
            : 'failed';
        }
        return {
          type: 'tool_use',
          id: `${message.id}:${index}`,
          name: part.name,
          status,
        };
      }
      return { type: part.type === 'reasoning' ? 'thinking' : 'text', content: part.text };
    });
    const content = blocks
      .flatMap((block) => (block.type === 'text' ? [block.content] : []))
      .join('\n\n');
    const previous = restored[restored.length - 1];
    // OpenCode persists tool steps and the reply as separate assistant messages.
    if (previous?.role === 'assistant') {
      previous.blocks?.push(...blocks);
      previous.content = [previous.content, content].filter(Boolean).join('\n\n');
      previous.isError = Boolean(previous.isError || message.error);
    } else {
      restored.push({
        id: message.id,
        role: 'assistant',
        content,
        blocks,
        isError: Boolean(message.error),
      });
    }
  }
  return restored;
}

function appendEvent(blocks: MessageBlock[], event: StreamEvent): MessageBlock[] {
  if (event.kind === 'TextDelta' || event.kind === 'ThinkingDelta') {
    const type = event.kind === 'TextDelta' ? 'text' : 'thinking';
    const last = blocks[blocks.length - 1];
    if (last?.type === type)
      return [...blocks.slice(0, -1), { type, content: last.content + event.text }];
    return [...blocks, { type, content: event.text }];
  }
  if (event.kind === 'ToolUseStart')
    return [
      ...blocks,
      { type: 'tool_use', id: event.id, name: event.tool_name, status: 'running' },
    ];
  if (event.kind === 'ToolUseDone') {
    return blocks.map((block) =>
      block.type === 'tool_use' && block.id === event.id
        ? { ...block, status: event.status }
        : block
    );
  }
  return blocks;
}

export function useAiChat() {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState('');
  const [approval, setApproval] = useState<KnowledgeWritePreview | null>(null);
  const [inbox, setInbox] = useState<QueuedChatInput[]>([]);
  const inboxRef = useRef<QueuedChatInput[]>([]);
  const [ready, setReady] = useState(false);
  const selection = useRef(0);
  const sending = useRef(false);
  const mounted = useRef(false);

  const updateInbox = useCallback((update: (current: QueuedChatInput[]) => QueuedChatInput[]) => {
    inboxRef.current = update(inboxRef.current);
    setInbox(inboxRef.current);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const entries = await invoke<ChatSession[]>('list_chat_sessions');
      if (mounted.current) setSessions(entries);
    } catch (error) {
      if (mounted.current) setError(String(error));
    } finally {
      if (mounted.current) setSessionsLoading(false);
    }
  }, []);

  const load = useCallback(
    async (id: string | null, clearMessages = true) => {
      const request = ++selection.current;
      setSelectedId(id);
      if (clearMessages) {
        setMessages([]);
        updateInbox(() => []);
      }
      setError('');
      setIsLoading(Boolean(id));
      if (!id) return;
      const [history, pending] = await Promise.allSettled([
        invoke<NativeMessage[]>('get_chat_messages', { id }),
        invoke<QueuedChatInput[]>('get_chat_inbox', { id }),
      ]);
      if (mounted.current && request === selection.current) {
        if (history.status === 'fulfilled') setMessages(restoreMessages(history.value));
        if (pending.status === 'fulfilled') updateInbox(() => pending.value);
        if (history.status === 'rejected') setError(String(history.reason));
        else if (pending.status === 'rejected') setError(String(pending.reason));
        setIsLoading(false);
      }
      return history.status === 'fulfilled' ? history.value : undefined;
    },
    [updateInbox]
  );

  const cancel = useCallback(() => {
    void invoke('cancel_agent_chat').catch((error) => {
      if (mounted.current) setError(String(error));
    });
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      if (sending.current) cancel();
    };
  }, [refresh, cancel]);

  const send = useCallback(
    async (
      text: string,
      options: { edit?: { message_id: string; backup_title: string }; resumeId?: string } = {}
    ) => {
      if (sending.current || !text.trim()) return { draftSession: selectedId };
      sending.current = true;
      setIsStreaming(true);
      setReady(false);
      setError('');
      let nativeId = selectedId;
      let failure = '';
      let draftSession: string | null | undefined;
      const knownUserIds = new Set(
        messages.filter((message) => message.role === 'user').map((message) => message.id)
      );
      const requestId = crypto.randomUUID();
      const userId = crypto.randomUUID();
      const firstAssistantId = crypto.randomUUID();
      let assistantId = firstAssistantId;
      let firstInputId: string | undefined;
      let activeTurn: number | undefined;
      let blocks: MessageBlock[] = [];
      const stopListening: (() => void)[] = [];
      setMessages((previous) => {
        const boundary = previous.findIndex((message) => message.id === options.edit?.message_id);
        return [
          ...(boundary < 0 ? previous : previous.slice(0, boundary)),
          { id: userId, role: 'user', content: text },
          { id: firstAssistantId, role: 'assistant', content: '', isStreaming: true },
        ];
      });

      try {
        stopListening.push(
          await listen<{ request_id: string; event: StreamEvent }>(
            'opencode-chat-stream',
            ({ payload: envelope }) => {
              if (!mounted.current || envelope.request_id !== requestId) return;
              const payload = envelope.event;
              if (payload.kind === 'SessionStarted') {
                nativeId = payload.id;
                activeTurn = payload.turn;
                setSelectedId(payload.id);
              } else if (payload.kind === 'SessionReady') {
                firstInputId = payload.input_id;
                setReady(true);
              } else if (payload.kind === 'InboxQueued') {
                const { input } = payload;
                if (
                  input.id === firstInputId ||
                  inboxRef.current.some((item) => item.id === input.id)
                )
                  return;
                updateInbox((current) => [...current, input]);
              } else if (payload.kind === 'InboxDeliveryChanged') {
                updateInbox((current) =>
                  current.map((item) =>
                    item.id === payload.id ? { ...item, delivery: payload.delivery } : item
                  )
                );
              } else if (payload.kind === 'InboxRemoved') {
                const input = inboxRef.current.find((item) => item.id === payload.id);
                updateInbox((current) => current.filter((item) => item.id !== payload.id));
                if (!payload.delivered || !input || input.id === firstInputId) return;
                const previousAssistantId = assistantId;
                const nextAssistantId = crypto.randomUUID();
                assistantId = nextAssistantId;
                blocks = [];
                setMessages((previous) => [
                  ...previous.flatMap<AiMessage>((message) =>
                    message.id === previousAssistantId
                      ? message.blocks?.length
                        ? [{ ...message, isStreaming: false }]
                        : []
                      : [message]
                  ),
                  { id: input.id, role: 'user', content: input.text },
                  { id: nextAssistantId, role: 'assistant', content: '', isStreaming: true },
                ]);
              } else if (payload.kind === 'Error') {
                failure = payload.message;
                setReady(false);
              } else {
                blocks = appendEvent(blocks, payload);
                const currentBlocks = blocks;
                const currentAssistantId = assistantId;
                if (payload.kind === 'Done') setReady(false);
                setMessages((previous) =>
                  previous.map((message) =>
                    message.id === currentAssistantId
                      ? { ...message, blocks: currentBlocks, isStreaming: payload.kind !== 'Done' }
                      : message
                  )
                );
              }
            }
          )
        );
        stopListening.push(
          await listen<KnowledgeWritePreview>('knowledge-chat-write-approval', ({ payload }) => {
            if (mounted.current && payload.turn === activeTurn) setApproval(payload);
          })
        );
        if (!mounted.current) return {};
        await invoke('stream_agent_chat', {
          request: {
            session_id: nativeId,
            text,
            request_id: requestId,
            ...(options.edit && { edit: options.edit }),
            ...(options.resumeId && { inbox_id: options.resumeId }),
          },
        });
      } catch (error) {
        failure = String(error);
      } finally {
        stopListening.forEach((stop) => stop());
        if (mounted.current) {
          setApproval(null);
          setReady(false);
          if (nativeId) {
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId ? { ...message, isStreaming: false } : message
              )
            );
            const entries = await load(nativeId, false);
            const saved = entries?.some(
              (entry) => entry.type === 'user' && entry.text === text && !knownUserIds.has(entry.id)
            );
            if (failure && !saved && !options.resumeId) draftSession = nativeId;
            await refresh();
          } else {
            if (failure) draftSession = null;
            setMessages((previous) =>
              previous.filter((message) => message.id !== assistantId && message.id !== userId)
            );
          }
          if (failure) setError(failure);
          setIsStreaming(false);
        }
        sending.current = false;
      }

      return { draftSession };
    },
    [load, messages, refresh, selectedId, updateInbox]
  );

  const enqueue = useCallback(
    async (text: string, delivery: ChatDelivery) => {
      if (!selectedId) throw new Error('No active conversation');
      await invoke('enqueue_chat_input', { id: selectedId, text, delivery });
    },
    [selectedId]
  );

  const withdraw = useCallback(
    async (inputId: string) => {
      if (!selectedId) return;
      const currentSelection = selection.current;
      await invoke('cancel_chat_input', { id: selectedId, inputId });
      if (!sending.current) {
        const pending = await invoke<QueuedChatInput[]>('get_chat_inbox', { id: selectedId });
        if (mounted.current && selection.current === currentSelection) updateInbox(() => pending);
      }
    },
    [selectedId, updateInbox]
  );

  const fork = useCallback(
    async (id: string) => {
      const branch = await invoke<string>('fork_chat_session', { id });
      await load(branch);
      await refresh();
    },
    [load, refresh]
  );

  const archive = useCallback(
    async (id: string, archived: boolean) => {
      await invoke('archive_chat_session', { id, archived });
      await refresh();
    },
    [refresh]
  );

  const pin = useCallback(async (id: string, pinned: boolean) => {
    const pinnedAt = await invoke<number | null>('pin_chat_session', { id, pinned });
    if (mounted.current) {
      setSessions((previous) =>
        previous.map((session) =>
          session.id === id
            ? {
                ...session,
                metadata: { ...session.metadata, clipoPinnedAt: pinnedAt ?? undefined },
              }
            : session
        )
      );
    }
  }, []);

  const replyToWrite = useCallback(async (preview: KnowledgeWritePreview, approved: boolean) => {
    await invoke('reply_knowledge_chat_write', { turn: preview.turn, id: preview.id, approved });
    setApproval((current) => (current?.id === preview.id ? null : current));
  }, []);

  const remove = useCallback(
    async (id: string) => {
      await invoke('delete_chat_session', { id });
      if (id === selectedId) await load(null);
      await refresh();
    },
    [load, refresh, selectedId]
  );

  const rename = useCallback(async (id: string, title: string) => {
    await invoke('rename_chat_session', { id, title });
    if (mounted.current) {
      setSessions((previous) =>
        previous.map((session) => (session.id === id ? { ...session, title } : session))
      );
    }
  }, []);

  return {
    sessions,
    sessionsLoading,
    selectedId,
    messages,
    error,
    isLoading,
    isStreaming,
    ready,
    inbox,
    approval,
    load,
    send,
    enqueue,
    withdraw,
    fork,
    archive,
    pin,
    cancel,
    replyToWrite,
    remove,
    rename,
  };
}

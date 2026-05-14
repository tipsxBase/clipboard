import { useState, useCallback, useRef, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { AiConversation, AiChatMessage, AppConfig } from '../types';

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isStreaming?: boolean;
  isError?: boolean;
  toolUse?: { name: string; status: 'running' | 'done'; summary?: string };
}

interface AgentStreamEvent {
  kind: 'TextDelta' | 'ThinkingDelta' | 'ToolUseStart' | 'ToolUseDone' | 'Error' | 'Done';
  text?: string;
  tool_name?: string;
  input?: string;
  result_summary?: string;
  message?: string;
}

export type AiChatMode = 'agent';

export function useAiChat() {
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);

  const unlistenRef = useRef<UnlistenFn | null>(null);
  const streamingMsgIdRef = useRef<string | null>(null);
  const activeConvIdRef = useRef<number | null>(null);

  const refreshConversations = useCallback(async () => {
    try {
      const list = await invoke<AiConversation[]>('list_ai_conversations', { limit: 100 });
      setConversations(list);
    } catch (e) {
      console.error('Failed to load AI conversations:', e);
    }
  }, []);

  useEffect(() => {
    refreshConversations();
  }, [refreshConversations]);

  /** Restore a past conversation from history. */
  const loadConversation = useCallback(async (conv: AiConversation) => {
    if (unlistenRef.current) {
      unlistenRef.current();
      unlistenRef.current = null;
    }
    try {
      const dbMessages = await invoke<AiChatMessage[]>('get_ai_messages', {
        conversationId: conv.id,
      });
      const uiMessages: AiMessage[] = dbMessages.map((m) => ({
        id: String(m.id),
        role: m.role as 'user' | 'assistant',
        content: m.content,
        isError: m.is_error,
      }));
      activeConvIdRef.current = conv.id;
      setActiveConversationId(conv.id);
      setMessages(uiMessages);
      setIsStreaming(false);
      streamingMsgIdRef.current = null;
    } catch (e) {
      console.error('Failed to load conversation messages:', e);
    }
  }, []);

  /** Start a brand-new conversation (go back to history list). */
  const newConversation = useCallback(() => {
    if (unlistenRef.current) {
      unlistenRef.current();
      unlistenRef.current = null;
    }
    activeConvIdRef.current = null;
    setActiveConversationId(null);
    setMessages([]);
    setIsStreaming(false);
    streamingMsgIdRef.current = null;
  }, []);

  /** Delete a conversation from history. */
  const deleteConversation = useCallback(
    async (id: number) => {
      try {
        await invoke('delete_ai_conversation', { id });
        if (activeConvIdRef.current === id) {
          activeConvIdRef.current = null;
          setActiveConversationId(null);
          setMessages([]);
        }
        await refreshConversations();
      } catch (e) {
        console.error('Failed to delete conversation:', e);
      }
    },
    [refreshConversations]
  );

  const send = useCallback(
    async (text: string, config: AppConfig, history: AiMessage[]) => {
      if (!text.trim() || isStreaming) return;

      // Create a new conversation in SQLite if needed
      let convId = activeConvIdRef.current;
      if (convId === null) {
        const title = text.slice(0, 60);
        convId = await invoke<number>('create_ai_conversation', { title });
        activeConvIdRef.current = convId;
        setActiveConversationId(convId);
      }

      const userMsgId = crypto.randomUUID();
      const assistantMsgId = crypto.randomUUID();
      streamingMsgIdRef.current = assistantMsgId;

      setMessages((prev) => [
        ...prev,
        { id: userMsgId, role: 'user', content: text },
        { id: assistantMsgId, role: 'assistant', content: '', isStreaming: true },
      ]);
      setIsStreaming(true);

      // Persist user message immediately
      invoke('append_ai_message', {
        conversationId: convId,
        role: 'user',
        content: text,
        isError: false,
      }).catch((e) => console.error('Failed to save user message:', e));

      let finalContent = '';
      const currentConvId = convId;

      // Build message history for the API (include previous messages + current user msg)
      const apiMessages = [
        ...history.filter((m) => !m.isStreaming).map((m) => ({ role: m.role, content: m.content })),
        { role: 'user' as const, content: text },
      ];

      const unlisten = await listen<AgentStreamEvent>('claude-stream', (event) => {
        const payload = event.payload;

        if (payload.kind === 'TextDelta' && payload.text) {
          finalContent += payload.text;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, content: m.content + payload.text! } : m
            )
          );
        }

        if (payload.kind === 'ToolUseStart' && payload.tool_name) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, toolUse: { name: payload.tool_name!, status: 'running' } }
                : m
            )
          );
        }

        if (payload.kind === 'ToolUseDone' && payload.tool_name) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    toolUse: {
                      name: payload.tool_name!,
                      status: 'done',
                      summary: payload.result_summary,
                    },
                  }
                : m
            )
          );
        }

        if (payload.kind === 'Error') {
          const errMsg = payload.message ?? 'Unknown error';
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, content: errMsg, isStreaming: false, isError: true, toolUse: undefined }
                : m
            )
          );
          setIsStreaming(false);
          invoke('append_ai_message', {
            conversationId: currentConvId,
            role: 'assistant',
            content: errMsg,
            isError: true,
          })
            .then(() => refreshConversations())
            .catch((e) => console.error('Failed to save error message:', e));
          unlisten();
        }

        if (payload.kind === 'Done') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, isStreaming: false, toolUse: undefined } : m
            )
          );
          setIsStreaming(false);
          invoke('append_ai_message', {
            conversationId: currentConvId,
            role: 'assistant',
            content: finalContent,
            isError: false,
          })
            .then(() => refreshConversations())
            .catch((e) => console.error('Failed to save assistant message:', e));
          unlisten();
        }
      });

      unlistenRef.current = unlisten;

      try {
        await invoke('stream_agent_chat', {
          request: {
            messages: apiMessages,
            api_key: config.anthropic_api_key ?? '',
            model: config.ai_model ?? '',
            provider: config.provider ?? 'anthropic',
            base_url: config.api_base_url ?? '',
          },
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? { ...m, content: errMsg, isStreaming: false, isError: true }
              : m
          )
        );
        setIsStreaming(false);
        unlisten();
      }
    },
    [isStreaming, refreshConversations]
  );

  return {
    messages,
    isStreaming,
    send,
    clear: newConversation,
    conversations,
    activeConversationId,
    loadConversation,
    newConversation,
    deleteConversation,
  };
}

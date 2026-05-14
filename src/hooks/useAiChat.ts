import { useState, useCallback, useRef, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { AiConversation, AiChatMessage } from '../types';

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isStreaming?: boolean;
  isError?: boolean;
}

interface ClaudeStreamEvent {
  kind: 'Init' | 'TextDelta' | 'ThinkingDelta' | 'Error' | 'Done';
  session_id?: string;
  text?: string;
  message?: string;
}

interface McpServerInfo {
  port: number;
  server_path: string;
}

export type AiChatMode = 'agent';

export function useAiChat() {
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);

  const unlistenRef = useRef<UnlistenFn | null>(null);
  const streamingMsgIdRef = useRef<string | null>(null);
  const mcpInfoRef = useRef<McpServerInfo | null>(null);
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

  /** Fetch MCP server info once and cache it. */
  const ensureMcpInfo = useCallback(async (): Promise<McpServerInfo> => {
    if (mcpInfoRef.current) return mcpInfoRef.current;
    const info = await invoke<McpServerInfo>('get_mcp_server_info');
    mcpInfoRef.current = info;
    return info;
  }, []);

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
      setSessionId(conv.session_id);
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
    setSessionId(null);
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
          setSessionId(null);
        }
        await refreshConversations();
      } catch (e) {
        console.error('Failed to delete conversation:', e);
      }
    },
    [refreshConversations]
  );

  const send = useCallback(
    async (text: string) => {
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

      let capturedSessionId = sessionId;
      let finalContent = '';
      const currentConvId = convId;

      const unlisten = await listen<ClaudeStreamEvent>('claude-stream', (event) => {
        const payload = event.payload;

        if (payload.kind === 'Init' && payload.session_id) {
          capturedSessionId = payload.session_id;
          invoke('update_ai_conversation_session', {
            id: currentConvId,
            sessionId: payload.session_id,
          }).catch((e) => console.error('Failed to update session id:', e));
        }

        if (payload.kind === 'TextDelta' && payload.text) {
          finalContent += payload.text;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, content: m.content + payload.text! } : m
            )
          );
        }

        if (payload.kind === 'Error') {
          const errMsg = payload.message ?? 'Unknown error';
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, content: errMsg, isStreaming: false, isError: true }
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
            prev.map((m) => (m.id === assistantMsgId ? { ...m, isStreaming: false } : m))
          );
          setIsStreaming(false);
          setSessionId(capturedSessionId);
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
        const mcpInfo = await ensureMcpInfo();
        const newSessionId = await invoke<string>('stream_claude_chat_agent', {
          request: {
            message: text,
            session_id: sessionId ?? null,
            mcp_server_path: mcpInfo.server_path,
            api_port: mcpInfo.port,
          },
        });
        if (newSessionId) {
          setSessionId(newSessionId);
        }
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
    [isStreaming, sessionId, ensureMcpInfo, refreshConversations]
  );

  return {
    messages,
    isStreaming,
    sessionId,
    send,
    clear: newConversation,
    conversations,
    activeConversationId,
    loadConversation,
    newConversation,
    deleteConversation,
  };
}

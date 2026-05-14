import { useState, useCallback, useRef, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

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

interface ClaudeCliStatus {
  installed: boolean;
  version: string | null;
}

interface McpServerInfo {
  port: number;
  server_path: string;
}

export type AiChatMode = 'agent';

export interface ConversationRecord {
  id: string;
  title: string;
  messages: AiMessage[];
  sessionId: string | null;
  updatedAt: number;
}

const CONVERSATIONS_KEY = 'clipboard_ai_conversations';
const MAX_CONVERSATIONS = 50;

function loadConversations(): ConversationRecord[] {
  try {
    const raw = localStorage.getItem(CONVERSATIONS_KEY);
    return raw ? (JSON.parse(raw) as ConversationRecord[]) : [];
  } catch {
    return [];
  }
}

function persistConversations(list: ConversationRecord[]): void {
  try {
    localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(list.slice(0, MAX_CONVERSATIONS)));
  } catch {}
}

export function useAiChat() {
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [cliStatus, setCliStatus] = useState<ClaudeCliStatus | null>(null);
  const [conversations, setConversations] = useState<ConversationRecord[]>(() =>
    loadConversations()
  );
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);

  const unlistenRef = useRef<UnlistenFn | null>(null);
  const streamingMsgIdRef = useRef<string | null>(null);
  // Lazily cached MCP server info – fetched once and reused
  const mcpInfoRef = useRef<McpServerInfo | null>(null);
  // Mutable ref so send() closure always sees current value
  const activeConvIdRef = useRef<string | null>(null);

  // Check claude CLI on mount
  useEffect(() => {
    invoke<ClaudeCliStatus>('check_claude_cli')
      .then(setCliStatus)
      .catch(() => setCliStatus({ installed: false, version: null }));
  }, []);

  /** Fetch MCP server info once and cache it. */
  const ensureMcpInfo = useCallback(async (): Promise<McpServerInfo> => {
    if (mcpInfoRef.current) return mcpInfoRef.current;
    const info = await invoke<McpServerInfo>('get_mcp_server_info');
    mcpInfoRef.current = info;
    return info;
  }, []);

  /** Restore a past conversation from history. */
  const loadConversation = useCallback((conv: ConversationRecord) => {
    if (unlistenRef.current) {
      unlistenRef.current();
      unlistenRef.current = null;
    }
    activeConvIdRef.current = conv.id;
    setActiveConversationId(conv.id);
    setMessages(conv.messages);
    setSessionId(conv.sessionId);
    setIsStreaming(false);
    streamingMsgIdRef.current = null;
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
  const deleteConversation = useCallback((id: string) => {
    setConversations((prev) => {
      const updated = prev.filter((c) => c.id !== id);
      persistConversations(updated);
      return updated;
    });
    if (activeConvIdRef.current === id) {
      activeConvIdRef.current = null;
      setActiveConversationId(null);
      setMessages([]);
      setSessionId(null);
    }
  }, []);

  // Auto-save current conversation whenever streaming stops and we have messages
  useEffect(() => {
    if (isStreaming || messages.length === 0 || !activeConvIdRef.current) return;
    const convId = activeConvIdRef.current;
    const title = messages.find((m) => m.role === 'user')?.content.slice(0, 60) ?? 'Conversation';
    const record: ConversationRecord = {
      id: convId,
      title,
      messages: messages.filter((m) => !m.isStreaming),
      sessionId,
      updatedAt: Date.now(),
    };
    setConversations((prev) => {
      const idx = prev.findIndex((c) => c.id === convId);
      const updated = idx >= 0 ? prev.map((c, i) => (i === idx ? record : c)) : [record, ...prev];
      persistConversations(updated);
      return updated;
    });
  }, [isStreaming, messages, sessionId]);

  const send = useCallback(
    async (text: string) => {
      if (!text.trim() || isStreaming) return;

      // Ensure we have an active conversation ID
      if (!activeConvIdRef.current) {
        const newId = crypto.randomUUID();
        activeConvIdRef.current = newId;
        setActiveConversationId(newId);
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

      // Listen for streaming events before invoking
      let capturedSessionId = sessionId;

      const unlisten = await listen<ClaudeStreamEvent>('claude-stream', (event) => {
        const payload = event.payload;

        if (payload.kind === 'Init' && payload.session_id) {
          capturedSessionId = payload.session_id;
        }

        if (payload.kind === 'TextDelta' && payload.text) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, content: m.content + payload.text! } : m
            )
          );
        }

        if (payload.kind === 'Error') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: payload.message ?? 'Unknown error',
                    isStreaming: false,
                    isError: true,
                  }
                : m
            )
          );
          setIsStreaming(false);
          unlisten();
        }

        if (payload.kind === 'Done') {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantMsgId ? { ...m, isStreaming: false } : m))
          );
          setIsStreaming(false);
          setSessionId(capturedSessionId);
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
    [isStreaming, sessionId, ensureMcpInfo]
  );

  return {
    messages,
    isStreaming,
    sessionId,
    cliStatus,
    send,
    clear: newConversation,
    conversations,
    activeConversationId,
    loadConversation,
    newConversation,
    deleteConversation,
  };
}

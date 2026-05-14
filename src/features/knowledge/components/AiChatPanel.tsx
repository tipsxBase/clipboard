import { useRef, useEffect, useState, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import { invoke } from '@tauri-apps/api/core';
import {
  Sparkles,
  X,
  Send,
  AlertCircle,
  Loader2,
  Bot,
  MessageSquare,
  Plus,
  ArrowLeft,
  Trash2,
  Clock,
  BookmarkPlus,
  Check,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  useAiChat,
  type AiMessage,
  type ConversationRecord,
} from '@/hooks/useAiChat';
import type { KnowledgeItem } from '@/types';

interface AiChatPanelProps {
  onClose: () => void;
}

function buildSystemPrompt(note: KnowledgeItem): string {
  return `You are a helpful assistant for a personal knowledge base app.
The user is currently viewing the following note:

Title: ${note.title}
${note.tags.length > 0 ? `Tags: ${note.tags.join(', ')}` : ''}
Content:
${note.content}

Answer questions based on this note and the user's knowledge base. Be concise and helpful.`;
}

function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

function MessageBubble({ message }: { message: AiMessage }) {
  const isUser = message.role === 'user';
  return (
    <div className={cn('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[88%] rounded-xl px-3 py-2 text-sm leading-relaxed',
          isUser
            ? 'bg-primary text-primary-foreground whitespace-pre-wrap wrap-break-word'
            : message.isError
              ? 'bg-destructive/10 text-destructive border border-destructive/20'
              : 'bg-muted text-foreground'
        )}
      >
        {isUser ? (
          message.content
        ) : (
          <ReactMarkdown
            components={{
              p: ({ children }) => <p className="mb-2 last:mb-0 wrap-break-word">{children}</p>,
              ul: ({ children }) => (
                <ul className="list-disc list-inside mb-2 space-y-0.5 pl-1">{children}</ul>
              ),
              ol: ({ children }) => (
                <ol className="list-decimal list-inside mb-2 space-y-0.5 pl-1">{children}</ol>
              ),
              li: ({ children }) => <li className="text-sm">{children}</li>,
              strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
              em: ({ children }) => <em className="italic">{children}</em>,
              code: ({ className, children }) => {
                const isBlock = Boolean(className?.startsWith('language-'));
                if (isBlock) {
                  return (
                    <code className={cn('block font-mono text-xs', className)}>{children}</code>
                  );
                }
                return (
                  <code className="bg-black/10 dark:bg-white/10 rounded px-1 py-0.5 font-mono text-xs">
                    {children}
                  </code>
                );
              },
              pre: ({ children }) => (
                <pre className="bg-black/10 dark:bg-white/10 rounded-lg p-3 overflow-x-auto my-2 text-xs font-mono">
                  {children}
                </pre>
              ),
              blockquote: ({ children }) => (
                <blockquote className="border-l-2 border-current/30 pl-3 italic my-2">
                  {children}
                </blockquote>
              ),
              h1: ({ children }) => <h1 className="text-base font-bold mb-2 mt-1">{children}</h1>,
              h2: ({ children }) => <h2 className="text-sm font-bold mb-1.5 mt-1">{children}</h2>,
              h3: ({ children }) => <h3 className="text-sm font-semibold mb-1 mt-1">{children}</h3>,
              a: ({ href, children }) => (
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
            }}
          >
            {message.content}
          </ReactMarkdown>
        )}
        {message.isStreaming && !message.content && (
          <span className="inline-flex gap-1 mt-1">
            <span className="w-1.5 h-1.5 rounded-full bg-current animate-bounce [animation-delay:-0.3s]" />
            <span className="w-1.5 h-1.5 rounded-full bg-current animate-bounce [animation-delay:-0.15s]" />
            <span className="w-1.5 h-1.5 rounded-full bg-current animate-bounce" />
          </span>
        )}
        {message.isStreaming && message.content && (
          <span className="inline-block w-0.5 h-3.5 bg-current ml-0.5 animate-pulse align-text-bottom" />
        )}
      </div>
    </div>
  );
}

function ConversationList({
  conversations,
  onSelect,
  onDelete,
}: {
  conversations: ConversationRecord[];
  onSelect: (c: ConversationRecord) => void;
  onDelete: (id: string) => void;
}) {
  if (conversations.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-center px-4">
        <Clock className="size-6 text-muted-foreground/40" />
        <p className="text-xs text-muted-foreground">No conversations yet</p>
      </div>
    );
  }
  return (
    <div className="px-2 py-2 space-y-0.5">
      {conversations.map((conv) => (
        <div
          key={conv.id}
          className="group flex items-start gap-2 px-2 py-2.5 rounded-lg hover:bg-accent/50 cursor-pointer transition-colors"
          onClick={() => onSelect(conv)}
        >
          <MessageSquare className="size-3.5 text-muted-foreground shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <div className="text-sm truncate leading-snug">{conv.title}</div>
            <div className="text-xs text-muted-foreground mt-0.5">
              {formatRelativeTime(conv.updatedAt)} · {conv.messages.length} msg
            </div>
          </div>
          <button
            type="button"
            className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-destructive/20 hover:text-destructive transition-all shrink-0 mt-0.5"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(conv.id);
            }}
            title="Delete conversation"
          >
            <Trash2 className="size-3" />
          </button>
        </div>
      ))}
    </div>
  );
}

function buildConversationMarkdown(messages: AiMessage[]): string {
  lines.push('');
  lines.push('---');
  lines.push('');
  for (const msg of messages) {
    if (msg.isStreaming || msg.isError) continue;
    if (msg.role === 'user') {
      lines.push(`**我：** ${msg.content}`);
    } else {
      lines.push(`**Claude：**`);
      lines.push('');
      lines.push(msg.content);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function AiChatPanel({ onClose }: AiChatPanelProps) {
  const {
    messages,
    isStreaming,
    cliStatus,
    send,
    conversations,
    loadConversation,
    newConversation,
    deleteConversation,
  } = useAiChat();
  const [input, setInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const inConversation = messages.length > 0;

  const handleSaveToKnowledge = useCallback(async () => {
    if (saving || messages.length === 0) return;
    setSaving(true);
    try {
      const title =
        messages.find((m) => m.role === 'user')?.content.slice(0, 60) ?? 'AI 对话';
      const content = buildConversationMarkdown(messages);
      await invoke('create_knowledge_item', {
        title,
        summary: null,
        content,
        knowledgeGroupId: null,
        sourceKind: 'ai_conversation',
        status: 'active',
        tags: ['ai-chat'],
        sourceClipboardId: null,
      });
      setSavedOk(true);
      setTimeout(() => setSavedOk(false), 2000);
    } catch (e) {
      console.error('Failed to save conversation:', e);
    } finally {
      setSaving(false);
    }
  }, [saving, messages]);

  // Reset context attachment when note changes
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSend = useCallback(async () => {
    const text = input.trim();
    if (!text || isStreaming) return;
    setInput('');
    await send(text);
  }, [input, isStreaming, send]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend]
  );

  // Not installed state
  if (cliStatus && !cliStatus.installed) {
    return (
      <div className="flex flex-col h-full">
        <PanelHeader
          onClose={onClose}
          onBack={inConversation ? newConversation : undefined}
          inConversation={inConversation}
          onNew={newConversation}
          onSave={handleSaveToKnowledge}
          saving={saving}
          savedOk={savedOk}
        />
        <div className="flex-1 flex flex-col items-center justify-center gap-3 px-5 text-center">
          <AlertCircle className="size-8 text-muted-foreground" />
          <div>
            <p className="text-sm font-medium mb-1">Claude CLI not installed</p>
            <p className="text-xs text-muted-foreground mb-3">
              Install Claude Code to use AI features
            </p>
            <code className="text-xs bg-muted px-2 py-1 rounded font-mono">
              brew install --cask claude-code
            </code>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <PanelHeader
        onClose={onClose}
        onBack={inConversation ? newConversation : undefined}
        inConversation={inConversation}
        onNew={newConversation}
        onSave={handleSaveToKnowledge}
        saving={saving}
        savedOk={savedOk}
      />

      {/* Conversation history list */}
      {!inConversation && (
        <div className="flex-1 overflow-y-auto min-h-0">
          <ConversationList
            conversations={conversations}
            onSelect={loadConversation}
            onDelete={deleteConversation}
          />
        </div>
      )}

      {/* Messages */}
      {inConversation && (
        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3 min-h-0">
          {messages.map((msg) => (
            <MessageBubble key={msg.id} message={msg} />
          ))}
          <div ref={messagesEndRef} />
        </div>
      )}

      {/* Input area */}
      <div className="shrink-0 border-t px-3 py-2">
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            className="flex-1 min-h-9 max-h-30 resize-none text-sm bg-transparent outline-none placeholder:text-muted-foreground leading-relaxed py-1.5"
            placeholder={
              isStreaming ? 'Claude is thinking…' : 'Ask Claude about your knowledge base…'
            }
            value={input}
            disabled={isStreaming}
            rows={1}
            onChange={(e) => {
              setInput(e.target.value);
              // Auto-resize
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
            }}
            onKeyDown={handleKeyDown}
          />
          <button
            type="button"
            disabled={!input.trim() || isStreaming}
            className={cn(
              'p-1.5 rounded-lg transition-colors shrink-0 mb-0.5',
              input.trim() && !isStreaming
                ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                : 'bg-muted text-muted-foreground cursor-default'
            )}
            onClick={handleSend}
          >
            {isStreaming ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Send className="size-3.5" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
function PanelHeader({
  onClose,
  onBack,
  inConversation,
  onNew,
  onSave,
  saving,
  savedOk,
}: {
  onClose: () => void;
  onBack?: () => void;
  inConversation: boolean;
  onNew: () => void;
  onSave: () => void;
  saving: boolean;
  savedOk: boolean;
}) {
  return (
    <div className="flex items-center gap-2 px-3 h-9 border-b shrink-0">
      {inConversation ? (
        <button
          type="button"
          className="p-1 rounded hover:bg-accent/50 text-muted-foreground hover:text-foreground transition-colors shrink-0"
          onClick={onBack}
          title="Back to conversations"
        >
          <ArrowLeft className="size-3.5" />
        </button>
      ) : (
        <Bot className="size-3.5 text-primary shrink-0" />
      )}
      <span className="text-sm font-medium flex-1">
        {inConversation ? 'AI Assistant' : 'Conversations'}
      </span>

      {/* New conversation button – visible when viewing history */}
      {!inConversation && (
        <button
          type="button"
          className="p-1 rounded hover:bg-accent/50 text-muted-foreground hover:text-foreground transition-colors"
          onClick={onNew}
          title="New conversation"
        >
          <Plus className="size-3.5" />
        </button>
      )}

      {/* Save to knowledge base – visible when in conversation */}
      {inConversation && (
        <button
          type="button"
          className={cn(
            'p-1 rounded transition-colors',
            savedOk
              ? 'text-green-500'
              : 'hover:bg-accent/50 text-muted-foreground hover:text-foreground'
          )}
          onClick={onSave}
          disabled={saving || savedOk}
          title="Save conversation to knowledge base"
        >
          {savedOk ? (
            <Check className="size-3.5" />
          ) : (
            <BookmarkPlus className="size-3.5" />
          )}
        </button>
      )}

      <button
        type="button"
        className="p-1 rounded hover:bg-accent/50 text-muted-foreground hover:text-foreground transition-colors"
        onClick={onClose}
        title="Close AI panel"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

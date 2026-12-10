import { ChevronRight, CircleAlert, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ToolActivityBlock } from '@/hooks/useAiChat';

// Adapted from OpenCode v2.4.4 session-ui: tools/context-group-label.ts and
// timeline-next/tools/context-group.tsx. Copyright (c) 2025 opencode, see licenses/OpenCode-MIT.txt.
type ActivityKind = 'knowledge' | 'clipboard' | 'noteWrite' | 'clipboardWrite' | 'skill' | 'other';

const toolKinds = new Map<string, ActivityKind>([
  ['search_knowledge', 'knowledge'],
  ['count_knowledge_notes', 'knowledge'],
  ['list_knowledge_notes', 'knowledge'],
  ['list_knowledge_groups', 'knowledge'],
  ['get_knowledge', 'knowledge'],
  ['search_clipboard', 'clipboard'],
  ['get_clipboard_text', 'clipboard'],
  ['create_knowledge', 'noteWrite'],
  ['update_knowledge', 'noteWrite'],
  ['copy_text', 'clipboardWrite'],
  ['skill', 'skill'],
]);

export function ChatToolActivity({
  tools,
  streaming,
}: {
  tools: ToolActivityBlock[];
  streaming: boolean;
}) {
  const { t } = useTranslation();
  const entries = tools.map(({ id, name, status }) => {
    const tool = name.replace(/^clipo[_.-]/, '');
    const kind = toolKinds.get(tool) ?? 'other';
    return {
      id,
      name,
      kind,
      status: !streaming && status === 'running' ? 'interrupted' : status,
    };
  });
  const running = new Set(
    entries.filter((entry) => entry.status === 'running').map((entry) => entry.kind)
  );
  const completed = new Set(
    entries.filter((entry) => entry.status === 'done').map((entry) => entry.kind)
  );
  const failed = new Set(
    entries
      .filter(({ kind, status }) => {
        if (status !== 'failed' || kind === 'other') return false;
        return (
          kind === 'noteWrite' || kind === 'clipboardWrite' || (!streaming && !completed.has(kind))
        );
      })
      .map(({ kind }) => kind)
  );
  // The group label counts calls and names each activity once. The rows keep their individual statuses.
  const titles = [...completed].map((kind) => t(`chat.activity.${kind}.done`));
  let title = titles.join(' · ') || t('chat.activity.finished');
  if (running.size === 1) {
    title = t(`chat.activity.${[...running][0]}.running`);
  } else if (running.size > 1) {
    title = t('chat.activity.running');
  }
  const summary = [title, t('chat.activity.callCount', { count: entries.length })].join(' · ');

  return (
    <div className="mb-2 space-y-2">
      <details className="group w-fit max-w-full rounded-lg border border-border/70 bg-muted/35 text-xs text-muted-foreground">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-2.5 py-1.5 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-3.5 shrink-0 group-open:rotate-90" aria-hidden="true" />
          <span className="min-w-0 wrap-anywhere" aria-live="polite">
            {summary}
          </span>
          {running.size > 0 && (
            <LoaderCircle
              className="size-3.5 shrink-0 motion-safe:animate-spin"
              aria-hidden="true"
            />
          )}
          <span className="sr-only"> {t('chat.activity.details')}</span>
        </summary>
        <ul className="space-y-1 border-t border-border/70 px-2.5 py-2">
          {entries.map(({ id, name, status }) => (
            <li key={id} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <code className="wrap-anywhere">{name}</code>
              <span>{t(`chat.activity.status.${status}`)}</span>
            </li>
          ))}
        </ul>
      </details>
      {[...failed].map((kind) => (
        <p key={kind} role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {t(`chat.activity.${kind}.failed`)}
        </p>
      ))}
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

export interface KnowledgeWritePreview {
  id: string;
  turn: number;
  operation:
    | { kind: 'copy_text'; text: string }
    | {
        kind: 'create_knowledge';
        group_id: number;
        group_name: string;
        title: string;
        content: string;
      }
    | { kind: 'update_knowledge'; id: number; title: string; original: string; content: string };
}

interface Props {
  preview: KnowledgeWritePreview;
  onReply: (approved: boolean) => void;
  busy?: boolean;
  blockApproval?: boolean;
  error?: string;
}

export function KnowledgeWriteApproval({ preview, onReply, busy, blockApproval, error }: Props) {
  const { t } = useTranslation();
  const { operation } = preview;
  return (
    <div className="shrink-0 px-3 pb-2 sm:px-6">
      <section
        aria-label={t('chat.approval.label')}
        className="mx-auto max-w-3xl space-y-3 rounded-2xl border border-border bg-card p-3 shadow-sm"
      >
        <div aria-live="polite">
          <p className="text-sm font-semibold">{t(`chat.approval.${operation.kind}.title`)}</p>
          {'title' in operation && (
            <p className="wrap-anywhere text-sm text-muted-foreground">{operation.title}</p>
          )}
          {operation.kind === 'create_knowledge' && (
            <p className="wrap-anywhere text-xs text-muted-foreground">
              {t('chat.approval.group', { group: operation.group_name })}
            </p>
          )}
        </div>
        <div
          role="region"
          aria-label={t('chat.approval.content')}
          tabIndex={0}
          className="max-h-[min(10rem,30dvh)] space-y-2 overflow-auto overscroll-contain rounded-lg border border-border bg-muted/40 p-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {operation.kind === 'update_knowledge' && (
            <div>
              <p className="text-xs font-medium text-muted-foreground">
                {t('chat.approval.before')}
              </p>
              <pre className="whitespace-pre-wrap wrap-anywhere text-xs">{operation.original}</pre>
            </div>
          )}
          <div>
            <p className="text-xs font-medium text-muted-foreground">
              {t(
                operation.kind === 'update_knowledge'
                  ? 'chat.approval.after'
                  : 'chat.approval.content'
              )}
            </p>
            <pre className="whitespace-pre-wrap wrap-anywhere text-xs">
              {operation.kind === 'copy_text' ? operation.text : operation.content}
            </pre>
          </div>
        </div>
        {blockApproval && (
          <p role="status" className="text-xs">
            {t('chat.approval.closeEditor')}
          </p>
        )}
        {error && (
          <p role="alert" className="wrap-anywhere text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={busy}
            onClick={() => onReply(false)}
          >
            {t('chat.approval.decline')}
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={busy || blockApproval}
            onClick={() => onReply(true)}
          >
            {t(`chat.approval.${operation.kind}.confirm`)}
          </Button>
        </div>
      </section>
    </div>
  );
}

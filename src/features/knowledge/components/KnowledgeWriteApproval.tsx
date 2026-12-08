import { useTranslation } from 'react-i18next';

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
    <section
      aria-label={t('chat.approval.label')}
      className="shrink-0 space-y-2 border-t bg-muted/50 px-3 py-2"
    >
      <div aria-live="polite">
        <p className="text-sm font-semibold">{t(`chat.approval.${operation.kind}.title`)}</p>
        {'title' in operation && <p className="wrap-break-word text-sm">{operation.title}</p>}
        {operation.kind === 'create_knowledge' && (
          <p className="text-xs text-muted-foreground">
            {t('chat.approval.group', { group: operation.group_name })}
          </p>
        )}
      </div>
      <div className="max-h-40 overflow-auto space-y-2 rounded-md border bg-background p-2">
        {operation.kind === 'update_knowledge' && (
          <div>
            <p className="text-xs font-medium">{t('chat.approval.before')}</p>
            <pre className="whitespace-pre-wrap wrap-anywhere text-xs">{operation.original}</pre>
          </div>
        )}
        <div>
          <p className="text-xs font-medium">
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
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          className="min-h-9 rounded-md border px-3 text-sm"
          onClick={() => onReply(false)}
        >
          {t('chat.approval.decline')}
        </button>
        <button
          type="button"
          disabled={busy || blockApproval}
          className="min-h-9 rounded-md bg-primary px-3 text-sm text-primary-foreground"
          onClick={() => onReply(true)}
        >
          {t(`chat.approval.${operation.kind}.confirm`)}
        </button>
      </div>
    </section>
  );
}

import { FileText, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { ChatAttachment } from '../chatAttachments';

export function ChatAttachmentCards({
  attachments,
  onRemove,
}: {
  attachments: readonly ChatAttachment[];
  onRemove?: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (!attachments.length) return null;
  return (
    <ul
      aria-label={t('chat.attachments')}
      className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto p-0.5"
    >
      {attachments.map((file) => (
        <li
          key={file.id}
          className="flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border bg-muted/45 px-1.5 py-1 text-xs"
        >
          {file.mime.startsWith('image/') ? (
            <img className="size-8 shrink-0 rounded object-cover" src={file.uri} alt="" />
          ) : (
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="max-w-44 truncate" title={file.name}>
            {file.name}
          </span>
          {onRemove && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="shrink-0"
              aria-label={t('chat.removeAttachment', { name: file.name })}
              onClick={() => onRemove(file.id)}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

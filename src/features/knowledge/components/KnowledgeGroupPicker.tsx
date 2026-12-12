import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Folder } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { KnowledgeGroup } from '@/types';

export function KnowledgeGroupPicker({
  groups,
  onChoose,
  onCancel,
}: {
  groups: KnowledgeGroup[];
  onChoose: (groupId: number) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!groups.length) {
    return (
      <div className="flex items-center gap-2 border-b border-border/40 px-3 py-2 text-xs">
        <span className="flex-1">{t('knowledge.addGroupToImport')}</span>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t('settings.cancel')}
        </Button>
      </div>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving.current) onCancel();
      }}
    >
      <DialogContent className="w-sm">
        <DialogHeader>
          <DialogTitle>{t('knowledge.chooseGroup')}</DialogTitle>
          <DialogDescription>{t('knowledge.chooseGroupDescription')}</DialogDescription>
        </DialogHeader>
        <div className="max-h-60 space-y-1 overflow-y-auto" aria-busy={busy}>
          {groups.map((group) => (
            <Button
              key={group.id}
              type="button"
              variant="ghost"
              className="w-full justify-start"
              data-group-id={group.id}
              disabled={busy}
              onClick={async () => {
                if (saving.current) return;
                saving.current = true;
                setBusy(true);
                setFailed(false);
                try {
                  await onChoose(group.id);
                } catch {
                  setFailed(true);
                } finally {
                  saving.current = false;
                  setBusy(false);
                }
              }}
            >
              <Folder aria-hidden="true" /> <span className="truncate">{group.name}</span>
            </Button>
          ))}
        </div>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {t('knowledge.saveFailed')}
          </p>
        )}
        <DialogFooter className="flex-row justify-end py-3">
          <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
            {t('settings.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import type { KnowledgeGroup } from '@/types';

export type SelectionTarget = {
  text: string;
  focus: () => void;
  replace: (value: string) => boolean;
};
type Target =
  | { kind: 'daily'; group: KnowledgeGroup; created: (id: number) => void }
  | { kind: 'selection'; selection: SelectionTarget; authorized: () => boolean; title: string };
type Proposal = { token: string; title: string | null; text: string };

export function WorkspaceProposal({ target, close }: { target: Target; close: () => void }) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<Proposal>();
  const [failed, setFailed] = useState('');
  const fail = (error: unknown) => {
    const code = String(error);
    setFailed(/^[a-z_]{1,30}$/.test(code) ? code : 'request_failed');
  };
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const applied = useRef(false);
  const daily = target.kind === 'daily';
  const group = daily ? target.group.id : undefined;
  const name = daily ? target.group.name : undefined;
  const text = daily ? undefined : target.selection.text;
  useEffect(() => {
    const request = crypto.randomUUID();
    mounted.current = true;
    let active = true;
    const input = daily ? { kind: 'daily', group, name } : { kind: 'selection', text };
    // Strict Mode remounts effects. Skip dispatch when this instance has already closed.
    queueMicrotask(() => {
      if (!active) return;
      void invoke<Proposal>('workspace_preview', { request, target: input }).then(
        (result) => {
          if (active) setPreview(result);
        },
        (error) => {
          if (active) fail(error);
        }
      );
    });
    return () => {
      mounted.current = false;
      active = false;
      void invoke('workspace_cancel', { request }).catch(() => {});
    };
  }, [daily, group, name, text]);

  const confirm = async () => {
    if (!preview || busy || failed) return;
    setBusy(true);
    try {
      const id = await invoke<number | null>('workspace_confirm', { token: preview.token });
      if (!mounted.current) return;
      if (target.kind === 'daily') {
        if (!id) throw new Error('missing note');
        target.created(id);
      } else if (!target.authorized() || !target.selection.replace(preview.text)) {
        throw new Error('stale');
      }
      applied.current = target.kind === 'selection';
      close();
    } catch (error) {
      if (mounted.current) {
        fail(error);
        setBusy(false);
      }
    }
  };
  const same = !daily && preview?.text === text;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        className={daily ? 'w-sm' : undefined}
        onCloseAutoFocus={(e) => {
          if (applied.current && target.kind === 'selection') {
            e.preventDefault();
            requestAnimationFrame(target.selection.focus);
          }
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>{daily ? t('plugins.createDaily') : target.title}</DialogTitle>
          <DialogDescription className="break-all">
            {daily ? name : t('plugins.draftOnly')}
          </DialogDescription>
        </DialogHeader>
        {failed ? (
          <p role="alert" className="text-sm text-destructive">
            {t('plugins.stale')} ({failed})
          </p>
        ) : preview ? (
          <>
            {!daily && (
              <>
                <span className="text-xs text-muted-foreground">{t('plugins.before')}</span>
                <pre className="max-h-[20vh] overflow-auto rounded bg-muted p-3 text-xs">
                  {text}
                </pre>
              </>
            )}
            <span className="text-xs text-muted-foreground">
              {daily ? preview.title : t('plugins.after')}
            </span>
            <pre className="max-h-[30vh] overflow-auto rounded bg-muted p-3 text-xs">
              {preview.text}
            </pre>
            {same && (
              <p role="status" className="text-sm">
                {t('plugins.unchanged')}
              </p>
            )}
          </>
        ) : (
          <p role="status">{t('knowledge.loading')}</p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            {t('settings.cancel')}
          </Button>
          <Button
            type="button"
            disabled={!preview || !!failed || busy || same}
            onClick={() => void confirm()}
          >
            {t(daily ? 'plugins.create' : 'plugins.apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

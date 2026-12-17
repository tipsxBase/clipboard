import type { LocalPlugin } from './localStore';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/useToast';
import type { ClipboardItem } from '@/types';

export function PluginPreview({
  item,
  local,
  close,
  done,
}: {
  item: ClipboardItem;
  local?: LocalPlugin;
  close: () => void;
  done?: () => void;
}) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [preview, setPreview] = useState<{ token: string; text: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const pluginId = local?.id,
    digest = local?.digest;
  useEffect(() => {
    const token = crypto.randomUUID();
    let active = true;
    setPreview(null);
    setFailed(false);
    void invoke<string>('plugin_preview', {
      token,
      id: item.id,
      text: item.content,
      ...(pluginId && { local: { id: pluginId, digest } }),
    }).then(
      (text) => {
        if (active) setPreview({ token, text });
      },
      () => {
        if (active) setFailed(true);
      }
    );
    return () => {
      active = false;
      void invoke('plugin_cancel', { token }).catch(() => {});
    };
  }, [item.id, item.content, pluginId, digest]);

  const copy = async () => {
    if (!preview || saving) return;
    setSaving(true);
    try {
      await invoke('plugin_confirm', { token: preview.token });
      showToast(t('quickActions.copiedResult'));
      close();
      done?.();
    } catch {
      setSaving(false);
      setFailed(true);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>{local ? local.name + ' · ' + local.id : t('plugins.format')}</DialogTitle>
          <DialogDescription>{t('plugins.preview')}</DialogDescription>
        </DialogHeader>
        {failed ? (
          <p role="alert" className="text-sm text-destructive">
            {t(local ? 'plugins.localFailed' : 'plugins.invalidText')}
          </p>
        ) : preview ? (
          <pre className="max-h-[50vh] overflow-auto rounded-md bg-muted p-3 text-xs">
            {preview.text}
          </pre>
        ) : (
          <p role="status">{t(local ? 'plugins.processing' : 'plugins.running')}</p>
        )}
        <DialogFooter>
          <Button disabled={saving} variant="outline" onClick={close}>
            {t('settings.cancel')}
          </Button>
          <Button disabled={!preview || failed || saving} onClick={() => void copy()}>
            {t('plugins.copy')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

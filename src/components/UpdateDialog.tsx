import { useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CircleArrowUp,
  Download,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useUpdater, type UpdatePhase, type UpdateStatus } from '@/hooks/useUpdater';
import { cn } from '@/lib/utils';

function formatDownloadSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.floor(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function progressText({ downloaded, total, percent }: UpdateStatus) {
  if (!downloaded) return '';
  const size = formatDownloadSize(downloaded);
  if (!total) return size;
  return `${size} / ${formatDownloadSize(total)} · ${percent ? percent + '%' : '<1%'}`;
}

function DownloadRing({ status, label }: { status: UpdateStatus; label: string }) {
  const value = status.total ? Math.min(100, (status.downloaded / status.total) * 100) : null;
  return (
    <svg
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : status.percent}
      aria-valuetext={label}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      className={cn('size-[22px] -rotate-90', value === null && 'motion-safe:animate-spin')}
    >
      <circle cx="12" cy="12" r="9" opacity="0.2" />
      <circle
        cx="12"
        cy="12"
        r="9"
        pathLength="100"
        strokeDasharray="100"
        strokeDashoffset={100 - (value ?? 28)}
        strokeLinecap="round"
        className="motion-safe:transition-[stroke-dashoffset]"
      />
    </svg>
  );
}

const actions = {
  idle: ['check', RefreshCw],
  current: ['check', RefreshCw],
  checking: ['checking', LoaderCircle],
  available: ['downloadNow', Download],
  downloading: ['downloading', Download],
  verifying: ['verifying', ShieldCheck],
  ready: ['installUpdate', CircleArrowUp],
  installing: ['installing', LoaderCircle],
  checkFailed: ['checkFailed', RotateCcw],
  downloadFailed: ['downloadFailed', RotateCcw],
  installFailed: ['installFailed', RotateCcw],
} as const satisfies Record<UpdatePhase, readonly [string, typeof RefreshCw]>;

export function UpdateControl({ onDialogChange }: { onDialogChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const { status, prompt, notice, activate, confirm, dismiss } = useUpdater();
  const { phase, version } = status;
  const [key, Icon] = actions[phase];
  const spinning = phase === 'checking' || phase === 'installing';
  const busy = spinning || phase === 'downloading' || phase === 'verifying';
  const failed = phase === 'checkFailed' || phase === 'downloadFailed' || phase === 'installFailed';
  const label =
    phase === 'downloading'
      ? status.downloaded
        ? `${t('updater.downloading')} · ${progressText(status)}`
        : t('updater.preparingDownload')
      : t('updater.' + key, { version });
  const installing = prompt === 'install';

  useLayoutEffect(() => {
    onDialogChange(prompt !== null);
  }, [onDialogChange, prompt]);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        data-update-phase={phase}
        title={label}
        aria-label={label}
        aria-disabled={busy}
        className={cn(
          'text-muted-foreground',
          (phase === 'available' || phase === 'downloading') && 'bg-primary/10 text-primary',
          phase === 'ready' && 'bg-green-500/10 text-green-700 dark:text-green-400',
          failed && 'text-destructive',
          busy && 'cursor-default'
        )}
        onClick={activate}
      >
        {phase === 'downloading' ? (
          <DownloadRing status={status} label={label} />
        ) : (
          <Icon
            className={cn('size-[18px]', spinning && 'motion-safe:animate-spin')}
            aria-hidden="true"
          />
        )}
      </Button>
      {notice && !prompt && (
        <div
          role="status"
          className="pointer-events-none absolute bottom-0 left-full z-50 ml-2 w-max max-w-xs rounded-lg bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10"
        >
          {t(notice)}
        </div>
      )}
      <Dialog open={prompt !== null} onOpenChange={(open) => !open && dismiss()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {t(installing ? 'updater.readyTitle' : 'updater.downloadTitle', { version })}
            </DialogTitle>
            <DialogDescription>
              {t(installing ? 'updater.readyDescription' : 'updater.downloadDescription')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={dismiss}>
              {t(installing ? 'updater.later' : 'updater.cancel')}
            </Button>
            <Button onClick={confirm}>
              {t(installing ? 'updater.installRestart' : 'updater.confirmDownload')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

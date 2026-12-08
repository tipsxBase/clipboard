import { useEffect, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Copy, Download, Film, Pause, Play, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

type PreviewStatus =
  | { stage: 'finishing' | 'saving' }
  | { stage: 'ready'; path: string }
  | { stage: 'failed'; message: string };
type Action = 'copy' | 'save' | 'dismiss';

function formatTime(time: number) {
  const seconds = Math.floor(time);
  const minutes = Math.floor(seconds / 60);
  const parts =
    minutes >= 60
      ? [Math.floor(minutes / 60), minutes % 60, seconds % 60]
      : [minutes, seconds % 60];
  return parts.map((part) => String(part).padStart(2, '0')).join(':');
}

export default function RecordingPreview() {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [source, setSource] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState(false);
  const [actionError, setActionError] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState<'copied' | 'saved' | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [resolution, setResolution] = useState('');
  const [discardOpen, setDiscardOpen] = useState(false);

  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    const loadPreview = async () => {
      try {
        const status = await invoke<PreviewStatus>('get_screen_recording_status');
        if (disposed) return;
        // Once the recording is ready, keep its source mounted while native file dialogs are open.
        if (status.stage === 'ready') {
          setSource(convertFileSrc(status.path));
        } else if (status.stage === 'failed') {
          setRecordingError(status.message);
        } else {
          timer = window.setTimeout((): void => {
            void loadPreview();
          }, 250);
        }
      } catch {
        if (!disposed) setLoadError(true);
      }
    };
    void loadPreview();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [loadAttempt]);

  useEffect(() => {
    const subscription = listen('screen-recording-preview-close', () => setDiscardOpen(true));
    return () => void subscription.then((dispose) => dispose()).catch(console.error);
  }, []);

  const runAction = async (next: Action) => {
    setAction(next);
    setActionError('');
    setNotice(null);
    try {
      if (next === 'copy') {
        await invoke('copy_screen_recording');
        setNotice('copied');
      } else if (next === 'save') {
        if (await invoke<boolean>('save_screen_recording')) setNotice('saved');
      } else {
        await invoke('dismiss_screen_recording');
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setAction(null);
    }
  };

  const togglePlayback = async () => {
    const video = videoRef.current;
    if (!video) return;
    setActionError('');
    if (playing) {
      video.pause();
      return;
    }
    try {
      await video.play();
    } catch {
      setActionError(t('screenshot.recordingPreviewPlaybackFailed'));
    }
  };

  const seek = (next: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = next;
    setPosition(next);
  };

  const playbackLabel = t(
    playing ? 'screenshot.pauseRecordingPreview' : 'screenshot.playRecordingPreview'
  );
  const timeLabel = `${formatTime(position)} / ${formatTime(duration)}`;
  const unavailable = mediaError || !source || duration <= 0;
  const busy = action !== null;
  const noticeKey =
    notice === 'copied' ? 'screenshot.recordingCopied' : 'screenshot.recordingSaved';

  return (
    <main className="flex h-dvh min-h-0 flex-col overflow-auto bg-background text-foreground">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b px-4 py-3 sm:px-6">
        <h1 className="flex items-center gap-2 text-sm font-semibold">
          <Film aria-hidden className="size-4 text-muted-foreground" />
          {t('screenshot.recordingPreview')}
        </h1>
        {source && (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {resolution ? `MP4 · ${resolution}` : 'MP4'}
          </span>
        )}
      </header>

      <section
        aria-label={t('screenshot.recordingPreview')}
        className="flex min-h-36 flex-1 flex-col gap-2 px-4 pt-4 sm:px-6"
      >
        <div className="relative grid min-h-0 flex-1 place-items-center overflow-hidden rounded-xl bg-neutral-950">
          {source && (
            <video
              ref={videoRef}
              aria-label={t('screenshot.recordingPreview')}
              className="absolute inset-0 size-full object-contain"
              src={source}
              preload="metadata"
              playsInline
              onLoadedMetadata={({ currentTarget: video }) => {
                setResolution(`${video.videoWidth} × ${video.videoHeight}`);
                setDuration(Number.isFinite(video.duration) ? video.duration : 0);
              }}
              onDurationChange={({ currentTarget: video }) => {
                setDuration(Number.isFinite(video.duration) ? video.duration : 0);
              }}
              onTimeUpdate={({ currentTarget: video }) => setPosition(video.currentTime)}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onError={() => {
                setMediaError(true);
                setPlaying(false);
              }}
            />
          )}
          {(!source || mediaError) && (
            <div className="relative max-w-md space-y-2 px-4 text-center text-sm text-neutral-200">
              {mediaError ? (
                <p role="alert">{t('screenshot.recordingPreviewPlaybackFailed')}</p>
              ) : loadError ? (
                <>
                  <p role="alert">{t('screenshot.recordingStatusUnavailable')}</p>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-9 text-foreground"
                    onClick={() => {
                      setLoadError(false);
                      setLoadAttempt((number) => number + 1);
                    }}
                  >
                    {t('screenshot.retryRecordingPreview')}
                  </Button>
                </>
              ) : recordingError !== null ? (
                <div role="alert">
                  <p>{t('screenshot.recordingFailed')}</p>
                  {recordingError && <p className="wrap-anywhere">{recordingError}</p>}
                </div>
              ) : (
                <p role="status">{t('screenshot.recordingFinishing')}</p>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3 pb-2">
          <Button
            type="button"
            variant="outline"
            size="icon-lg"
            className="cursor-pointer"
            aria-label={playbackLabel}
            title={playbackLabel}
            disabled={unavailable}
            onClick={() => void togglePlayback()}
          >
            {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
          </Button>
          <input
            type="range"
            className="h-9 min-w-0 flex-1 cursor-pointer accent-foreground focus-visible:rounded-md focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50"
            aria-label={t('screenshot.recordingPreviewTimeline')}
            aria-valuetext={timeLabel}
            min={0}
            max={duration}
            step="any"
            value={position}
            disabled={unavailable}
            onChange={(event) => seek(Number(event.currentTarget.value))}
          />
          <span aria-hidden className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {timeLabel}
          </span>
        </div>
      </section>

      <footer className="shrink-0 border-t bg-muted/35 px-4 py-3 sm:px-6">
        {actionError && (
          <p role="alert" className="mb-2 text-sm wrap-anywhere text-destructive">
            {actionError}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {source && (
            <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="lg"
                  className="cursor-pointer"
                  disabled={busy}
                >
                  <Trash2 aria-hidden />
                  {t('screenshot.discardRecording')}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t('screenshot.confirmDiscardRecording')}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t('screenshot.discardRecordingDescription')}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t('screenshot.keepRecording')}</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() => void runAction('dismiss')}
                  >
                    {t('screenshot.discardRecording')}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          <div role="status" className="text-sm text-muted-foreground">
            {notice ? t(noticeKey) : null}
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            {source && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="cursor-pointer"
                  disabled={busy}
                  onClick={() => void runAction('copy')}
                >
                  <Copy aria-hidden />
                  {t(
                    action === 'copy' ? 'screenshot.copyingRecording' : 'screenshot.copyRecording'
                  )}
                </Button>
                <Button
                  type="button"
                  size="lg"
                  className="cursor-pointer hover:bg-primary/85"
                  disabled={busy}
                  onClick={() => void runAction('save')}
                >
                  <Download aria-hidden />
                  {t(action === 'save' ? 'screenshot.savingRecording' : 'screenshot.saveRecording')}
                </Button>
              </>
            )}
            {recordingError !== null && (
              <Button
                type="button"
                size="lg"
                disabled={busy}
                onClick={() => void runAction('dismiss')}
              >
                {t('screenshot.closeRecording')}
              </Button>
            )}
          </div>
        </div>
      </footer>
    </main>
  );
}

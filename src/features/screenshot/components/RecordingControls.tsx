import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Pause, Play, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type Status =
  | { stage: 'starting' | 'finishing' | 'ready' | 'saving' }
  | { stage: 'recording' | 'pausing' | 'paused' | 'resuming'; elapsed_ms: number }
  | { stage: 'failed'; message: string };

type Action = 'stop' | 'pause' | 'resume' | 'save' | 'dismiss';

const commands: Record<Action, string> = {
  stop: 'stop_screen_recording',
  pause: 'set_screen_recording_paused',
  resume: 'set_screen_recording_paused',
  save: 'save_screen_recording',
  dismiss: 'dismiss_screen_recording',
};

function formatElapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const parts =
    minutes >= 60
      ? [Math.floor(minutes / 60), minutes % 60, seconds % 60]
      : [minutes, seconds % 60];
  return parts.map((part) => String(part).padStart(2, '0')).join(':');
}

export default function RecordingControls() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status>({ stage: 'starting' });
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    const refresh = async () => {
      try {
        const next = await invoke<Status>('get_screen_recording_status');
        if (!disposed) {
          setStatus(next);
          setStatusUnavailable(false);
        }
      } catch (error) {
        if (!disposed) {
          setStatusUnavailable(true);
          console.error('Unable to read recording status:', error);
        }
      } finally {
        if (!disposed)
          timer = window.setTimeout((): void => {
            void refresh();
          }, 250);
      }
    };
    void refresh();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, []);

  const act = async (next: Action) => {
    setAction(next);
    setError('');
    try {
      if (next === 'pause' || next === 'resume') {
        await invoke(commands[next], { paused: next === 'pause' });
        setStatus((previous) => {
          if (next === 'pause' && previous.stage === 'recording')
            return { ...previous, stage: 'pausing' };
          if (next === 'resume' && previous.stage === 'paused')
            return { ...previous, stage: 'resuming' };
          return previous;
        });
      } else {
        await invoke(commands[next]);
        if (next === 'stop') {
          setStatus((previous) => ('elapsed_ms' in previous ? { stage: 'finishing' } : previous));
        }
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setAction(null);
    }
  };

  const stage = status.stage;
  const active = 'elapsed_ms' in status;
  const toggleLabel =
    stage === 'paused' || stage === 'resuming'
      ? 'screenshot.resumeRecording'
      : 'screenshot.pauseRecording';
  const actionClass =
    'flex min-h-8 items-center justify-center gap-1.5 rounded-md bg-white px-3 font-medium text-neutral-950 hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-blue-400 disabled:opacity-50';
  const secondaryClass =
    'min-h-8 rounded-md px-2 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-blue-400 disabled:opacity-50';
  const headline = {
    starting: 'screenshot.recordingStarting',
    recording: 'screenshot.recordingActive',
    paused: 'screenshot.recordingPaused',
    pausing: 'screenshot.recordingPausing',
    resuming: 'screenshot.recordingResuming',
    finishing: 'screenshot.recordingFinishing',
    ready: confirmingDiscard ? 'screenshot.confirmDiscardRecording' : 'screenshot.recordingReady',
    saving: 'screenshot.savingRecording',
    failed: 'screenshot.recordingFailed',
  }[stage];
  const detail = error || (status.stage === 'failed' ? status.message : '');

  return (
    <main className="flex h-dvh flex-col justify-center gap-1 bg-neutral-900 px-2.5 py-1.5 text-sm text-white">
      {active ? (
        <div className="flex min-h-8 items-center gap-2">
          <div role="status" className="sr-only">
            {statusUnavailable ? t('screenshot.recordingStatusUnavailable') : t(headline)}
          </div>
          <div className="flex flex-1 items-center gap-2">
            <span
              aria-hidden
              className={`size-2 rounded-full ${stage === 'recording' ? 'bg-red-500' : 'bg-amber-400'}`}
            />
            <div role="timer" className="font-mono tabular-nums">
              {formatElapsed(status.elapsed_ms)}
            </div>
          </div>
          <button
            type="button"
            aria-label={t(toggleLabel)}
            title={t(toggleLabel)}
            disabled={action !== null || (stage !== 'recording' && stage !== 'paused')}
            onClick={() => void act(stage === 'paused' ? 'resume' : 'pause')}
            className="grid size-8 shrink-0 place-items-center rounded-md bg-white/10 hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-blue-400 disabled:opacity-50"
          >
            {stage === 'paused' || stage === 'resuming' ? (
              <Play aria-hidden size={16} />
            ) : (
              <Pause aria-hidden size={16} />
            )}
          </button>
          <button
            type="button"
            className="flex min-h-8 shrink-0 items-center gap-1.5 rounded-md bg-red-500 px-2.5 font-medium text-white hover:bg-red-600 focus-visible:outline-2 focus-visible:outline-blue-400 disabled:opacity-50"
            disabled={action !== null}
            onClick={() => void act('stop')}
          >
            <Square aria-hidden size={12} className="fill-current" />
            {t('screenshot.stopRecording')}
          </button>
        </div>
      ) : (
        <div role="status" className="truncate text-xs font-medium">
          {statusUnavailable ? t('screenshot.recordingStatusUnavailable') : t(headline)}
        </div>
      )}
      {detail && (
        <div role="alert" title={detail} className="truncate text-xs text-red-300">
          {detail}
        </div>
      )}
      {(stage === 'ready' || stage === 'failed') && (
        <div className="flex justify-end gap-2">
          {stage === 'ready' && (
            <>
              <button
                type="button"
                className={secondaryClass}
                disabled={action !== null}
                onClick={() =>
                  confirmingDiscard ? void act('dismiss') : setConfirmingDiscard(true)
                }
              >
                {t('screenshot.discardRecording')}
              </button>
              <button
                type="button"
                className={actionClass}
                disabled={action !== null}
                onClick={() => (confirmingDiscard ? setConfirmingDiscard(false) : void act('save'))}
              >
                {t(confirmingDiscard ? 'screenshot.keepRecording' : 'screenshot.saveRecording')}
              </button>
            </>
          )}
          {stage === 'failed' && (
            <button
              type="button"
              className={secondaryClass}
              disabled={action !== null}
              onClick={() => void act('dismiss')}
            >
              {t('screenshot.closeRecording')}
            </button>
          )}
        </div>
      )}
    </main>
  );
}

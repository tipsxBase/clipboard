import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useTranslation } from 'react-i18next';
import { Check, X } from 'lucide-react';

type Stage = 'scrolling' | 'paused' | 'bottom' | 'partial';
type Action = 'stop' | 'resume' | 'confirm' | 'cancel';
type CaptureUi = { separateActions: boolean; actionsAbove: boolean; stage: Stage };
type Preview = { image: string; height: number };

export function ScrollingCaptureControls({ actionsOnly = false }: { actionsOnly?: boolean }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<Action | null>(null);
  const [failed, setFailed] = useState(false);
  const [ui, setUi] = useState<CaptureUi | null>(null);
  const [stage, setStage] = useState<Stage>('scrolling');
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewPane = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);

  useEffect(() => {
    const label = actionsOnly ? 'screenshot-scroll-actions' : 'screenshot-scroll-controls';
    const target = { kind: 'WebviewWindow', label } as const;
    const subscriptions: UnlistenFn[] = [];
    let cancelled = false;
    let receivedStageEvent = false;
    const subscribe = (subscription: Promise<UnlistenFn>) =>
      subscription.then((dispose) => {
        if (cancelled) dispose();
        else subscriptions.push(dispose);
      });
    const acceptPreview = (frame: Preview | null) => {
      if (frame && !cancelled) {
        setPreview((current) => (!current || frame.height > current.height ? frame : current));
      }
    };
    const acceptStage = (next: Stage) => {
      if (!cancelled) {
        setStage(next);
        setPending((current) => (current === 'stop' || current === 'resume' ? null : current));
      }
    };
    const stageListener = subscribe(
      listen<Stage>(
        'scrolling-capture-stage',
        (event) => {
          receivedStageEvent = true;
          acceptStage(event.payload);
        },
        { target }
      )
    );
    const previewListener = actionsOnly
      ? Promise.resolve()
      : subscribe(
          listen<Preview>('scrolling-capture-preview', (event) => acceptPreview(event.payload), {
            target,
          })
        ).then(() => invoke<Preview | null>('get_scrolling_capture_preview').then(acceptPreview));
    void Promise.all([
      previewListener,
      stageListener.then(async () => {
        const snapshot = await invoke<CaptureUi>('get_scrolling_capture_ui');
        if (!cancelled && snapshot) {
          setUi(snapshot);
          if (!receivedStageEvent) acceptStage(snapshot.stage);
        }
      }),
    ]).catch(console.error);
    return () => {
      cancelled = true;
      subscriptions.forEach((dispose) => dispose());
    };
  }, [actionsOnly]);

  const act = async (action: Action) => {
    setPending(action);
    setFailed(false);
    try {
      await invoke('finish_scrolling_capture', { action });
    } catch (error) {
      console.error('Unable to control scrolling capture:', error);
      setPending(null);
      setFailed(true);
    }
  };

  const showActions = actionsOnly || !ui?.separateActions;
  const canToggleScrolling = stage === 'scrolling' || stage === 'paused';
  const toggleAction = stage !== 'scrolling' ? 'resume' : 'stop';
  const actionButton =
    'min-h-7 whitespace-nowrap rounded-md px-2.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50';

  return (
    <div className="flex h-[100dvh] flex-col bg-neutral-900 text-white">
      {showActions && (
        <div
          className={`flex shrink-0 items-center justify-start gap-1 px-1 ${actionsOnly ? 'h-full' : 'py-2'} ${actionsOnly && ui?.actionsAbove ? 'flex-col-reverse' : 'flex-col'}`}
        >
          <div className="flex w-full flex-wrap items-center justify-end gap-1">
            <button
              type="button"
              className={`${actionButton} min-w-[104px] bg-white text-neutral-950 hover:bg-neutral-200`}
              disabled={pending !== null || !canToggleScrolling}
              onClick={() => void act(toggleAction)}
            >
              {t(
                toggleAction === 'stop' ? 'screenshot.stopScrolling' : 'screenshot.resumeScrolling'
              )}
            </button>
            <button
              type="button"
              aria-label={t('screenshot.scrollCancel')}
              title={t('screenshot.scrollCancel')}
              className={`${actionButton} hover:bg-white/15`}
              disabled={pending === 'confirm' || pending === 'cancel'}
              onClick={() => void act('cancel')}
            >
              <X aria-hidden="true" size={16} />
            </button>
            <button
              type="button"
              aria-label={t('screenshot.scrollConfirm')}
              title={t('screenshot.scrollConfirm')}
              className={`${actionButton} hover:bg-white/15`}
              disabled={pending === 'confirm' || pending === 'cancel'}
              onClick={() => void act('confirm')}
            >
              <Check aria-hidden="true" size={16} />
            </button>
          </div>
          <span className="max-w-full truncate text-xs text-neutral-200" role="status">
            {t(
              failed
                ? 'screenshot.retryFinishScrolling'
                : stage === 'partial'
                  ? 'screenshot.scrollReviewPartial'
                  : stage === 'bottom'
                    ? 'screenshot.scrollCaptureBottom'
                    : stage === 'paused'
                      ? 'screenshot.scrollCapturePaused'
                      : 'screenshot.scrollPointerHint'
            )}
          </span>
        </div>
      )}
      {!actionsOnly && (
        <div
          ref={previewPane}
          className="hidden min-h-0 flex-1 overflow-y-auto border-t border-white/10 bg-neutral-950 p-2 [@media(min-height:150px)]:block"
          onScroll={({ currentTarget }) => {
            followEnd.current =
              currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight <
              24;
          }}
        >
          {preview ? (
            <img
              src={preview.image}
              alt={t('screenshot.scrollingPreview')}
              className="block w-full rounded-sm"
              draggable={false}
              onLoad={() => {
                const pane = previewPane.current;
                if (pane && followEnd.current) pane.scrollTop = pane.scrollHeight;
              }}
            />
          ) : (
            <p className="p-2 text-xs text-neutral-300">
              {t('screenshot.preparingScrollingPreview')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

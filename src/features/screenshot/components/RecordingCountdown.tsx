import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SelectionRect } from '@/lib/screenshot/types';

export function RecordingCountdown({
  selection,
  onCancel,
  onComplete,
}: {
  selection: SelectionRect;
  onCancel: () => void;
  onComplete: () => void;
}) {
  const { t } = useTranslation();
  const [remaining, setRemaining] = useState(3);
  const [deadline] = useState(() => Date.now() + 3000);

  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      const timeLeft = deadline - Date.now();
      if (timeLeft <= 0) {
        onComplete();
        return;
      }
      const next = Math.ceil(timeLeft / 1000);
      setRemaining(next);
      timer = window.setTimeout(tick, timeLeft - (next - 1) * 1000);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [deadline, onComplete]);

  const size = Math.max(108, Math.min(168, Math.min(selection.w, selection.h) * 0.85));
  const buttonClass =
    'rounded-md px-2 py-1 hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white';
  return (
    <div data-no-interaction className="absolute inset-0 z-50 cursor-default">
      <div
        role="group"
        aria-label={t('screenshot.recordingCountdown')}
        style={{
          left: selection.x + selection.w / 2,
          top: selection.y + selection.h / 2,
          width: size,
          height: size,
        }}
        className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-1 rounded-full bg-neutral-950/60 text-white shadow-lg"
      >
        <span
          role="status"
          className="font-semibold leading-none tabular-nums"
          style={{ fontSize: size * 0.39 }}
        >
          {remaining}
        </span>
        <div className="flex items-center gap-1 text-xs font-medium">
          <button type="button" onClick={onCancel} className={buttonClass}>
            {t('screenshot.scrollCancel')}
          </button>
          <button type="button" onClick={onComplete} className={buttonClass}>
            {t('screenshot.skipRecordingCountdown')}
          </button>
        </div>
      </div>
    </div>
  );
}

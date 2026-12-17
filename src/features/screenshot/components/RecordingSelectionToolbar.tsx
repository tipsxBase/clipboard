import { useState, type CSSProperties } from 'react';
import { Mic, Volume2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SelectionRect } from '@/lib/screenshot/types';

const aspectRatios = [
  { label: '16:9', ratio: 16 / 9 },
  { label: '4:3', ratio: 4 / 3 },
  { label: '1:1', ratio: 1 },
  { label: '9:16', ratio: 9 / 16 },
];

export type RecordingAudio = { microphone: boolean; system: boolean };

interface Props {
  selection: SelectionRect;
  viewport: { w: number; h: number };
  style: CSSProperties;
  busy: boolean;
  spansDisplays: boolean;
  canStart: boolean;
  audio: RecordingAudio;
  onToggleAudio: (source: keyof RecordingAudio) => void;
  onResize: (width: number, height: number) => void;
  onStart: () => void;
  onCancel: () => void;
}

export function RecordingSelectionToolbar({
  selection,
  viewport,
  style,
  busy,
  spansDisplays,
  canStart,
  audio,
  onToggleAudio,
  onResize,
  onStart,
  onCancel,
}: Props) {
  const { t } = useTranslation();
  const width = Math.round(selection.w);
  const height = Math.round(selection.h);
  const [chosenPreset, setChosenPreset] = useState('');
  const selectedRatio = aspectRatios.find(({ label }) => label === chosenPreset)?.ratio;
  const preset = selectedRatio && Math.round(height * selectedRatio) === width ? chosenPreset : '';

  const applyPreset = (label: string) => {
    setChosenPreset(label);
    const choice = aspectRatios.find((item) => item.label === label);
    if (!choice) return;
    const fittedWidth = Math.min(
      Math.max(width, 32, Math.ceil(32 * choice.ratio)),
      viewport.w,
      Math.floor(viewport.h * choice.ratio)
    );
    onResize(fittedWidth, Math.round(fittedWidth / choice.ratio));
  };

  return (
    <div
      data-no-interaction
      role="group"
      aria-label={t('screenshot.recordingRegion')}
      style={style}
      className="z-40 flex min-h-9 cursor-default flex-wrap items-center justify-end gap-2 rounded-lg bg-neutral-900/95 px-2 py-1 text-xs text-white shadow-lg"
    >
      {spansDisplays ? (
        <span role="status">{t('screenshot.recordingSingleDisplay')}</span>
      ) : (
        <>
          {[
            {
              axis: 'w',
              label: 'screenshot.recordingWidth',
              short: 'screenshot.recordingWidthShort',
              value: width,
              max: viewport.w,
            },
            {
              axis: 'h',
              label: 'screenshot.recordingHeight',
              short: 'screenshot.recordingHeightShort',
              value: height,
              max: viewport.h,
            },
          ].map(({ axis, label, short, value, max }) => (
            <label key={axis} className="flex items-center gap-1">
              <span>{t(short)}</span>
              <input
                key={value}
                type="number"
                inputMode="numeric"
                min={16}
                max={max}
                step={1}
                defaultValue={value}
                aria-label={t(label)}
                disabled={busy}
                className="h-7 w-12 rounded border border-white/20 bg-neutral-800 px-1 text-center text-white tabular-nums focus-visible:outline-2 focus-visible:outline-blue-400 [&::-webkit-inner-spin-button]:appearance-none"
                onFocus={(event) => event.currentTarget.select()}
                onBlur={(event) => {
                  const input = event.currentTarget;
                  if (!Number.isFinite(input.valueAsNumber)) {
                    input.value = String(value);
                    return;
                  }
                  const dimension = Math.max(16, Math.min(max, Math.round(input.valueAsNumber)));
                  input.value = String(dimension);
                  if (dimension === value) return;
                  setChosenPreset('');
                  if (axis === 'w') onResize(dimension, height);
                  else onResize(width, dimension);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') event.currentTarget.value = String(value);
                  if (event.key !== 'Escape' && event.key !== 'Enter') return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.blur();
                }}
              />
            </label>
          ))}
          <select
            aria-label={t('screenshot.recordingPreset')}
            value={preset}
            disabled={busy}
            onChange={(event) => applyPreset(event.currentTarget.value)}
            className="h-7 min-w-14 rounded bg-neutral-800 px-1 text-white focus-visible:outline-2 focus-visible:outline-blue-400"
          >
            <option value="">{t('screenshot.recordingCustomSize')}</option>
            {aspectRatios.map(({ label }) => (
              <option key={label}>{label}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || !canStart}
            onClick={onStart}
            className="min-h-7 whitespace-nowrap rounded-md bg-white px-2.5 font-medium text-neutral-950 focus-visible:outline-2 focus-visible:outline-blue-400 disabled:opacity-50"
          >
            {t('screenshot.startRecording')}
          </button>
        </>
      )}
      <button
        type="button"
        aria-label={t('screenshot.scrollCancel')}
        title={t('screenshot.scrollCancel')}
        disabled={busy}
        onClick={onCancel}
        className="grid h-7 w-7 shrink-0 place-items-center rounded-md hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-blue-400"
      >
        <X aria-hidden="true" size={16} />
      </button>
      {!spansDisplays && (
        <div
          role="group"
          aria-label={t('screenshot.recordingAudio')}
          className="flex basis-full flex-wrap gap-2"
        >
          {(
            [
              ['microphone', 'screenshot.recordingMicrophone', Mic],
              ['system', 'screenshot.recordingSystemAudio', Volume2],
            ] as const
          ).map(([source, label, Icon]) => (
            <button
              key={source}
              type="button"
              aria-pressed={audio[source]}
              disabled={busy}
              onClick={() => onToggleAudio(source)}
              className={`flex min-h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 focus-visible:outline-2 focus-visible:outline-blue-400 disabled:opacity-50 ${audio[source] ? 'bg-white text-neutral-950' : 'bg-neutral-800 text-white hover:bg-neutral-700'}`}
            >
              <Icon aria-hidden size={14} />
              {t(label)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

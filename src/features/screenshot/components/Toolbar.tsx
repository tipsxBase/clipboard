import React from 'react';
import {
  Square,
  Circle,
  ArrowRight,
  Pencil,
  Type,
  ListOrdered,
  MousePointer2,
  PaintBucket,
  Droplets,
  Grid3x3,
  Undo2,
  Redo2,
  Check,
  X,
  Copy,
  Save,
  ScanText,
  Crop,
  LoaderCircle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ToolType } from '../../../lib/screenshot/types';

const COLOR_PALETTE = [
  '#ff0000',
  '#ffc800',
  '#00b300',
  '#0066ff',
  '#ffffff',
  '#808080',
  '#000000',
  '#800080',
];

const STROKE_WIDTHS = [3, 5, 9];
const FONT_SIZES = [12, 16, 24, 32];

interface ToolbarProps {
  activeTool: ToolType | null;
  styleTool: ToolType | null;
  filled: boolean;
  fontSize: number;
  strokeColor: string;
  strokeWidth: number;
  canUndo: boolean;
  canRedo: boolean;
  busy: boolean;
  onBeforeAction: () => void;
  onSelectTool: (tool: ToolType | null) => void;
  onColorChange: (color: string) => void;
  onStrokeWidthChange: (width: number) => void;
  onFontSizeChange: (size: number) => void;
  onFillChange: (filled: boolean) => void;
  onUndo: () => void;
  onRedo: () => void;
  onReselect: () => void;
  onCopy: () => void;
  onSave: () => void;
  onOcr: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  style?: React.CSSProperties;
}

export function Toolbar({
  activeTool,
  styleTool,
  filled,
  fontSize,
  strokeColor,
  strokeWidth,
  canUndo,
  canRedo,
  busy,
  onBeforeAction,
  onSelectTool,
  onColorChange,
  onStrokeWidthChange,
  onFontSizeChange,
  onFillChange,
  onUndo,
  onRedo,
  onReselect,
  onCopy,
  onSave,
  onOcr,
  onConfirm,
  onCancel,
  style,
}: ToolbarProps) {
  const { t } = useTranslation();

  const showColorSize = styleTool && styleTool !== 'blur' && styleTool !== 'mosaic';
  const showFontSize = styleTool === 'text' || styleTool === 'number';
  const showFill = styleTool === 'rect' || styleTool === 'ellipse';

  const tools: { type: ToolType | null; icon: React.ReactNode; title: string }[] = [
    { type: null, icon: <MousePointer2 className="size-4" />, title: t('screenshot.toolSelect') },
    { type: 'rect', icon: <Square className="w-4 h-4" />, title: t('screenshot.toolRect') },
    { type: 'ellipse', icon: <Circle className="w-4 h-4" />, title: t('screenshot.toolEllipse') },
    { type: 'arrow', icon: <ArrowRight className="w-4 h-4" />, title: t('screenshot.toolArrow') },
    { type: 'pen', icon: <Pencil className="w-4 h-4" />, title: t('screenshot.toolPen') },
    { type: 'text', icon: <Type className="w-4 h-4" />, title: t('screenshot.toolText') },
    { type: 'number', icon: <ListOrdered className="size-4" />, title: t('screenshot.toolNumber') },
    { type: 'blur', icon: <Droplets className="w-4 h-4" />, title: t('screenshot.toolBlur') },
    { type: 'mosaic', icon: <Grid3x3 className="w-4 h-4" />, title: t('screenshot.toolMosaic') },
  ];

  return (
    <div
      className="absolute z-50 pointer-events-auto select-none"
      style={style}
      data-no-interaction
      onMouseDown={(e) => {
        e.stopPropagation();
        onBeforeAction();
        if (e.target instanceof Element && e.target.closest('button')) e.preventDefault();
      }}
    >
      <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg bg-[#2b2b2b] px-1 py-1 shadow-2xl">
        {/* 工具按钮 */}
        <div className="flex items-center border-r border-gray-600 pr-1">
          {tools.map(({ type, icon, title }) => (
            <button
              key={type ?? 'select'}
              type="button"
              aria-label={title}
              aria-pressed={activeTool === type}
              className={`p-2 rounded transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-blue-400 ${
                activeTool === type ? 'bg-white/20 text-white' : 'text-gray-300'
              }`}
              onClick={() => onSelectTool(activeTool === type ? null : type)}
              disabled={busy}
              title={title}
            >
              {icon}
            </button>
          ))}
        </div>

        {/* 颜色和粗细（非 blur/mosaic 工具时显示） */}
        {showColorSize && (
          <div className="flex items-center gap-1 border-r border-gray-600 pr-1">
            {/* 颜色面板 */}
            <div className="flex items-center gap-1 px-1">
              {COLOR_PALETTE.map((color) => (
                <button
                  key={color}
                  className={`w-4 h-4 rounded-full transition-transform hover:scale-110 ${
                    strokeColor === color
                      ? 'ring-2 ring-white ring-offset-1 ring-offset-[#2b2b2b]'
                      : ''
                  }`}
                  style={{ backgroundColor: color }}
                  onClick={() => onColorChange(color)}
                  disabled={busy}
                  title={color}
                  aria-label={color}
                  aria-pressed={strokeColor === color}
                />
              ))}
            </div>

            {showFill && (
              <button
                type="button"
                className={`rounded p-1.5 hover:bg-white/10 focus-visible:outline focus-visible:outline-blue-400 ${filled ? 'bg-white/20 text-white' : 'text-gray-300'}`}
                disabled={busy}
                onClick={() => onFillChange(!filled)}
                aria-pressed={filled}
                aria-label={t('screenshot.fillShape')}
                title={t('screenshot.fillShape')}
              >
                <PaintBucket className="size-4" aria-hidden />
              </button>
            )}

            {showFontSize ? (
              <select
                aria-label={t('screenshot.annotationFontSize')}
                title={t('screenshot.annotationFontSize')}
                value={fontSize}
                disabled={busy}
                onChange={(event) => onFontSizeChange(Number(event.target.value))}
                className="h-7 rounded bg-neutral-800 px-1 text-xs text-white focus-visible:outline focus-visible:outline-blue-400"
              >
                {[...new Set([...FONT_SIZES, fontSize])]
                  .sort((first, second) => first - second)
                  .map((size) => (
                    <option key={size} value={size}>
                      {size} px
                    </option>
                  ))}
              </select>
            ) : (
              <div className="flex items-center gap-1 px-1">
                {STROKE_WIDTHS.map((w) => (
                  <button
                    key={w}
                    className={`flex items-center justify-center w-6 h-6 rounded transition-colors hover:bg-white/10 ${
                      strokeWidth === w ? 'bg-white/20' : ''
                    }`}
                    onClick={() => onStrokeWidthChange(w)}
                    disabled={busy}
                    title={`${w}px`}
                    aria-label={`${w}px`}
                    aria-pressed={strokeWidth === w}
                  >
                    <div
                      className="rounded-full bg-white"
                      style={{ width: Math.min(w + 4, 14), height: Math.min(w + 4, 14) }}
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 撤销 / 重做 */}
        <div className="flex items-center border-r border-gray-600 pr-1">
          <button
            className={`p-2 rounded transition-colors ${
              canUndo ? 'hover:bg-white/10 text-gray-300' : 'text-gray-600 cursor-not-allowed'
            }`}
            onClick={onUndo}
            disabled={!canUndo || busy}
            title={`${t('screenshot.undo')} (Cmd+Z)`}
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            className={`p-2 rounded transition-colors ${
              canRedo ? 'hover:bg-white/10 text-gray-300' : 'text-gray-600 cursor-not-allowed'
            }`}
            onClick={onRedo}
            disabled={!canRedo || busy}
            title={`${t('screenshot.redo')} (Cmd+Shift+Z)`}
          >
            <Redo2 className="w-4 h-4" />
          </button>
        </div>

        {/* 操作按钮 */}
        <div className="flex items-center gap-1">
          <button
            className="p-2 rounded text-gray-300 hover:bg-white/10 transition-colors"
            onClick={onReselect}
            disabled={busy}
            title={`${t('screenshot.reselect')} (R)`}
          >
            <Crop className="w-4 h-4" />
          </button>
          <button
            className="p-2 rounded text-gray-300 hover:bg-white/10 transition-colors"
            onClick={onOcr}
            disabled={busy}
            title={`${t('screenshot.ocr')} (Cmd+Shift+O)`}
          >
            <ScanText className="w-4 h-4" />
          </button>
          <button
            className="p-2 rounded text-gray-300 hover:bg-white/10 transition-colors"
            onClick={onCopy}
            disabled={busy}
            title={t('screenshot.shortcutCopy')}
          >
            <Copy className="w-4 h-4" />
          </button>
          <button
            className="p-2 rounded text-gray-300 hover:bg-white/10 transition-colors"
            onClick={onSave}
            disabled={busy}
            title={`${t('screenshot.save')} (Cmd+S)`}
          >
            <Save className="w-4 h-4" />
          </button>
          <button
            className="p-2 rounded text-gray-300 hover:bg-white/10 transition-colors"
            onClick={onCancel}
            disabled={busy}
            title={t('screenshot.cancel')}
          >
            <X className="w-4 h-4" />
          </button>
          <button
            className="p-2 rounded bg-blue-500 text-white hover:bg-blue-600 transition-colors"
            onClick={onConfirm}
            disabled={busy}
            title={t('screenshot.confirm')}
          >
            {busy ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <Check className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

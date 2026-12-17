/**
 * ScreenshotWindow - 截屏主窗口（原生 Canvas 重写版本）
 *
 * 架构：
 *  - Background Canvas: 显示截图（只初始化一次）
 *  - Mask Canvas: 显示半透明遮罩 + 选区 + resize 句柄
 *  - Annotation Canvas: 显示标注 Shape
 *
 * 状态管理：useScreenshotStore (Zustand)
 * 工具管理：ToolManager（原生 Canvas）
 * 历史管理：CommandQueue（撤销/重做）
 */

import React, { useEffect, useRef, useCallback } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { useTranslation } from 'react-i18next';
import { Check, X } from 'lucide-react';

import type { CaptureResult, CaptureWindowInfo, AppConfig } from '../../../types';
import type { DrawingConfig, SelectionRect, Point, Shape } from '../../../lib/screenshot/types';
import {
  clampPoint,
  getShapeBounds,
  hitsShape,
  physicalDrawingConfig,
  physicalSelection,
  resizeShape,
} from '../../../lib/screenshot/annotationGeometry';
import {
  captureBounds,
  captureTiles,
  desktopSelection,
  dragSelection,
  intersectSelection,
  selectionCopyRequested,
  viewportSelection,
  windowSelectionAtPoint,
  windowSnapRegion,
} from '../../../lib/screenshot/selection';
import { useScreenshotStore } from '../../../hooks/useScreenshotStore';
import { readFrozenPixels } from '../../../lib/screenshot/frozenFrame';
import { Toolbar } from '../components/Toolbar';
import { Magnifier } from '../components/Magnifier';
import { SizeInfo } from '../components/SizeInfo';
import { RecordingCountdown } from '../components/RecordingCountdown';
import {
  RecordingSelectionToolbar,
  type RecordingAudio,
} from '../components/RecordingSelectionToolbar';
import { TextInputOverlay } from '../components/TextInputOverlay';

// 光标样式映射
const CURSOR_MAP: Record<string, string> = {
  nw: 'nw-resize',
  n: 'n-resize',
  ne: 'ne-resize',
  e: 'e-resize',
  se: 'se-resize',
  s: 's-resize',
  sw: 'sw-resize',
  w: 'w-resize',
  move: 'move',
};

const HANDLE_SIZE = 8;

type ScreenshotOperation = 'confirm' | 'copy' | 'save' | 'ocr' | 'scroll' | 'record' | 'compose';

const captureModeLabels = {
  capture: 'screenshot.captureMode',
  scroll: 'screenshot.scrollMode',
  record: 'screenshot.recordingMode',
} as const;
type CaptureMode = keyof typeof captureModeLabels;

type OperationFeedback =
  | { kind: 'progress' | 'error' | 'notice'; message: string }
  | { kind: 'record_failed'; message: string }
  | { kind: 'scroll_failed'; message: string }
  | { kind: 'partial'; message: string; path: string };

type ScrollingCapture =
  | { kind: 'cancelled' }
  | { kind: 'no_controls_space' }
  | { kind: 'wheel_filter_unavailable' }
  | { kind: 'unaligned' }
  | { kind: 'complete'; path: string }
  | { kind: 'partial'; path: string };

type ExportedCapture = {
  dataUrl: string;
  format: 'png' | 'jpeg' | 'webp';
};

function getResizeHandles(sel: SelectionRect) {
  const { x, y, w, h } = sel;
  const cx = x + w / 2;
  const cy = y + h / 2;
  return [
    { id: 'nw', x, y },
    { id: 'n', x: cx, y },
    { id: 'ne', x: x + w, y },
    { id: 'e', x: x + w, y: cy },
    { id: 'se', x: x + w, y: y + h },
    { id: 's', x: cx, y: y + h },
    { id: 'sw', x, y: y + h },
    { id: 'w', x, y: cy },
  ];
}

function hitTestSelection(
  px: number,
  py: number,
  sel: SelectionRect,
  sf: { x: number; y: number }
): string | null {
  const sx = sel.x * sf.x,
    sy = sel.y * sf.y;
  const sw = sel.w * sf.x,
    sh = sel.h * sf.y;

  const handles = getResizeHandles({ x: sx, y: sy, w: sw, h: sh });
  for (const { id, x, y } of handles) {
    if (
      px >= x - HANDLE_SIZE &&
      px <= x + HANDLE_SIZE &&
      py >= y - HANDLE_SIZE &&
      py <= y + HANDLE_SIZE
    ) {
      return id;
    }
  }
  if (px >= sx && px <= sx + sw && py >= sy && py <= sy + sh) return 'move';
  return null;
}

function applyResizeHandle(
  handle: string,
  delta: Point,
  original: SelectionRect,
  sf: { x: number; y: number },
  bounds: { w: number; h: number }
): SelectionRect {
  const dx = delta.x / sf.x;
  const dy = delta.y / sf.y;
  let { x, y, w, h } = original;
  switch (handle) {
    case 'nw':
      x += dx;
      y += dy;
      w -= dx;
      h -= dy;
      break;
    case 'n':
      y += dy;
      h -= dy;
      break;
    case 'ne':
      y += dy;
      w += dx;
      h -= dy;
      break;
    case 'e':
      w += dx;
      break;
    case 'se':
      w += dx;
      h += dy;
      break;
    case 's':
      h += dy;
      break;
    case 'sw':
      x += dx;
      w -= dx;
      h += dy;
      break;
    case 'w':
      x += dx;
      w -= dx;
      break;
  }
  x = Math.max(0, Math.min(x, bounds.w - 1));
  y = Math.max(0, Math.min(y, bounds.h - 1));
  w = Math.max(1, Math.min(w, bounds.w - x));
  h = Math.max(1, Math.min(h, bounds.h - y));
  return { x, y, w, h };
}

function isWebPSupported(): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  return canvas.toDataURL('image/webp').startsWith('data:image/webp');
}

// ============================================================
// 图形交互工具函数（物理像素坐标系）
// ============================================================

type BBox = { x: number; y: number; w: number; h: number };

/** 获取包围盒的 8 个 resize 句柄 */
function getShapeHandles(bbox: BBox) {
  const { x, y, w, h } = bbox;
  const cx = x + w / 2,
    cy = y + h / 2;
  return [
    { id: 'nw', x, y },
    { id: 'n', x: cx, y },
    { id: 'ne', x: x + w, y },
    { id: 'e', x: x + w, y: cy },
    { id: 'se', x: x + w, y: y + h },
    { id: 's', x: cx, y: y + h },
    { id: 'sw', x, y: y + h },
    { id: 'w', x, y: cy },
  ];
}

/** 命中测试 resize 句柄 */
function hitTestShapeHandle(px: number, py: number, bbox: BBox, hs = 7): string | null {
  for (const { id, x, y } of getShapeHandles(bbox)) {
    if (px >= x - hs && px <= x + hs && py >= y - hs && py <= y + hs) return id;
  }
  return null;
}

/** 该形状是否支持 resize */
function isResizableShape(shape: Shape): boolean {
  return shape.type === 'rect' || shape.type === 'ellipse';
}

/** 移动 shape（物理像素 delta） */
function moveShapeBy(shape: Shape, dx: number, dy: number): Shape {
  switch (shape.type) {
    case 'rect':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case 'ellipse':
      return { ...shape, cx: shape.cx + dx, cy: shape.cy + dy };
    case 'arrow':
      return {
        ...shape,
        x1: shape.x1 + dx,
        y1: shape.y1 + dy,
        x2: shape.x2 + dx,
        y2: shape.y2 + dy,
      };
    case 'pen':
      return { ...shape, points: shape.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
    case 'text':
    case 'number':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case 'blur':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case 'mosaic':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
  }
}

/** 在 annotation canvas 上绘制选中图形的高亮框 + 句柄 */
function renderShapeSelection(ctx: CanvasRenderingContext2D, shape: Shape, scale: number) {
  const bbox = getShapeBounds(shape, ctx);
  const { x, y, w, h } = bbox;
  ctx.save();
  ctx.strokeStyle = '#1890ff';
  ctx.lineWidth = scale;
  ctx.setLineDash([5 * scale, 3 * scale]);
  const padding = 3 * scale;
  ctx.strokeRect(x - padding, y - padding, w + padding * 2, h + padding * 2);
  ctx.setLineDash([]);
  const hs = 4 * scale;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#1890ff';
  ctx.lineWidth = scale;
  const handles = isResizableShape(shape) ? getShapeHandles(bbox) : [];
  handles.forEach(({ x: hx, y: hy }) => {
    ctx.fillRect(hx - hs, hy - hs, hs * 2, hs * 2);
    ctx.strokeRect(hx - hs, hy - hs, hs * 2, hs * 2);
  });
  ctx.restore();
}

function screenshotViewport() {
  return { w: window.innerWidth, h: window.innerHeight };
}

async function loadFrozenCanvas(capture: CaptureResult): Promise<HTMLCanvasElement> {
  const pixels = await readFrozenPixels(capture);
  const canvas = document.createElement('canvas');
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Screenshot canvas is unavailable');
  context.putImageData(pixels, 0, 0);
  return canvas;
}

async function composeFrozenRegion(
  area: SelectionRect,
  captures: CaptureResult[],
  owner: CaptureResult,
  background: HTMLCanvasElement,
  tooLarge: string
) {
  const { tiles, width, height } = captureTiles(area, captures);
  if (!tiles.length || width < 1 || height < 1) return null;
  // WebKit caps canvas backing storage, including transparent gaps between displays.
  if (width > 16384 || height > 16384 || width * height > 67_108_864) {
    throw new Error(tooLarge);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // CaptureCraft v0.24.4 uses nearest-neighbour when lifting lower-density tiles.
  ctx.imageSmoothingEnabled = false;
  await Promise.all(
    tiles.map(async ({ capture, source, destination }) => {
      if (!source.w || !source.h || !destination.w || !destination.h) return;
      const image = capture.id === owner.id ? background : await loadFrozenCanvas(capture);
      ctx.drawImage(
        image,
        source.x,
        source.y,
        source.w,
        source.h,
        destination.x,
        destination.y,
        destination.w,
        destination.h
      );
    })
  );
  return { canvas, tiles };
}

export default function ScreenshotWindow() {
  const [session, setSession] = React.useState(0);
  useEffect(() => {
    const screenId = new URLSearchParams(window.location.search).get('screen_id');
    if (screenId === null) return;
    const subscription = listen(
      'screenshot-capture-ended',
      () => setSession((current) => current + 1),
      { target: { kind: 'WebviewWindow', label: `screenshot_${screenId}` } }
    );
    return () => void subscription.then((dispose) => dispose()).catch(console.error);
  }, []);
  return <ScreenshotCaptureSession key={session} />;
}

function ScreenshotCaptureSession() {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
  const maskRef = useRef<HTMLCanvasElement>(null);
  const annotationRef = useRef<HTMLCanvasElement>(null);

  const store = useScreenshotStore();
  const {
    isReady,
    currentCapture,
    selection,
    activeToolType,
    shapes,
    isDrawing,
    isSelecting,
    drawingConfig,
    screenshotFormat,
    screenshotQuality,
    screenshotSaveAction,
    mousePos,
    pixelColor,
    scaleFactor,
    textInput,
    toolManager,
    bgCanvas,
    setBgCanvas,
    setMaskCanvas,
    setAnnotationCanvas,
    setCaptures,
    setCurrentCapture,
    setIsReady,
    setScaleFactor,
    setSelection,
    setIsSelecting,
    setActiveTool,
    addShape,
    setShapes,
    setIsDrawing,
    setMousePos,
    setPixelColor,
    setTextInput,
    completeTextInput,
    setScreenshotFormat,
    setScreenshotQuality,
    setScreenshotSaveAction,
    updateShape,
    commitShapeUpdate,
    removeShape,
    undo,
    redo,
    canUndo,
    canRedo,
    reset,
  } = store;

  // 交互状态 refs（不需要触发重渲染）
  const selStartRef = useRef<Point>({ x: 0, y: 0 });
  const selOrigRef = useRef<SelectionRect | null>(null);
  const dragStartRef = useRef<Point>({ x: 0, y: 0 });
  const resizeHandleRef = useRef<string | null>(null);
  const isDraggingRef = useRef(false);
  const isResizingRef = useRef(false);
  const currentSelRef = useRef<SelectionRect | null>(null);
  const spansDisplaysRef = useRef(false);
  const compositeRef = useRef<{ canvas: HTMLCanvasElement; preview: SelectionRect } | null>(null);
  const [mode, setMode] = React.useState<CaptureMode>('capture');
  const [recordingAvailable, setRecordingAvailable] = React.useState(false);
  const [recordingAudio, setRecordingAudio] = React.useState<RecordingAudio>({
    microphone: false,
    system: false,
  });
  const [recordingCountdown, setRecordingCountdown] = React.useState(false);
  const recordingPreparationRef = useRef<Promise<string> | null>(null);
  const recordingCleanupRef = useRef<Promise<void>>(Promise.resolve());
  const [spansDisplays, setSpansDisplays] = React.useState(false);
  const currentScreenIdRef = useRef<number | null>(null);
  const loadedCapturePathRef = useRef<string | null>(null);
  const pointerSampleFrameRef = useRef<number | null>(null);
  const pendingPointerSampleRef = useRef<Point | null>(null);
  const nativePointerTrackingRef = useRef(false);
  const operationRef = useRef<ScreenshotOperation | null>(null);
  const hoverWindowIdRef = useRef<string | null>(null);
  const pendingWindowSelectionRef = useRef<SelectionRect | null>(null);
  // 避免 stale closure：用 ref 跟踪 isDrawing / isSelecting、15
  const isDrawingRef = useRef(false);
  const isSelectingRef = useRef(false);

  // 图形选中交互状态
  const [selectedShapeId, setSelectedShapeIdState] = React.useState<string | null>(null);
  const [operation, setOperation] = React.useState<ScreenshotOperation | null>(null);
  const [feedback, setFeedback] = React.useState<OperationFeedback | null>(null);
  const [hoveredWindow, setHoveredWindow] = React.useState<CaptureWindowInfo | null>(null);
  const selectedShapeIdRef = useRef<string | null>(null);
  const setSelectedShapeId = React.useCallback((id: string | null) => {
    selectedShapeIdRef.current = id;
    setSelectedShapeIdState(id);
  }, []);
  const isDraggingShapeRef = useRef(false);
  const isResizingShapeRef = useRef(false);
  const shapeResizeHandleRef = useRef<string | null>(null);
  const shapeInteractStartMouseRef = useRef<Point>({ x: 0, y: 0 });
  const shapeInteractStartShapeRef = useRef<Shape | null>(null);
  // shapes 的 ref，用于在事件处理函数中读取最新数据（避免 re-create handler on every shape change）
  const shapesRef = useRef<Shape[]>(shapes);
  React.useEffect(() => {
    shapesRef.current = shapes;
  }, [shapes]);

  // ==================== Canvas 注册 ====================
  useEffect(() => {
    if (bgRef.current) setBgCanvas(bgRef.current);
    if (maskRef.current) setMaskCanvas(maskRef.current);
    if (annotationRef.current) setAnnotationCanvas(annotationRef.current);
  }, [setBgCanvas, setMaskCanvas, setAnnotationCanvas]);

  // ==================== 渲染遮罩 ====================
  const renderMask = useCallback(
    (sel: SelectionRect | null, selecting: boolean, scaleOverride?: { x: number; y: number }) => {
      const cvs = maskRef.current;
      if (!cvs) return;
      const ctx = cvs.getContext('2d');
      if (!ctx) return;
      const sf = scaleOverride ?? scaleFactor;

      ctx.clearRect(0, 0, cvs.width, cvs.height);
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(0, 0, cvs.width, cvs.height);

      if (!sel || sel.w < 1 || sel.h < 1) return;

      const sx = sel.x * sf.x,
        sy = sel.y * sf.y;
      const sw = sel.w * sf.x,
        sh = sel.h * sf.y;
      ctx.clearRect(sx, sy, sw, sh);
      ctx.strokeStyle = '#1890ff';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx, sy, sw, sh);

      if (!selecting && sel.w > 10 && sel.h > 10) {
        const hs = HANDLE_SIZE;
        const handles = getResizeHandles({ x: sx, y: sy, w: sw, h: sh });
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#1890ff';
        ctx.lineWidth = 1;
        handles.forEach(({ x: hx, y: hy }) => {
          ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
          ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
        });
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.lineWidth = 0.5;
        for (let i = 1; i <= 2; i++) {
          ctx.beginPath();
          ctx.moveTo(sx + (sw / 3) * i, sy);
          ctx.lineTo(sx + (sw / 3) * i, sy + sh);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(sx, sy + (sh / 3) * i);
          ctx.lineTo(sx + sw, sy + (sh / 3) * i);
          ctx.stroke();
        }
      }
    },
    [scaleFactor]
  );

  // ==================== 渲染标注 ====================
  const renderAnnotation = useCallback(() => {
    const cvs = annotationRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;
    // 使用 getState() 读取最新 shapes/bgCanvas，避免 stale closure 问题
    const { shapes: latestShapes, bgCanvas: latestBg, textInput } = useScreenshotStore.getState();
    ctx.clearRect(0, 0, cvs.width, cvs.height);
    const editingId = textInput?.original?.id;
    const visibleShapes = editingId
      ? latestShapes.filter((shape) => shape.id !== editingId)
      : latestShapes;
    const selectedArea = currentSelRef.current;
    if (selectedArea) {
      const { x, y, w, h } = physicalSelection(selectedArea, scaleFactor);
      toolManager.renderShapes(ctx, visibleShapes, latestBg ?? undefined);
      if (isDrawingRef.current) toolManager.renderTemp(ctx);
      const left = Math.max(0, x);
      const top = Math.max(0, y);
      const right = Math.min(cvs.width, x + w);
      const bottom = Math.min(cvs.height, y + h);
      ctx.clearRect(0, 0, cvs.width, top);
      ctx.clearRect(0, bottom, cvs.width, cvs.height - bottom);
      ctx.clearRect(0, top, left, bottom - top);
      ctx.clearRect(right, top, cvs.width - right, bottom - top);
    }
    const selectedShape = visibleShapes.find((shape) => shape.id === selectedShapeIdRef.current);
    if (selectedArea && selectedShape) renderShapeSelection(ctx, selectedShape, scaleFactor.x);
  }, [scaleFactor, toolManager]);

  useEffect(() => {
    const frame = requestAnimationFrame(renderAnnotation);
    return () => cancelAnimationFrame(frame);
  }, [renderAnnotation, selection, shapes, selectedShapeId, textInput]);

  // ==================== 像素颜色 ====================
  const updatePixelColor = useCallback(
    (px: number, py: number) => {
      const canvas = bgRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      try {
        const d = ctx.getImageData(Math.floor(px), Math.floor(py), 1, 1).data;
        const r = d[0],
          g = d[1],
          b = d[2];
        const hex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
        setPixelColor({ r, g, b, hex });
      } catch {
        /* 忽略越界 */
      }
    },
    [setPixelColor]
  );

  const schedulePointerSample = useCallback(
    (logical: Point | null) => {
      pendingPointerSampleRef.current = logical;
      if (pointerSampleFrameRef.current !== null) return;

      pointerSampleFrameRef.current = requestAnimationFrame(() => {
        pointerSampleFrameRef.current = null;
        const pending = pendingPointerSampleRef.current;
        const { mousePos, scaleFactor, isReady } = useScreenshotStore.getState();
        if (!isReady || (pending?.x === mousePos?.x && pending?.y === mousePos?.y)) return;
        setMousePos(pending);
        if (pending) updatePixelColor(pending.x * scaleFactor.x, pending.y * scaleFactor.y);
      });
    },
    [setMousePos, updatePixelColor]
  );

  useEffect(
    () => () => {
      if (pointerSampleFrameRef.current !== null) {
        cancelAnimationFrame(pointerSampleFrameRef.current);
        pointerSampleFrameRef.current = null;
      }
      pendingPointerSampleRef.current = null;
    },
    []
  );

  // ==================== 坐标转换 ====================
  const toPhysical = useCallback(
    (clientX: number, clientY: number): Point => ({
      x: clientX * scaleFactor.x,
      y: clientY * scaleFactor.y,
    }),
    [scaleFactor]
  );

  const toLogical = useCallback(
    (px: number, py: number): Point => ({
      x: px / scaleFactor.x,
      y: py / scaleFactor.y,
    }),
    [scaleFactor]
  );

  const textEditorRef = useRef<HTMLTextAreaElement>(null);
  const commitTextDraft = useCallback(() => {
    const input = textEditorRef.current;
    if (input && useScreenshotStore.getState().textInput) {
      completeTextInput(input.value);
    }
  }, [completeTextInput]);

  const annotationToolState = useCallback(
    (selection: SelectionRect | null, constrain: boolean) => ({
      drawingConfig: physicalDrawingConfig(drawingConfig, scaleFactor),
      selection: selection ? physicalSelection(selection, scaleFactor) : null,
      constrain,
      nextNumber:
        activeToolType === 'number'
          ? shapesRef.current.reduce(
              (highest, shape) =>
                shape.type === 'number' ? Math.max(highest, shape.value) : highest,
              0
            ) + 1
          : undefined,
    }),
    [activeToolType, drawingConfig, scaleFactor]
  );

  const hitAnnotation = useCallback(
    (x: number, y: number, shape: Shape, padding = 4) =>
      hitsShape(
        shape,
        { x, y },
        padding * scaleFactor.x,
        annotationRef.current?.getContext('2d') ?? undefined
      ),
    [scaleFactor.x]
  );

  const findAnnotationAt = useCallback(
    (point: Point, includeHollowInterior: boolean): Shape | undefined => {
      const annotations = useScreenshotStore.getState().shapes;
      let hollow: Shape | undefined;
      for (let index = annotations.length - 1; index >= 0; index -= 1) {
        const shape = annotations[index];
        if (hitAnnotation(point.x, point.y, shape)) return shape;
        if (
          !hollow &&
          includeHollowInterior &&
          (shape.type === 'rect' || shape.type === 'ellipse') &&
          shape.fillColor === 'transparent' &&
          hitsShape({ ...shape, fillColor: shape.strokeColor }, point, 0)
        ) {
          hollow = shape;
        }
      }
      return hollow;
    },
    [hitAnnotation]
  );

  // ==================== 鼠标事件 ====================
  const publishSelection = useCallback(
    (selection: SelectionRect | null) => {
      if (!currentCapture) return;
      const desktopRegion = selection
        ? desktopSelection(currentCapture, screenshotViewport(), selection)
        : null;
      const crosses =
        desktopRegion !== null &&
        useScreenshotStore
          .getState()
          .captures.some(
            (capture) =>
              capture.id !== currentCapture.id &&
              intersectSelection(desktopRegion, captureBounds(capture)) !== null
          );
      if (crosses || spansDisplaysRef.current) {
        void emit('screenshot-selection-preview', {
          id: currentCapture.id,
          region: crosses ? desktopRegion : null,
        }).catch(console.error);
      }
      spansDisplaysRef.current = crosses;
      setSpansDisplays(crosses);
    },
    [currentCapture]
  );

  const handleMouseDown = useCallback(
    (e: PointerEvent) => {
      if (e.button !== 0 || !useScreenshotStore.getState().isReady || operationRef.current) return;
      // 如果点击来自工具栏/文本输入等 UI 元素（data-no-interaction），则忽略
      // React 的 onMouseDown.stopPropagation() 无法阻止 native addEventListener，必须在这里手动过滤
      if ((e.target as HTMLElement).closest('[data-no-interaction]')) return;
      e.preventDefault();
      e.stopPropagation();

      if (useScreenshotStore.getState().textInput) {
        commitTextDraft();
        return;
      }

      const phys = toPhysical(e.clientX, e.clientY);
      const sel = currentSelRef.current;
      const viewport = screenshotViewport();
      const target =
        !sel &&
        currentCapture &&
        windowSelectionAtPoint(currentCapture, { x: e.clientX, y: e.clientY }, viewport);
      const desktopWindow =
        target && windowSnapRegion(target.window, useScreenshotStore.getState().captures);
      pendingWindowSelectionRef.current =
        desktopWindow && currentCapture
          ? viewportSelection(currentCapture, viewport, desktopWindow)
          : null;
      containerRef.current?.setPointerCapture(e.pointerId);

      const drawOverAnnotation = Boolean(activeToolType && e.altKey);
      if (!drawOverAnnotation && sel && sel.w > 10 && sel.h > 10) {
        const selected = useScreenshotStore
          .getState()
          .shapes.find((shape) => shape.id === selectedShapeIdRef.current);
        if (selected && isResizableShape(selected)) {
          const handle = hitTestShapeHandle(
            phys.x,
            phys.y,
            getShapeBounds(selected),
            7 * scaleFactor.x
          );
          if (handle) {
            isResizingShapeRef.current = true;
            shapeResizeHandleRef.current = handle;
            shapeInteractStartMouseRef.current = phys;
            shapeInteractStartShapeRef.current = selected;
            return;
          }
        }

        const existing = findAnnotationAt(phys, !activeToolType);
        if (existing) {
          if (activeToolType) setActiveTool(null);
          setSelectedShapeId(existing.id);
          isDraggingShapeRef.current = true;
          shapeInteractStartMouseRef.current = phys;
          shapeInteractStartShapeRef.current = existing;
          return;
        }
        setSelectedShapeId(null);
      }

      if (activeToolType && sel) {
        const toolState = annotationToolState(sel, e.shiftKey);
        const bounds = toolState.selection!;
        const point = clampPoint(phys, bounds);
        if (point.x !== phys.x || point.y !== phys.y) return;
        if (activeToolType === 'text') {
          const fontHeight = toolState.drawingConfig.fontSize * 1.2;
          setTextInput({
            pos: {
              x: Math.min(point.x, bounds.x + bounds.w - Math.min(bounds.w, 96 * scaleFactor.x)),
              y: Math.min(point.y, bounds.y + bounds.h - Math.min(bounds.h, fontHeight)),
            },
            config: toolState.drawingConfig,
          });
        } else {
          dragStartRef.current = phys;
          isDrawingRef.current = true;
          setIsDrawing(true);
          toolManager.onMouseDown(point, toolState);
        }
        return;
      }

      // 选区操作（调整/移动）
      if (sel && !spansDisplaysRef.current && sel.w > 10 && sel.h > 10) {
        const hit = hitTestSelection(phys.x, phys.y, sel, scaleFactor);
        if (hit) {
          if (hit === 'move') {
            isDraggingRef.current = true;
          } else {
            isResizingRef.current = true;
            resizeHandleRef.current = hit;
          }
          dragStartRef.current = phys;
          selOrigRef.current = { ...sel };
          return;
        }
      }

      // 新建选区
      if (compositeRef.current) return;
      setFeedback(null);
      publishSelection(null);
      emit('selection-started', { id: currentScreenIdRef.current }).catch(console.error);
      isSelectingRef.current = true;
      setIsSelecting(true);
      selStartRef.current = phys;
      const newSel: SelectionRect = {
        x: phys.x / scaleFactor.x,
        y: phys.y / scaleFactor.y,
        w: 0,
        h: 0,
      };
      currentSelRef.current = newSel;
      setSelection(newSel);
    },
    [
      annotationToolState,
      commitTextDraft,
      findAnnotationAt,
      activeToolType,
      currentCapture,
      publishSelection,
      scaleFactor,
      toolManager,
      toPhysical,
      setIsSelecting,
      setSelection,
      setIsDrawing,
      setTextInput,
      setSelectedShapeId,
      setActiveTool,
    ]
  );

  const handleMouseMove = useCallback(
    (e: PointerEvent) => {
      const phys = toPhysical(e.clientX, e.clientY);
      const logical = toLogical(phys.x, phys.y);
      if (!nativePointerTrackingRef.current && !currentSelRef.current && !isSelectingRef.current) {
        schedulePointerSample(logical);
      }

      if (isDrawingRef.current && activeToolType) {
        const toolState = annotationToolState(currentSelRef.current, e.shiftKey);
        toolManager.onMouseMove(clampPoint(phys, toolState.selection), toolState);
        requestAnimationFrame(renderAnnotation);
        return;
      }

      if (isDraggingRef.current && selOrigRef.current) {
        const dx = phys.x - dragStartRef.current.x;
        const dy = phys.y - dragStartRef.current.y;
        const orig = selOrigRef.current;
        const newSel: SelectionRect = {
          x: Math.max(0, Math.min(orig.x + dx / scaleFactor.x, window.innerWidth - orig.w)),
          y: Math.max(0, Math.min(orig.y + dy / scaleFactor.y, window.innerHeight - orig.h)),
          w: orig.w,
          h: orig.h,
        };
        currentSelRef.current = newSel;
        setSelection(newSel);
        renderMask(newSel, false);
        return;
      }

      // 图形拖拽
      if (isDraggingShapeRef.current && shapeInteractStartShapeRef.current) {
        const dx = phys.x - shapeInteractStartMouseRef.current.x;
        const dy = phys.y - shapeInteractStartMouseRef.current.y;
        const newShape = moveShapeBy(shapeInteractStartShapeRef.current, dx, dy);
        updateShape(newShape.id, () => newShape);
        requestAnimationFrame(renderAnnotation);
        return;
      }

      // 图形缩放
      if (
        isResizingShapeRef.current &&
        shapeInteractStartShapeRef.current &&
        shapeResizeHandleRef.current
      ) {
        const delta = {
          x: phys.x - shapeInteractStartMouseRef.current.x,
          y: phys.y - shapeInteractStartMouseRef.current.y,
        };
        const selection = currentSelRef.current;
        const newShape = resizeShape(
          shapeInteractStartShapeRef.current,
          shapeResizeHandleRef.current,
          delta,
          selection ? physicalSelection(selection, scaleFactor) : null
        );
        updateShape(newShape.id, () => newShape);
        requestAnimationFrame(renderAnnotation);
        return;
      }

      if (isResizingRef.current && selOrigRef.current && resizeHandleRef.current) {
        const delta: Point = {
          x: phys.x - dragStartRef.current.x,
          y: phys.y - dragStartRef.current.y,
        };
        const newSel = applyResizeHandle(
          resizeHandleRef.current,
          delta,
          selOrigRef.current,
          scaleFactor,
          { w: window.innerWidth, h: window.innerHeight }
        );
        currentSelRef.current = newSel;
        setSelection(newSel);
        renderMask(newSel, false);
        return;
      }

      if (isSelectingRef.current) {
        const newSel = dragSelection(
          toLogical(selStartRef.current.x, selStartRef.current.y),
          logical
        );
        publishSelection(newSel);
        currentSelRef.current = newSel;
        setSelection(newSel);
        renderMask(newSel, true);
        return;
      }

      if (!currentSelRef.current && currentCapture) {
        const hovered = windowSelectionAtPoint(currentCapture, logical, screenshotViewport());
        const hoveredId = hovered?.window.id ?? null;
        if (hoverWindowIdRef.current !== hoveredId) {
          hoverWindowIdRef.current = hoveredId;
          setHoveredWindow(hovered?.window ?? null);
          renderMask(hovered?.selection ?? null, true);
        }
      }

      const sel = currentSelRef.current;
      if (containerRef.current) {
        let cursor = activeToolType ? toolManager.getCursor() : 'crosshair';
        if (sel && !(activeToolType && e.altKey)) {
          const selected = shapesRef.current.find(
            (shape) => shape.id === selectedShapeIdRef.current
          );
          const handle =
            selected && isResizableShape(selected)
              ? hitTestShapeHandle(phys.x, phys.y, getShapeBounds(selected), 7 * scaleFactor.x)
              : null;
          if (handle) cursor = CURSOR_MAP[handle] ?? cursor;
          else if (findAnnotationAt(phys, !activeToolType)) cursor = 'move';
          else if (!activeToolType) {
            const selectionHandle = hitTestSelection(phys.x, phys.y, sel, scaleFactor);
            if (selectionHandle) cursor = CURSOR_MAP[selectionHandle] ?? cursor;
          }
        }
        containerRef.current.style.cursor = cursor;
      }
    },
    [
      annotationToolState,
      findAnnotationAt,
      activeToolType,
      scaleFactor,
      toolManager,
      toPhysical,
      toLogical,
      renderAnnotation,
      renderMask,
      schedulePointerSample,
      currentCapture,
      publishSelection,
      setSelection,
      updateShape,
    ]
  );

  const showComposite = useCallback(
    async (capture: CaptureResult, region: SelectionRect) => {
      const bg = bgRef.current;
      if (!bg || operationRef.current) return;
      operationRef.current = 'compose';
      setOperation('compose');
      setFeedback({ kind: 'progress', message: t('screenshot.processing') });
      try {
        const viewport = screenshotViewport();
        const result = await composeFrozenRegion(
          desktopSelection(capture, viewport, region),
          useScreenshotStore.getState().captures,
          capture,
          bg,
          t('screenshot.selectionTooLarge')
        );
        if (currentSelRef.current !== region) return;
        if (!result) throw new Error(t('screenshot.loadFailed'));
        const canvas = result.canvas;
        const fit = Math.min(
          (viewport.w * 0.92) / canvas.width,
          (viewport.h * 0.84) / canvas.height
        );
        const w = canvas.width * fit;
        const h = canvas.height * fit;
        const preview = { x: (viewport.w - w) / 2, y: (viewport.h - h) / 2, w, h };
        const ctx = bg.getContext('2d');
        if (!ctx) throw new Error(t('screenshot.loadFailed'));
        ctx.clearRect(0, 0, bg.width, bg.height);
        ctx.drawImage(
          canvas,
          preview.x * scaleFactor.x,
          preview.y * scaleFactor.y,
          w * scaleFactor.x,
          h * scaleFactor.y
        );
        compositeRef.current = { canvas, preview };
        currentSelRef.current = preview;
        setSelection(preview);
        renderMask(preview, true);
        setFeedback(null);
      } catch (error) {
        setFeedback({ kind: 'error', message: String(error) });
      } finally {
        operationRef.current = null;
        setOperation(null);
      }
    },
    [renderMask, scaleFactor, setSelection, t]
  );

  const handleMouseUp = useCallback(
    (e: PointerEvent) => {
      if (e.button !== 0) return;
      const phys = toPhysical(e.clientX, e.clientY);

      // 使用 ref 值避免 stale closure（state 更新异步，mouseup 可能早于 re-render）
      if (isDrawingRef.current && activeToolType && activeToolType !== 'text') {
        isDrawingRef.current = false;
        setIsDrawing(false);
        const toolState = annotationToolState(currentSelRef.current, e.shiftKey);
        const shape = toolManager.onMouseUp(
          clampPoint(phys, toolState.selection),
          toolState,
          bgCanvas ?? undefined
        );
        if (shape) {
          addShape(shape);
        } else {
          const origin = dragStartRef.current;
          const click =
            Math.hypot((phys.x - origin.x) / scaleFactor.x, (phys.y - origin.y) / scaleFactor.y) <
            4;
          const existing = click && !e.altKey ? findAnnotationAt(phys, true) : undefined;
          if (existing) {
            setActiveTool(null);
            setSelectedShapeId(existing.id);
          }
        }
        requestAnimationFrame(renderAnnotation);
        return;
      }

      // 图形拖拽 / 缩放结束
      if (isDraggingShapeRef.current || isResizingShapeRef.current) {
        const originalShape = shapeInteractStartShapeRef.current;
        if (originalShape) {
          commitShapeUpdate(originalShape.id, originalShape);
        }
        isDraggingShapeRef.current = false;
        isResizingShapeRef.current = false;
        shapeResizeHandleRef.current = null;
        shapeInteractStartShapeRef.current = null;
        requestAnimationFrame(renderAnnotation);
        return;
      }

      if (isDraggingRef.current || isResizingRef.current) {
        isDraggingRef.current = false;
        isResizingRef.current = false;
        resizeHandleRef.current = null;
        if (currentSelRef.current) renderMask(currentSelRef.current, false);
        return;
      }

      if (isSelectingRef.current) {
        isSelectingRef.current = false;
        setIsSelecting(false);
        const start = toLogical(selStartRef.current.x, selStartRef.current.y);
        const end = { x: e.clientX, y: e.clientY };
        const dragged = dragSelection(start, end);
        const fullDisplay = { x: 0, y: 0, ...screenshotViewport() };
        const region =
          Math.hypot(dragged.w, dragged.h) <= 4
            ? (pendingWindowSelectionRef.current ?? fullDisplay)
            : dragged;
        const desktopRegion =
          currentCapture && desktopSelection(currentCapture, fullDisplay, region);
        const crossesDisplay = Boolean(
          desktopRegion &&
          currentCapture &&
          useScreenshotStore
            .getState()
            .captures.some(
              (candidate) =>
                candidate.id !== currentCapture.id &&
                intersectSelection(desktopRegion, captureBounds(candidate))
            )
        );
        const nextSelection = crossesDisplay ? region : intersectSelection(fullDisplay, region);
        currentSelRef.current = nextSelection;
        hoverWindowIdRef.current = null;
        setHoveredWindow(null);
        setSelection(nextSelection);
        publishSelection(nextSelection);
        renderMask(nextSelection, Boolean(crossesDisplay));
        pendingWindowSelectionRef.current = null;
        if (crossesDisplay && currentCapture && nextSelection) {
          void showComposite(currentCapture, nextSelection);
        }
      }
    },
    [
      annotationToolState,
      scaleFactor.x,
      scaleFactor.y,
      findAnnotationAt,
      setActiveTool,
      setSelectedShapeId,
      activeToolType,
      bgCanvas,
      toolManager,
      toPhysical,
      toLogical,
      currentCapture,
      publishSelection,
      showComposite,
      addShape,
      renderAnnotation,
      renderMask,
      setIsDrawing,
      setIsSelecting,
      setSelection,
      commitShapeUpdate,
    ]
  );

  const handleDoubleClick = useCallback(
    (e: MouseEvent) => {
      if (
        operationRef.current ||
        (e.target instanceof Element && e.target.closest('[data-no-interaction]'))
      )
        return;
      const phys = toPhysical(e.clientX, e.clientY);
      const existing = findAnnotationAt(phys, false);
      if (existing?.type === 'text' && currentSelRef.current) {
        setActiveTool(null);
        setSelectedShapeId(existing.id);
        setTextInput({
          pos: { x: existing.x, y: existing.y },
          config: {
            ...drawingConfig,
            strokeColor: existing.color,
            fontSize: existing.fontSize,
            fontFamily: existing.fontFamily,
          },
          original: existing,
        });
        return;
      }
      // 双击空白区域：如果还没有选区则全屏选中
      if (!currentSelRef.current) {
        const bg = bgRef.current;
        if (!bg) return;
        const fullSel: SelectionRect = {
          x: 0,
          y: 0,
          w: bg.width / scaleFactor.x,
          h: bg.height / scaleFactor.y,
        };
        currentSelRef.current = fullSel;
        setSelection(fullSel);
        renderMask(fullSel, false);
      }
    },
    [
      findAnnotationAt,
      setActiveTool,
      scaleFactor,
      setSelection,
      renderMask,
      drawingConfig,
      setSelectedShapeId,
      setTextInput,
      toPhysical,
    ]
  );

  const cancelPointer = useCallback(() => {
    if (isSelectingRef.current) {
      isSelectingRef.current = false;
      pendingWindowSelectionRef.current = null;
      currentSelRef.current = null;
      setIsSelecting(false);
      setSelection(null);
      publishSelection(null);
      renderMask(null, false);
    }
    if (isDrawingRef.current) {
      isDrawingRef.current = false;
      toolManager.setActiveTool(activeToolType);
      setIsDrawing(false);
      renderAnnotation();
    }
    isDraggingRef.current = false;
    isResizingRef.current = false;
    const originalShape = shapeInteractStartShapeRef.current;
    if (originalShape) {
      updateShape(originalShape.id, () => originalShape);
    }
    isDraggingShapeRef.current = false;
    isResizingShapeRef.current = false;
    shapeInteractStartShapeRef.current = null;
    shapeResizeHandleRef.current = null;
  }, [
    activeToolType,
    publishSelection,
    renderAnnotation,
    renderMask,
    setIsDrawing,
    setIsSelecting,
    setSelection,
    toolManager,
    updateShape,
  ]);

  // ==================== 绑定 Canvas 事件 ====================
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.addEventListener('pointerdown', handleMouseDown);
    container.addEventListener('pointermove', handleMouseMove);
    container.addEventListener('pointerup', handleMouseUp);
    container.addEventListener('pointercancel', cancelPointer);
    container.addEventListener('dblclick', handleDoubleClick);
    return () => {
      container.removeEventListener('pointerdown', handleMouseDown);
      container.removeEventListener('pointermove', handleMouseMove);
      container.removeEventListener('pointerup', handleMouseUp);
      container.removeEventListener('pointercancel', cancelPointer);
      container.removeEventListener('dblclick', handleDoubleClick);
    };
  }, [cancelPointer, handleMouseDown, handleMouseMove, handleMouseUp, handleDoubleClick]);

  // ==================== 加载截图数据 ====================
  const loadCapture = useCallback(
    async (cap: CaptureResult, isLive: () => boolean = () => true) => {
      setIsReady(false);
      setMousePos(null);
      const bgCvs = bgRef.current;
      const maskCvs = maskRef.current;
      const annCvs = annotationRef.current;
      if (!bgCvs || !maskCvs || !annCvs) return;

      const pixels = await readFrozenPixels(cap);
      if (!isLive()) return;
      bgCvs.width = cap.width;
      bgCvs.height = cap.height;
      maskCvs.width = cap.width;
      maskCvs.height = cap.height;
      annCvs.width = cap.width;
      annCvs.height = cap.height;

      const rect = bgCvs.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        throw new Error('Screenshot canvas has no visible size');
      }
      const sf = { x: cap.width / rect.width, y: cap.height / rect.height };
      setScaleFactor(sf);

      const ctx = bgCvs.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Screenshot canvas is unavailable');
      ctx.putImageData(pixels, 0, 0);

      const suggestedSelection = cap.suggested_selection
        ? viewportSelection(cap, screenshotViewport(), {
            ...cap.suggested_selection,
            x: cap.x + cap.suggested_selection.x,
            y: cap.y + cap.suggested_selection.y,
          })
        : null;
      currentSelRef.current = null;
      hoverWindowIdRef.current = null;
      setSelection(null);
      renderMask(suggestedSelection, true, sf);
      setFeedback(null);
      setIsReady(true);
    },
    [renderMask, setIsReady, setMousePos, setScaleFactor, setSelection]
  );

  // ==================== 截屏初始化 ====================
  useEffect(() => {
    let disposed = false;
    let presentationFrame: number | undefined;
    const unlisteners: Array<() => void> = [];
    const subscribe = async (subscription: Promise<() => void>) => {
      const unlisten = await subscription;
      if (disposed) unlisten();
      else unlisteners.push(unlisten);
    };
    const reportLoadError = (error: unknown) => {
      if (!disposed) {
        setFeedback({ kind: 'error', message: `${t('screenshot.loadFailed')}: ${String(error)}` });
      }
    };
    const init = async () => {
      try {
        void invoke<AppConfig>('get_config')
          .catch(() => ({}) as AppConfig)
          .then((config) => {
            if (disposed) return;
            setScreenshotFormat((config.screenshot_format as 'png' | 'jpeg' | 'webp') ?? 'png');
            setScreenshotQuality(config.screenshot_quality ?? 90);
            setScreenshotSaveAction(
              (config.screenshot_save_action as 'clipboard' | 'file' | 'both') ?? 'clipboard'
            );
          });

        const captureParams = new URLSearchParams(window.location.search);
        const screenIdParam = captureParams.get('screen_id');
        const retry = captureParams.get('capture_retry');
        const parsedScreenId = screenIdParam === null ? NaN : Number(screenIdParam);
        currentScreenIdRef.current = Number.isFinite(parsedScreenId) ? parsedScreenId : null;

        const processCaptures = async (captures: CaptureResult[]) => {
          if (disposed) return;
          const screenId = currentScreenIdRef.current;
          const capture =
            screenId === null
              ? captures[0]
              : captures.find((candidate) => candidate.id === screenId);
          if (!capture) {
            console.error('Could not find capture for screen:', screenId);
            return;
          }

          setCaptures(captures);
          setCurrentCapture(capture);
          if (loadedCapturePathRef.current === capture.path) return;
          loadedCapturePathRef.current = capture.path;
          setRecordingAudio({ microphone: false, system: false });
          try {
            await loadCapture(capture, () => !disposed);
            if (disposed) return;
            await invoke('capture_overlay_ready', {
              framePath: capture.path,
              ...(retry === null ? {} : { retry }),
            });
          } catch (error) {
            loadedCapturePathRef.current = null;
            throw error;
          }
        };

        const selectionEvents = subscribe(
          listen<{ id: number | null }>('selection-started', (event) => {
            if (event.payload.id === currentScreenIdRef.current) return;

            spansDisplaysRef.current = false;
            setSpansDisplays(false);
            const composite = compositeRef.current;
            const capture = useScreenshotStore.getState().currentCapture;
            if (composite && capture) {
              compositeRef.current = null;
              void loadCapture(capture, () => !disposed).catch(reportLoadError);
            }
            currentSelRef.current = null;
            hoverWindowIdRef.current = null;
            pendingWindowSelectionRef.current = null;
            selectedShapeIdRef.current = null;
            isSelectingRef.current = false;
            isDrawingRef.current = false;
            isDraggingRef.current = false;
            isResizingRef.current = false;
            isDraggingShapeRef.current = false;
            isResizingShapeRef.current = false;
            setSelectedShapeId(null);
            setSelection(null);
            setHoveredWindow(null);
            setShapes([]);
            setActiveTool(null);
            setIsSelecting(false);
            setIsDrawing(false);
            useScreenshotStore.getState().commandQueue.clear();
            renderMask(null, false);
          })
        );

        const previewEvents = subscribe(
          listen<{ id: number; region: SelectionRect | null }>(
            'screenshot-selection-preview',
            ({ payload }) => {
              const { currentCapture, isReady, scaleFactor } = useScreenshotStore.getState();
              if (!currentCapture || !isReady || currentCapture.id === payload.id) return;
              const visible =
                payload.region && intersectSelection(payload.region, captureBounds(currentCapture));
              renderMask(
                visible ? viewportSelection(currentCapture, screenshotViewport(), visible) : null,
                true,
                scaleFactor
              );
            }
          )
        );

        const pointerEvents =
          currentScreenIdRef.current === null
            ? Promise.resolve()
            : subscribe(
                listen<Point>(
                  'screenshot-pointer-moved',
                  ({ payload }) => {
                    nativePointerTrackingRef.current = true;
                    const { currentCapture } = useScreenshotStore.getState();
                    if (!currentCapture || currentSelRef.current || isSelectingRef.current) return;

                    const bounds = captureBounds(currentCapture);
                    const inside =
                      payload.x >= bounds.x &&
                      payload.x < bounds.x + bounds.w &&
                      payload.y >= bounds.y &&
                      payload.y < bounds.y + bounds.h;
                    if (!inside) {
                      schedulePointerSample(null);
                      return;
                    }
                    const { x, y } = viewportSelection(currentCapture, screenshotViewport(), {
                      ...payload,
                      w: 0,
                      h: 0,
                    });
                    schedulePointerSample({ x, y });
                  },
                  {
                    target: {
                      kind: 'WebviewWindow',
                      label: `screenshot_${currentScreenIdRef.current}`,
                    },
                  }
                )
              );

        const captureEvents = subscribe(
          listen<CaptureResult[]>('screenshot-captured', (event) => {
            void processCaptures(event.payload).catch(reportLoadError);
          })
        );
        const presentationEvents =
          currentScreenIdRef.current === null
            ? Promise.resolve()
            : subscribe(
                listen<string>(
                  'screenshot-overlay-presented',
                  ({ payload: framePath }) => {
                    if (loadedCapturePathRef.current !== framePath) return;
                    if (presentationFrame !== undefined) cancelAnimationFrame(presentationFrame);
                    // Keep the native preview over the WebView through its first visible paint.
                    presentationFrame = requestAnimationFrame(() => {
                      presentationFrame = requestAnimationFrame(() => {
                        if (disposed || loadedCapturePathRef.current !== framePath) return;
                        void invoke('capture_overlay_painted', { framePath }).catch(console.error);
                      });
                    });
                  },
                  {
                    target: {
                      kind: 'WebviewWindow',
                      label: `screenshot_${currentScreenIdRef.current}`,
                    },
                  }
                )
              );
        await Promise.all([
          selectionEvents,
          previewEvents,
          captureEvents,
          pointerEvents,
          presentationEvents,
        ]);
        if (disposed) return;

        // 尝试获取已有截图数据
        const existing = await invoke<CaptureResult[]>('get_capture_data').catch(
          (): CaptureResult[] => []
        );
        if (existing.length > 0) {
          await processCaptures(existing);
        }
      } catch (err) {
        reportLoadError(err);
      }
    };

    init();
    return () => {
      disposed = true;
      if (presentationFrame !== undefined) cancelAnimationFrame(presentationFrame);
      unlisteners.forEach((unlisten) => unlisten());
      loadedCapturePathRef.current = null;
      nativePointerTrackingRef.current = false;
      reset();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ==================== 导出 ====================
  const exportCanvas = useCallback(async (): Promise<ExportedCapture | null> => {
    commitTextDraft();
    const sel = currentSelRef.current;
    if (!sel) return null;
    const bgCvs = bgRef.current;
    if (!bgCvs || !currentCapture) return null;

    const composite = compositeRef.current;
    const result = composite
      ? null
      : await composeFrozenRegion(
          desktopSelection(currentCapture, screenshotViewport(), sel),
          useScreenshotStore.getState().captures,
          currentCapture,
          bgCvs,
          t('screenshot.selectionTooLarge')
        );
    if (!composite && !result) return null;
    const tmpCanvas = result?.canvas ?? document.createElement('canvas');
    if (composite) {
      tmpCanvas.width = composite.canvas.width;
      tmpCanvas.height = composite.canvas.height;
    }
    const ctx = tmpCanvas.getContext('2d');
    if (!ctx) return null;
    if (composite) ctx.drawImage(composite.canvas, 0, 0);

    // Render committed shapes only. The interactive canvas also contains handles and previews.
    const layer = composite
      ? {
          source: {
            x: composite.preview.x * scaleFactor.x,
            y: composite.preview.y * scaleFactor.y,
            w: composite.preview.w * scaleFactor.x,
            h: composite.preview.h * scaleFactor.y,
          },
          destination: { x: 0, y: 0, w: tmpCanvas.width, h: tmpCanvas.height },
        }
      : result?.tiles.find(({ capture }) => capture.id === currentCapture.id);
    const { shapes } = useScreenshotStore.getState();
    if (layer && shapes.length) {
      const annotations = document.createElement('canvas');
      annotations.width = bgCvs.width;
      annotations.height = bgCvs.height;
      const annotationContext = annotations.getContext('2d');
      if (!annotationContext) throw new Error(t('screenshot.loadFailed'));
      toolManager.renderShapes(annotationContext, shapes, bgCvs);
      const { source, destination } = layer;
      ctx.drawImage(
        annotations,
        source.x,
        source.y,
        source.w,
        source.h,
        destination.x,
        destination.y,
        destination.w,
        destination.h
      );
    }

    const fmt = screenshotFormat === 'webp' && !isWebPSupported() ? 'png' : screenshotFormat;
    const quality = fmt === 'png' ? 1 : screenshotQuality / 100;
    return {
      dataUrl: tmpCanvas.toDataURL(`image/${fmt}`, quality),
      format: fmt,
    };
  }, [
    commitTextDraft,
    currentCapture,
    scaleFactor,
    screenshotFormat,
    screenshotQuality,
    t,
    toolManager,
  ]);

  const runOperation = useCallback(
    async (kind: ScreenshotOperation, message: string, task: () => Promise<void>) => {
      if (operationRef.current) return;
      operationRef.current = kind;
      setOperation(kind);
      setFeedback({ kind: 'progress', message });
      try {
        await task();
      } catch (error) {
        console.error(`Screenshot ${kind} failed:`, error);
        const detail = error instanceof Error ? error.message : String(error);
        if (kind === 'record') {
          setFeedback({ kind: 'record_failed', message: detail });
          return;
        }
        const errorPrefix =
          kind === 'save' ? t('screenshot.saveFailed') : t('screenshot.operationFailed');
        setFeedback({
          kind: 'error',
          message: `${errorPrefix}${detail}`,
        });
      } finally {
        operationRef.current = null;
        setOperation(null);
      }
    },
    [t]
  );

  const persistCapture = useCallback(
    async (exported: ExportedCapture) =>
      invoke<string>('save_captured_image', {
        base64Data: exported.dataUrl,
        format: exported.format,
        quality: screenshotQuality,
      }),
    [screenshotQuality]
  );

  const copyImagePath = useCallback(
    (savedPath: string) =>
      invoke('set_clipboard_item', {
        content: savedPath,
        kind: 'image',
        id: null,
        htmlContent: null,
        screenshotId: null,
      }),
    []
  );

  const addImageToHistory = useCallback(
    (savedPath: string) =>
      invoke('add_to_history', {
        content: savedPath,
        kind: 'image',
      }),
    []
  );

  const handleConfirm = useCallback(() => {
    void runOperation('confirm', t('screenshot.processing'), async () => {
      const exported = await exportCanvas();
      if (!exported) throw new Error('No screenshot selection');
      const savedPath = await persistCapture(exported);

      if (screenshotSaveAction === 'clipboard' || screenshotSaveAction === 'both') {
        await copyImagePath(savedPath);
      } else {
        await addImageToHistory(savedPath);
      }
      await invoke('close_capture');
    });
  }, [
    addImageToHistory,
    copyImagePath,
    exportCanvas,
    persistCapture,
    runOperation,
    screenshotSaveAction,
    t,
  ]);

  const handleCopy = useCallback(() => {
    void runOperation('copy', t('screenshot.copying'), async () => {
      const exported = await exportCanvas();
      if (!exported) throw new Error('No screenshot selection');
      const savedPath = await persistCapture(exported);
      await copyImagePath(savedPath);
      await invoke('close_capture');
    });
  }, [copyImagePath, exportCanvas, persistCapture, runOperation, t]);

  const handleSave = useCallback(() => {
    void runOperation('save', t('screenshot.saving'), async () => {
      const exported = await exportCanvas();
      if (!exported) throw new Error('No screenshot selection');
      const savedPath = await invoke<string | null>('save_captured_image_as', {
        base64Data: exported.dataUrl,
        format: exported.format,
        quality: screenshotQuality,
      });
      if (!savedPath) {
        setFeedback(null);
        return;
      }
      await revealItemInDir(savedPath).catch(console.error);
      await invoke('close_capture');
    });
  }, [exportCanvas, runOperation, screenshotQuality, t]);

  const handleOcr = useCallback(() => {
    void runOperation('ocr', t('screenshot.recognizing'), async () => {
      const exported = await exportCanvas();
      if (!exported) throw new Error('No screenshot selection');
      const text = (
        await invoke<string>('ocr_image', {
          imagePath: exported.dataUrl,
        })
      ).trim();
      if (!text) throw new Error(t('screenshot.ocrEmpty'));

      await invoke('set_clipboard_item', {
        content: text,
        kind: 'text',
        id: null,
        htmlContent: null,
        screenshotId: null,
      });
      await invoke('close_capture');
    });
  }, [exportCanvas, runOperation, t]);

  const handleScrollCapture = useCallback(() => {
    if (spansDisplaysRef.current) return;
    void runOperation('scroll', t('screenshot.scrollPointerHint'), async () => {
      const selectedRegion = currentSelRef.current;
      if (!selectedRegion || !currentCapture) {
        throw new Error('No screenshot selection');
      }
      if (shapesRef.current.length > 0) {
        throw new Error(t('screenshot.scrollAnnotationsUnsupported'));
      }

      const region = desktopSelection(currentCapture, screenshotViewport(), selectedRegion);
      const result = await invoke<ScrollingCapture>('capture_scrolling_screenshot', {
        screenId: currentCapture.id,
        x: region.x - currentCapture.x,
        y: region.y - currentCapture.y,
        width: region.w,
        height: region.h,
        labels: {
          hint: t('screenshot.scrollPointerHint'),
          stop: t('screenshot.stopScrolling'),
          resume: t('screenshot.resumeScrolling'),
          confirm: t('screenshot.scrollConfirm'),
          cancel: t('screenshot.scrollCancel'),
          paused: t('screenshot.scrollCapturePaused'),
          bottom: t('screenshot.scrollCaptureBottom'),
          partial: t('screenshot.scrollReviewPartial'),
        },
      });

      switch (result.kind) {
        case 'cancelled':
          await invoke('close_capture');
          return;
        case 'no_controls_space':
        case 'wheel_filter_unavailable':
        case 'unaligned': {
          const message = {
            no_controls_space: 'screenshot.scrollControlsSpace',
            wheel_filter_unavailable: 'screenshot.scrollWheelFilterUnavailable',
            unaligned: 'screenshot.scrollUnaligned',
          } as const;
          containerRef.current?.focus({ preventScroll: true });
          setFeedback({ kind: 'scroll_failed', message: t(message[result.kind]) });
          return;
        }
      }

      try {
        await copyImagePath(result.path);
      } catch (error) {
        await invoke('start_capture').catch(console.error);
        setFeedback({
          kind: 'partial',
          message: `${t('screenshot.operationFailed')}${String(error)}`,
          path: result.path,
        });
        return;
      }
      await invoke('close_capture');
    });
  }, [copyImagePath, currentCapture, runOperation, t]);

  const handleCancel = useCallback(() => {
    if (operationRef.current) return;
    invoke('close_capture').catch(console.error);
  }, []);

  const handleReselect = useCallback(() => {
    if (operationRef.current) return;
    setFeedback(null);
    publishSelection(null);
    const hadComposite = compositeRef.current !== null;
    compositeRef.current = null;
    currentSelRef.current = null;
    hoverWindowIdRef.current = null;
    pendingWindowSelectionRef.current = null;
    setSelectedShapeId(null);
    setSelection(null);
    setHoveredWindow(null);
    setShapes([]);
    setActiveTool(null);
    useScreenshotStore.getState().commandQueue.clear();
    renderMask(null, false);
    if (hadComposite && currentCapture) {
      void runOperation('compose', t('screenshot.processing'), () => loadCapture(currentCapture));
    }
  }, [
    currentCapture,
    loadCapture,
    publishSelection,
    renderMask,
    runOperation,
    setActiveTool,
    setSelectedShapeId,
    setSelection,
    setShapes,
    t,
  ]);

  const resizeRecordingSelection = (width: number, height: number) => {
    const previous = currentSelRef.current;
    if (!previous || operationRef.current || spansDisplaysRef.current) return;
    const viewport = screenshotViewport();
    const w = Math.min(width, viewport.w);
    const h = Math.min(height, viewport.h);
    const next = {
      x: Math.max(0, Math.min(previous.x, viewport.w - w)),
      y: Math.max(0, Math.min(previous.y, viewport.h - h)),
      w,
      h,
    };
    currentSelRef.current = next;
    setSelection(next);
    publishSelection(next);
    renderMask(next, false);
  };

  const startRecordingAfterCountdown = useCallback(() => {
    const preparation = recordingPreparationRef.current;
    if (!preparation) return;
    recordingPreparationRef.current = null;
    setRecordingCountdown(false);
    void runOperation('record', t('screenshot.recordingStarting'), async () => {
      const preparationId = await preparation;
      await invoke<void>('start_screen_recording', { preparationId });
    });
  }, [runOperation, t]);

  const handleStartRecording = useCallback(() => {
    const selected = currentSelRef.current;
    if (
      !selected ||
      !currentCapture ||
      !recordingAvailable ||
      spansDisplaysRef.current ||
      operationRef.current ||
      recordingPreparationRef.current ||
      selected.w * scaleFactor.x < 32 ||
      selected.h * scaleFactor.y < 32
    ) {
      return;
    }
    const region = desktopSelection(currentCapture, screenshotViewport(), selected);
    const preparation = recordingCleanupRef.current.then(() =>
      invoke<string>('prepare_screen_recording', {
        screenId: currentCapture.id,
        ...(recordingAudio.microphone || recordingAudio.system ? { audio: recordingAudio } : {}),
        region: {
          x: region.x - currentCapture.x,
          y: region.y - currentCapture.y,
          width: region.w,
          height: region.h,
        },
      })
    );
    recordingPreparationRef.current = preparation;
    setFeedback(null);
    setRecordingCountdown(true);
    void preparation.catch((error: unknown) => {
      if (recordingPreparationRef.current !== preparation) return;
      recordingPreparationRef.current = null;
      setRecordingCountdown(false);
      setFeedback({
        kind: 'record_failed',
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }, [currentCapture, recordingAudio, recordingAvailable, scaleFactor.x, scaleFactor.y]);

  const discardRecordingPreparation = useCallback(() => {
    const preparation = recordingPreparationRef.current;
    if (!preparation) return;
    recordingPreparationRef.current = null;
    recordingCleanupRef.current = preparation
      .then(
        (preparationId) => invoke<void>('cancel_screen_recording_preparation', { preparationId }),
        () => {}
      )
      .catch(console.error);
  }, []);

  const cancelRecordingCountdown = useCallback(() => {
    discardRecordingPreparation();
    setRecordingCountdown(false);
  }, [discardRecordingPreparation]);

  useEffect(() => discardRecordingPreparation, [discardRecordingPreparation]);

  useEffect(() => {
    let disposed = false;
    void invoke<boolean>('screen_recording_available')
      .then((available) => {
        if (!disposed) setRecordingAvailable(available === true);
      })
      .catch(console.error);
    return () => {
      disposed = true;
    };
  }, []);

  const selectMode = useCallback(
    (next: CaptureMode) => {
      if (operationRef.current || next === mode) return;
      if (shapesRef.current.length > 0 || textInput) handleReselect();
      setTextInput(null);
      setActiveTool(null);
      setFeedback(null);
      setMode(next);
      void emit('screenshot-mode-changed', next).catch(console.error);
    },
    [handleReselect, mode, setActiveTool, setTextInput, textInput]
  );

  useEffect(() => {
    const subscription = listen<CaptureMode>('screenshot-mode-changed', ({ payload }) => {
      setMode(payload);
    });
    return () => void subscription.then((dispose) => dispose()).catch(console.error);
  }, []);

  // ==================== 键盘快捷键 ====================
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (recordingCountdown) {
        if (e.key === 'Escape') {
          e.preventDefault();
          cancelRecordingCountdown();
        }
        return;
      }
      if (
        e.target instanceof Element &&
        e.target.closest('textarea, input, select, [contenteditable="true"]')
      )
        return;
      if (
        e.key === 'Enter' &&
        e.target instanceof Element &&
        e.target.closest('button, [data-scroll-action]')
      )
        return;
      if (operationRef.current) return;

      const key = e.key.toLowerCase();
      const modifier = e.metaKey || e.ctrlKey;

      if (mode === 'record' && (e.key === 'Enter' || modifier)) {
        if (e.key === 'Enter' && !e.repeat && !isSelectingRef.current && !isDrawingRef.current) {
          e.preventDefault();
          handleStartRecording();
        }
        return;
      }

      if (
        mode === 'scroll' &&
        feedback?.kind !== 'scroll_failed' &&
        selectionCopyRequested(e) &&
        currentSelRef.current &&
        !isSelectingRef.current &&
        !isDrawingRef.current &&
        !spansDisplaysRef.current
      ) {
        e.preventDefault();
        handleScrollCapture();
        return;
      }

      if (modifier && key === 'c') {
        e.preventDefault();
        handleCopy();
        return;
      }
      if (modifier && key === 's') {
        e.preventDefault();
        handleSave();
        return;
      }
      if (modifier && e.shiftKey && key === 'o') {
        e.preventDefault();
        handleOcr();
        return;
      }
      if (modifier && e.shiftKey && key === 'l') {
        e.preventDefault();
        selectMode('scroll');
        return;
      }
      if (modifier && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (modifier && key === 'y') {
        e.preventDefault();
        redo();
        return;
      }

      if (e.key === 'Escape') {
        if (selectedShapeIdRef.current) {
          setSelectedShapeId(null);
        } else if (activeToolType) {
          setActiveTool(null);
        } else {
          handleCancel();
        }
        return;
      }
      if (
        selectionCopyRequested(e) &&
        currentSelRef.current &&
        !isSelectingRef.current &&
        !isDrawingRef.current
      ) {
        e.preventDefault();
        handleCopy();
        return;
      }
      if (!modifier && key === 'r') {
        e.preventDefault();
        handleReselect();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedShapeIdRef.current) {
        const id = selectedShapeIdRef.current;
        setSelectedShapeId(null);
        removeShape(id);
        return;
      }

      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const logicalStep = e.shiftKey ? 10 : 1;
      const logicalDelta = {
        x: e.key === 'ArrowLeft' ? -logicalStep : e.key === 'ArrowRight' ? logicalStep : 0,
        y: e.key === 'ArrowUp' ? -logicalStep : e.key === 'ArrowDown' ? logicalStep : 0,
      };

      const selectedId = selectedShapeIdRef.current;
      if (selectedId) {
        const before = shapesRef.current.find((shape) => shape.id === selectedId);
        if (!before) return;
        const after = moveShapeBy(
          before,
          logicalDelta.x * scaleFactor.x,
          logicalDelta.y * scaleFactor.y
        );
        updateShape(selectedId, () => after);
        commitShapeUpdate(selectedId, before);
        return;
      }

      const currentSelection = currentSelRef.current;
      if (!currentSelection || spansDisplaysRef.current) return;
      const nextSelection = {
        ...currentSelection,
        x: Math.max(
          0,
          Math.min(currentSelection.x + logicalDelta.x, window.innerWidth - currentSelection.w)
        ),
        y: Math.max(
          0,
          Math.min(currentSelection.y + logicalDelta.y, window.innerHeight - currentSelection.h)
        ),
      };
      currentSelRef.current = nextSelection;
      setSelection(nextSelection);
      renderMask(nextSelection, false);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeToolType,
    commitShapeUpdate,
    handleCancel,
    handleCopy,
    handleOcr,
    handleReselect,
    handleSave,
    handleScrollCapture,
    handleStartRecording,
    recordingCountdown,
    cancelRecordingCountdown,
    feedback?.kind,
    mode,
    selectMode,
    redo,
    removeShape,
    renderMask,
    scaleFactor,
    setActiveTool,
    setSelectedShapeId,
    setSelection,
    undo,
    updateShape,
  ]);

  const selectedAnnotation = activeToolType
    ? undefined
    : shapes.find((shape) => shape.id === selectedShapeId);
  const styleTool = activeToolType ?? selectedAnnotation?.type ?? null;
  const annotationColor =
    selectedAnnotation && 'strokeColor' in selectedAnnotation
      ? selectedAnnotation.strokeColor
      : selectedAnnotation && 'color' in selectedAnnotation
        ? selectedAnnotation.color
        : drawingConfig.strokeColor;
  const annotationWidth =
    selectedAnnotation && 'strokeWidth' in selectedAnnotation
      ? selectedAnnotation.strokeWidth / scaleFactor.x
      : drawingConfig.strokeWidth;
  const annotationFontSize =
    selectedAnnotation && 'fontSize' in selectedAnnotation
      ? Math.round(selectedAnnotation.fontSize / scaleFactor.y)
      : drawingConfig.fontSize;
  const annotationFilled =
    selectedAnnotation && 'fillColor' in selectedAnnotation
      ? selectedAnnotation.fillColor !== 'transparent'
      : drawingConfig.fillColor !== 'transparent';

  const changeAnnotationStyle = (style: Partial<DrawingConfig>) => {
    const shape = selectedAnnotation;
    if (!shape) {
      if (style.strokeColor !== undefined) store.setStrokeColor(style.strokeColor);
      if (style.strokeWidth !== undefined) store.setStrokeWidth(style.strokeWidth);
      if (style.fontSize !== undefined) store.setFontSize(style.fontSize);
      if (style.fillColor !== undefined) store.setFilled(style.fillColor !== 'transparent');
      return;
    }
    const next = { ...shape };
    if ('strokeColor' in next && style.strokeColor !== undefined)
      next.strokeColor = style.strokeColor;
    if ('strokeWidth' in next && style.strokeWidth !== undefined)
      next.strokeWidth = style.strokeWidth * scaleFactor.x;
    if ('fillColor' in next) {
      if (style.fillColor !== undefined) next.fillColor = style.fillColor;
      else if (style.strokeColor !== undefined && next.fillColor !== 'transparent')
        next.fillColor = style.strokeColor;
    }
    if ('color' in next && style.strokeColor !== undefined) next.color = style.strokeColor;
    if ('fontSize' in next && style.fontSize !== undefined) {
      const size = style.fontSize * scaleFactor.y;
      if (next.type === 'number') next.radius *= size / next.fontSize;
      next.fontSize = size;
    }
    updateShape(shape.id, () => next);
    commitShapeUpdate(shape.id, shape);
  };

  // ==================== UI 位置计算 ====================
  const getToolbarPosition = (): React.CSSProperties | null => {
    if (!selection || selection.w <= 10 || selection.h <= 10) return null;
    const margin = 8;
    const estimatedToolbarWidth = 840;
    const bottom = Math.min(selection.y + selection.h, window.innerHeight);
    let top = bottom + margin;
    if (top + 44 > window.innerHeight) top = Math.max(margin, selection.y - 44 - margin);
    if (top < 0) top = selection.y + margin;
    const left = Math.max(
      margin,
      Math.min(selection.x, window.innerWidth - Math.min(estimatedToolbarWidth, window.innerWidth))
    );
    return { position: 'absolute', left, top, maxWidth: window.innerWidth - left - margin };
  };

  const getMagnifierPosition = (): React.CSSProperties | null => {
    if (!mousePos) return null;
    const { x, y } = mousePos;
    const magW = 136,
      magH = 156,
      offset = 20;
    let left = x + offset;
    let top = y + offset;
    if (left + magW > window.innerWidth) left = x - magW - offset;
    if (left < 0) left = 0;
    if (top + magH > window.innerHeight) top = y - magH - offset;
    if (top < 0) top = 0;
    return { position: 'absolute', left, top };
  };

  const getSizeInfoPosition = (): React.CSSProperties | null => {
    if (!selection || selection.w <= 0 || selection.h <= 0) return null;
    const top = selection.y > 24 ? selection.y - 24 : selection.y + 4;
    return { position: 'absolute', left: selection.x, top };
  };

  const toolbarPos = getToolbarPosition();
  const recordingToolbar =
    selection &&
    (() => {
      const width = Math.min(396, window.innerWidth);
      const height = (window.innerWidth < 320 ? 72 : 36) + (spansDisplays ? 0 : 36);
      const bottom = selection.y + selection.h;
      const top = bottom + 3 + height <= window.innerHeight ? bottom + 3 : selection.y - 3 - height;
      return {
        position: 'absolute' as const,
        width,
        left: Math.max(0, Math.min(selection.x + selection.w - width, window.innerWidth - width)),
        top: Math.max(0, top),
      };
    })();
  const scrollToolbar = (() => {
    if (!selection) return null;
    const width = Math.min(216, window.innerWidth);
    const height = 72;
    const gap = 2;
    const bottom = selection.y + selection.h;
    const above = bottom + gap + height > window.innerHeight;
    const style: React.CSSProperties = {
      position: 'absolute',
      width,
      height,
      left: Math.max(0, Math.min(selection.x + selection.w - width, window.innerWidth - width)),
      top: Math.max(0, above ? selection.y - gap - height : bottom + gap),
    };
    return { above, style };
  })();
  const startingScroll = operation === 'scroll';
  const magPos = getMagnifierPosition();
  const sizeInfoPos = getSizeInfoPosition();
  const isBusy = operation !== null;
  const hasFeedbackError = feedback?.kind === 'error' || feedback?.kind === 'record_failed';

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="w-screen h-screen overflow-hidden relative select-none outline-none"
      style={{ cursor: activeToolType ? toolManager.getCursor() : 'crosshair' }}
      onPointerLeave={() => {
        if (!nativePointerTrackingRef.current) schedulePointerSample(null);
      }}
    >
      {/* Background Canvas */}
      <canvas ref={bgRef} className="absolute top-0 left-0 w-full h-full pointer-events-none" />

      {/* Mask Canvas */}
      <canvas ref={maskRef} className="absolute top-0 left-0 w-full h-full pointer-events-none" />

      {/* Annotation Canvas */}
      <canvas
        ref={annotationRef}
        className="absolute top-0 left-0 w-full h-full pointer-events-none"
      />

      {isReady && !selection && !isSelecting && (
        <div
          data-no-interaction
          role="group"
          aria-label={t('screenshot.captureModeLabel')}
          style={{ top: 16 + (currentCapture?.top_safe_inset ?? 0) }}
          className="absolute left-1/2 z-40 flex -translate-x-1/2 gap-1 rounded-xl bg-neutral-900/95 p-1.5 text-sm text-white shadow-lg ring-1 ring-white/15"
        >
          {(Object.keys(captureModeLabels) as CaptureMode[])
            .filter((item) => item !== 'record' || recordingAvailable)
            .map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={mode === item}
                disabled={isBusy}
                onClick={() => selectMode(item)}
                className={`whitespace-nowrap rounded-lg px-4 py-1.5 font-medium outline-offset-2 focus-visible:outline-2 focus-visible:outline-blue-400 ${mode === item ? 'bg-white text-neutral-950' : 'hover:bg-white/15'}`}
              >
                {t(captureModeLabels[item])}
              </button>
            ))}
        </div>
      )}

      {/* 选区尺寸 */}
      {mode !== 'record' && selection && sizeInfoPos && (
        <SizeInfo selection={selection} style={sizeInfoPos} />
      )}

      {/* 放大镜 - 仅在选区绘制完成前显示 */}
      {isReady && !selection && !isSelecting && mousePos && magPos && bgRef.current && (
        <Magnifier
          bgCanvas={bgRef.current}
          mousePos={mousePos}
          pixelColor={pixelColor}
          scaleFactor={scaleFactor}
          style={magPos}
        />
      )}

      {/* 工具栏 */}
      {selection &&
        selection.w > 10 &&
        selection.h > 10 &&
        toolbarPos &&
        !isDrawing &&
        !isSelecting &&
        (mode === 'record' && recordingToolbar ? (
          <RecordingSelectionToolbar
            selection={selection}
            viewport={screenshotViewport()}
            style={recordingToolbar}
            busy={isBusy || recordingCountdown}
            spansDisplays={spansDisplays}
            canStart={selection.w * scaleFactor.x >= 32 && selection.h * scaleFactor.y >= 32}
            audio={recordingAudio}
            onToggleAudio={(source) =>
              setRecordingAudio((previous) => ({ ...previous, [source]: !previous[source] }))
            }
            onResize={resizeRecordingSelection}
            onStart={handleStartRecording}
            onCancel={handleCancel}
          />
        ) : mode === 'scroll' ? (
          <div
            data-no-interaction
            style={scrollToolbar?.style}
            className={`z-40 flex items-end gap-1 whitespace-nowrap rounded-xl text-sm text-white ${scrollToolbar?.above ? 'flex-col-reverse' : 'flex-col'}`}
          >
            <div className="flex h-8 shrink-0 items-center justify-end gap-1 rounded-xl bg-neutral-900/95 px-1 shadow-lg">
              {spansDisplays ? (
                <span role="status" className="px-2">
                  {t('screenshot.scrollSingleDisplay')}
                </span>
              ) : (
                <button
                  type="button"
                  data-scroll-action
                  disabled={isBusy || selection.w < 40 || selection.h < 80}
                  className="h-[26px] min-w-[104px] rounded-lg bg-white px-2 font-medium text-neutral-950 focus-visible:outline-2 focus-visible:outline-blue-400"
                  onClick={() => handleScrollCapture()}
                >
                  {t(startingScroll ? 'screenshot.stopScrolling' : 'screenshot.startScrolling')}
                </button>
              )}
              <button
                type="button"
                data-scroll-action
                disabled={isBusy}
                aria-label={t('screenshot.scrollCancel')}
                title={t('screenshot.scrollCancel')}
                className="grid h-[26px] w-7 place-items-center rounded-lg hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-blue-400"
                onClick={handleCancel}
              >
                <X aria-hidden="true" size={16} />
              </button>
              {!spansDisplays && (
                <button
                  type="button"
                  data-scroll-action
                  disabled
                  aria-label={t('screenshot.scrollConfirm')}
                  title={t('screenshot.scrollConfirm')}
                  className="grid h-[26px] w-7 place-items-center rounded-lg opacity-50"
                >
                  <Check aria-hidden="true" size={16} />
                </button>
              )}
            </div>
            {startingScroll && (
              <span role="status" className="rounded bg-neutral-900/95 px-2 py-0.5 text-xs">
                {t('screenshot.scrollPointerHint')}
              </span>
            )}
          </div>
        ) : (
          <Toolbar
            activeTool={activeToolType}
            styleTool={styleTool}
            strokeColor={annotationColor}
            strokeWidth={annotationWidth}
            fontSize={annotationFontSize}
            filled={annotationFilled}
            canUndo={canUndo()}
            canRedo={canRedo()}
            busy={isBusy}
            onBeforeAction={commitTextDraft}
            onSelectTool={(type) => {
              if (type) setSelectedShapeId(null);
              setActiveTool(type);
            }}
            onColorChange={(strokeColor) => changeAnnotationStyle({ strokeColor })}
            onStrokeWidthChange={(strokeWidth) => changeAnnotationStyle({ strokeWidth })}
            onFontSizeChange={(fontSize) => changeAnnotationStyle({ fontSize })}
            onFillChange={(filled) =>
              changeAnnotationStyle({ fillColor: filled ? annotationColor : 'transparent' })
            }
            onUndo={undo}
            onRedo={redo}
            onReselect={handleReselect}
            onCopy={handleCopy}
            onSave={handleSave}
            onOcr={handleOcr}
            onConfirm={handleConfirm}
            onCancel={handleCancel}
            style={toolbarPos}
          />
        ))}

      {recordingCountdown && selection && (
        <RecordingCountdown
          selection={selection}
          onCancel={cancelRecordingCountdown}
          onComplete={startRecordingAfterCountdown}
        />
      )}

      {/* 文字输入 */}
      {textInput && (
        <TextInputOverlay
          pos={textInput.pos}
          config={textInput.config}
          scaleFactor={scaleFactor}
          selection={selection}
          initialValue={textInput.original?.text}
          editorRef={textEditorRef}
          onComplete={completeTextInput}
          onCancel={() => setTextInput(null)}
        />
      )}

      {feedback && !(startingScroll && feedback.kind === 'progress') && (
        <div
          className={`absolute bottom-6 left-1/2 z-[70] max-w-[min(560px,calc(100vw-32px))] -translate-x-1/2 rounded-lg px-4 py-2 text-sm text-white shadow-2xl ${
            hasFeedbackError ? 'bg-red-600/95' : 'bg-black/85'
          }`}
          data-no-interaction
          role={hasFeedbackError ? 'alert' : 'status'}
        >
          {feedback.kind === 'record_failed' && (
            <div className="font-medium">{t('screenshot.recordingStartFailed')}</div>
          )}
          {feedback.message}
          {feedback.kind === 'record_failed' && (
            <button
              type="button"
              className="mt-1 block rounded px-2 py-1 underline underline-offset-2 hover:bg-white/15 focus-visible:outline-2"
              onClick={handleStartRecording}
              disabled={isBusy || recordingCountdown || !selection || mode !== 'record'}
            >
              {t('screenshot.retryRecording')}
            </button>
          )}
          {feedback.kind === 'partial' && (
            <button
              type="button"
              data-scroll-action
              className="mt-1 block rounded px-2 py-1 underline underline-offset-2 hover:bg-white/15 focus-visible:outline-2"
              onClick={() => {
                void runOperation('copy', t('screenshot.copying'), async () => {
                  await copyImagePath(feedback.path);
                  await invoke('close_capture');
                });
              }}
            >
              {t('screenshot.copyScrollPartial')}
            </button>
          )}
        </div>
      )}

      {isReady && !selection && hoveredWindow && (
        <div
          className="absolute left-3 top-3 z-30 max-w-[min(520px,calc(100vw-24px))] rounded-lg bg-black/70 px-3 py-2 text-xs text-white shadow-lg"
          data-no-interaction
        >
          <div className="truncate font-medium">
            {hoveredWindow.app_name}
            {hoveredWindow.title ? ` · ${hoveredWindow.title}` : ''}
          </div>
          <div className="mt-0.5 text-white/75">{t('screenshot.windowSnapHint')}</div>
        </div>
      )}

      {/* 快捷键提示 */}
      {isReady && (
        <div className="absolute top-3 right-3 flex gap-2 pointer-events-none z-30">
          <span className="px-2 py-1 bg-black/60 text-white text-xs rounded">
            {t('screenshot.shortcutCancel')}
          </span>
          {selection && (
            <span className="px-2 py-1 bg-black/60 text-white text-xs rounded">
              {t('screenshot.shortcutConfirm')}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

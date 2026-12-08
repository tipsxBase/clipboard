import type { CaptureResult } from '@/types';
import type { Point, SelectionRect } from './types';

export function captureBounds(capture: CaptureResult): SelectionRect {
  return {
    x: capture.x,
    y: capture.y,
    w: capture.desktop_width ?? capture.width / capture.scale_factor,
    h: capture.desktop_height ?? capture.height / capture.scale_factor,
  };
}

export function intersectSelection(a: SelectionRect, b: SelectionRect): SelectionRect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

export function dragSelection(start: Point, end: Point): SelectionRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(end.x - start.x),
    h: Math.abs(end.y - start.y),
  };
}

export function desktopSelection(
  capture: CaptureResult,
  viewport: Pick<SelectionRect, 'w' | 'h'>,
  selection: SelectionRect
): SelectionRect {
  const bounds = captureBounds(capture);
  return {
    x: bounds.x + (selection.x * bounds.w) / viewport.w,
    y: bounds.y + (selection.y * bounds.h) / viewport.h,
    w: (selection.w * bounds.w) / viewport.w,
    h: (selection.h * bounds.h) / viewport.h,
  };
}

export function viewportSelection(
  capture: CaptureResult,
  viewport: Pick<SelectionRect, 'w' | 'h'>,
  selection: SelectionRect
): SelectionRect {
  const bounds = captureBounds(capture);
  return {
    x: ((selection.x - bounds.x) * viewport.w) / bounds.w,
    y: ((selection.y - bounds.y) * viewport.h) / bounds.h,
    w: (selection.w * viewport.w) / bounds.w,
    h: (selection.h * viewport.h) / bounds.h,
  };
}

export function windowSelectionAtPoint(
  capture: CaptureResult,
  point: Point,
  viewport: Pick<SelectionRect, 'w' | 'h'>
) {
  const cursor = desktopSelection(capture, viewport, { ...point, w: 0, h: 0 });
  const bounds = captureBounds(capture);
  for (const candidate of capture.windows ?? []) {
    if (
      cursor.x < candidate.x ||
      cursor.x >= candidate.x + candidate.w ||
      cursor.y < candidate.y ||
      cursor.y >= candidate.y + candidate.h
    )
      continue;
    const clipped = intersectSelection(candidate, bounds);
    if (clipped)
      return { window: candidate, selection: viewportSelection(capture, viewport, clipped) };
  }
  return null;
}

// CaptureCraft v0.24.4 resolves a snap target against the frozen desktop,
// so a window spanning displays remains one target.
export function windowSnapRegion(window: SelectionRect, captures: CaptureResult[]) {
  let region: SelectionRect | null = null;
  for (const capture of captures) {
    const part = intersectSelection(window, captureBounds(capture));
    if (!part) continue;
    if (!region) {
      region = part;
      continue;
    }
    const x = Math.min(region.x, part.x);
    const y = Math.min(region.y, part.y);
    region = {
      x,
      y,
      w: Math.max(region.x + region.w, part.x + part.w) - x,
      h: Math.max(region.y + region.h, part.y + part.h) - y,
    };
  }
  return region;
}

function pixelRect(area: SelectionRect, origin: Point, sx: number, sy: number): SelectionRect {
  const x = Math.round((area.x - origin.x) * sx);
  const y = Math.round((area.y - origin.y) * sy);
  return {
    x,
    y,
    w: Math.round((area.x + area.w - origin.x) * sx) - x,
    h: Math.round((area.y + area.h - origin.y) * sy) - y,
  };
}

export function captureTiles(area: SelectionRect, captures: CaptureResult[]) {
  const parts = captures.flatMap((capture) => {
    const bounds = captureBounds(capture);
    const part = intersectSelection(area, bounds);
    return part ? [{ capture, bounds, part }] : [];
  });
  if (parts.length === 1) {
    const [{ capture, bounds, part }] = parts;
    const sx = capture.width / bounds.w;
    const sy = capture.height / bounds.h;
    const output = pixelRect(area, bounds, sx, sy);
    const source = pixelRect(part, bounds, sx, sy);
    return {
      width: output.w,
      height: output.h,
      tiles: [
        {
          capture,
          source,
          destination: { ...source, x: source.x - output.x, y: source.y - output.y },
        },
      ],
    };
  }
  const scale = Math.max(
    1,
    ...parts.map(({ capture, bounds }) =>
      Math.max(capture.width / bounds.w, capture.height / bounds.h)
    )
  );
  return {
    width: Math.round(area.w * scale),
    height: Math.round(area.h * scale),
    tiles: parts.map(({ capture, bounds, part }) => ({
      capture,
      source: pixelRect(part, bounds, capture.width / bounds.w, capture.height / bounds.h),
      destination: pixelRect(part, area, scale, scale),
    })),
  };
}

export function selectionCopyRequested(
  event: Pick<KeyboardEvent, 'key' | 'isComposing' | 'repeat'>
) {
  return event.key === 'Enter' && !event.isComposing && !event.repeat;
}

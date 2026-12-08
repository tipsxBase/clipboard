import { describe, expect, it } from 'vitest';
import {
  captureTiles,
  dragSelection,
  selectionCopyRequested,
  windowSelectionAtPoint,
} from './selection';
import type { CaptureResult } from '@/types';

function display(id: number, x: number, y: number, scale: number): CaptureResult {
  return {
    id,
    x,
    y,
    path: '',
    width: 1000 * scale,
    height: 800 * scale,
    desktop_width: 1000,
    desktop_height: 800,
    scale_factor: scale,
  };
}

describe('screenshot selection', () => {
  it('composes a drag across a display left of the Retina display at a shared pixel scale', () => {
    const area = dragSelection({ x: 100, y: 100 }, { x: -100, y: 200 });
    const result = captureTiles(area, [display(1, -1000, 0, 1), display(2, 0, 0, 2)]);
    expect(result.width).toBe(400);
    expect(result.height).toBe(200);
    expect(result.tiles.map(({ source, destination }) => [source, destination])).toEqual([
      [
        { x: 900, y: 100, w: 100, h: 100 },
        { x: 0, y: 0, w: 200, h: 200 },
      ],
      [
        { x: 0, y: 200, w: 200, h: 200 },
        { x: 200, y: 0, w: 200, h: 200 },
      ],
    ]);
  });

  it('keeps a full single-display crop at its exact backing resolution', () => {
    const capture = { ...display(1, 0, 0, 1), width: 1501, height: 1200 };
    const result = captureTiles({ x: 0, y: 0, w: 1000, h: 800 }, [capture]);
    expect(result.width).toBe(1501);
    expect(result.height).toBe(1200);
    expect(result.tiles[0].destination).toEqual({ x: 0, y: 0, w: 1501, h: 1200 });
  });

  it('uses native desktop bounds for topmost window hit testing at mixed DPI', () => {
    const capture = { ...display(1, -1000, -800, 2), desktop_width: 2000 };
    const top = {
      id: 'front',
      owner_pid: 1,
      app_name: '',
      title: '',
      x: 500,
      y: -840,
      w: 600,
      h: 500,
    };
    const back = { ...top, id: 'back', x: 0, w: 1400 };
    capture.windows = [top, back];
    expect(windowSelectionAtPoint(capture, { x: 800, y: 100 }, { w: 1000, h: 800 })).toEqual({
      window: top,
      selection: { x: 750, y: 0, w: 250, h: 460 },
    });
  });

  it('treats Enter as copy outside text input and composition', () => {
    expect(selectionCopyRequested({ key: 'Enter', repeat: false, isComposing: false })).toBe(true);
    expect(selectionCopyRequested({ key: 'Enter', repeat: false, isComposing: true })).toBe(false);
    expect(selectionCopyRequested({ key: 'Enter', repeat: true, isComposing: false })).toBe(false);
  });
});

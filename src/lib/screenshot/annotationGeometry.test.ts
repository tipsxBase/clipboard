import { describe, expect, it } from 'vitest';
import { getShapeBounds, hitsShape, resizeShape } from './annotationGeometry';
import { EllipseTool } from './tools/EllipseTool';
import { RectTool } from './tools/RectTool';
import type { RectShape, TextShape, ToolState } from './types';

const config = {
  strokeColor: '#ff0000',
  strokeWidth: 4,
  fillColor: 'transparent',
  fontSize: 16,
  fontFamily: 'sans-serif',
};
const state: ToolState = {
  drawingConfig: config,
  selection: { x: 0, y: 0, w: 120, h: 80 },
};
const outline: RectShape = {
  id: 'rect',
  type: 'rect',
  x: 10,
  y: 10,
  w: 60,
  h: 40,
  strokeColor: '#ff0000',
  strokeWidth: 4,
  fillColor: 'transparent',
};

describe('annotation geometry', () => {
  it('commits the last pointer position and constrains Shift drags to a square or circle', () => {
    const rect = new RectTool();
    const ellipse = new EllipseTool();
    for (const tool of [rect, ellipse]) {
      tool.onMouseDown({ x: 100, y: 50 }, state);
      const result = tool.onMouseUp({ x: 20, y: 75 }, { ...state, constrain: true })!;
      expect(getShapeBounds(result)).toEqual({ x: 70, y: 50, w: 30, h: 30 });
    }
  });

  it('hits an outline without intercepting the shapes inside it', () => {
    expect(hitsShape(outline, { x: 11, y: 30 }, 3)).toBe(true);
    expect(hitsShape(outline, { x: 40, y: 30 }, 3)).toBe(false);
    expect(hitsShape({ ...outline, fillColor: '#ff0000' }, { x: 40, y: 30 }, 3)).toBe(true);
    const ellipse = {
      id: 'e',
      type: 'ellipse' as const,
      cx: 40,
      cy: 30,
      rx: 28,
      ry: 16,
      strokeWidth: 4,
      strokeColor: '#ff0000',
      fillColor: 'transparent',
    };
    expect(hitsShape(ellipse, { x: 12, y: 14 }, 3)).toBe(false);
    expect(hitsShape(ellipse, { x: 40, y: 14 }, 3)).toBe(true);
  });

  it('hits both wings of an arrow as well as its shaft', () => {
    const arrow = {
      id: 'arrow',
      type: 'arrow' as const,
      x1: 20,
      y1: 50,
      x2: 100,
      y2: 50,
      strokeColor: '#ff0000',
      strokeWidth: 9,
    };
    expect(hitsShape(arrow, { x: 62, y: 28 }, 4)).toBe(true);
    expect(hitsShape(arrow, { x: 62, y: 72 }, 4)).toBe(true);
    expect(hitsShape(arrow, { x: 40, y: 30 }, 4)).toBe(false);
  });

  it('keeps the opposite corner anchored when a resize handle crosses it', () => {
    const resized = resizeShape(outline, 'nw', { x: 80, y: 60 }, state.selection!);
    expect(getShapeBounds(resized)).toEqual({ x: 70, y: 50, w: 20, h: 20 });
  });

  it('measures multiline text in the same coordinates used for drawing', () => {
    const text: TextShape = {
      id: 'label',
      type: 'text',
      x: 10,
      y: 20,
      color: '#000',
      fontFamily: 'sans-serif',
      fontSize: 20,
      text: '你好，Clipo\n第二行',
    };
    const context = {
      save() {},
      restore() {},
      measureText(value: string) {
        return { width: value.length * 25 };
      },
    } as unknown as CanvasRenderingContext2D;
    expect(getShapeBounds(text, context)).toEqual({ x: 10, y: 20, w: 200, h: 48 });
    expect(hitsShape(text, { x: 205, y: 35 }, 0, context)).toBe(true);
    expect(hitsShape(text, { x: 10, y: 15 }, 0, context)).toBe(false);
  });
});

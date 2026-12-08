import type {
  ArrowShape,
  DrawingConfig,
  Point,
  ScaleFactor,
  SelectionRect,
  Shape,
  TextShape,
} from './types';

export const TEXT_LINE_HEIGHT = 1.2;

export function physicalSelection(rect: SelectionRect, scale: ScaleFactor): SelectionRect {
  return { x: rect.x * scale.x, y: rect.y * scale.y, w: rect.w * scale.x, h: rect.h * scale.y };
}

export function physicalDrawingConfig(config: DrawingConfig, scale: ScaleFactor): DrawingConfig {
  return {
    ...config,
    strokeWidth: config.strokeWidth * scale.x,
    fontSize: config.fontSize * scale.y,
  };
}

export function clampPoint(point: Point, bounds: SelectionRect | null): Point {
  if (!bounds) return point;
  return {
    x: Math.max(bounds.x, Math.min(point.x, bounds.x + bounds.w)),
    y: Math.max(bounds.y, Math.min(point.y, bounds.y + bounds.h)),
  };
}

export function dragShapeBounds(
  start: Point,
  point: Point,
  bounds: SelectionRect | null,
  square: boolean
): SelectionRect {
  const end = clampPoint(point, bounds);
  let dx = end.x - start.x;
  let dy = end.y - start.y;
  if (square) {
    const horizontal = dx < 0 ? -1 : 1;
    const vertical = dy < 0 ? -1 : 1;
    let side = Math.max(Math.abs(dx), Math.abs(dy));
    if (bounds) {
      side = Math.min(
        side,
        horizontal < 0 ? start.x - bounds.x : bounds.x + bounds.w - start.x,
        vertical < 0 ? start.y - bounds.y : bounds.y + bounds.h - start.y
      );
    }
    dx = horizontal * Math.max(0, side);
    dy = vertical * Math.max(0, side);
  }
  return {
    x: Math.min(start.x, start.x + dx),
    y: Math.min(start.y, start.y + dy),
    w: Math.abs(dx),
    h: Math.abs(dy),
  };
}

export function annotationFont(shape: Pick<TextShape, 'fontSize' | 'fontFamily'>): string {
  return `${shape.fontSize}px ${shape.fontFamily}`;
}

function textBounds(shape: TextShape, ctx?: CanvasRenderingContext2D): SelectionRect {
  const lines = shape.text.split('\n');
  let width = shape.fontSize;
  if (ctx?.measureText) {
    ctx.save();
    ctx.font = annotationFont(shape);
    for (const line of lines) width = Math.max(width, ctx.measureText(line).width);
    ctx.restore();
  }
  return { x: shape.x, y: shape.y, w: width, h: lines.length * shape.fontSize * TEXT_LINE_HEIGHT };
}

export function arrowWings(shape: ArrowShape): [Point, Point] {
  const angle = Math.atan2(shape.y2 - shape.y1, shape.x2 - shape.x1);
  const length = shape.strokeWidth * 4 + 8;
  const endpoint = (side: number) => ({
    x: shape.x2 - length * Math.cos(angle + (side * Math.PI) / 6),
    y: shape.y2 - length * Math.sin(angle + (side * Math.PI) / 6),
  });
  return [endpoint(-1), endpoint(1)];
}

export function getShapeBounds(shape: Shape, ctx?: CanvasRenderingContext2D): SelectionRect {
  switch (shape.type) {
    case 'rect':
    case 'blur':
    case 'mosaic':
      return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
    case 'ellipse':
      return { x: shape.cx - shape.rx, y: shape.cy - shape.ry, w: shape.rx * 2, h: shape.ry * 2 };
    case 'number':
      return {
        x: shape.x - shape.radius,
        y: shape.y - shape.radius,
        w: shape.radius * 2,
        h: shape.radius * 2,
      };
    case 'arrow': {
      const [leftWing, rightWing] = arrowWings(shape);
      const left = Math.min(shape.x1, shape.x2, leftWing.x, rightWing.x);
      const top = Math.min(shape.y1, shape.y2, leftWing.y, rightWing.y);
      return {
        x: left,
        y: top,
        w: Math.max(shape.x1, shape.x2, leftWing.x, rightWing.x) - left,
        h: Math.max(shape.y1, shape.y2, leftWing.y, rightWing.y) - top,
      };
    }
    case 'pen': {
      if (!shape.points.length) return { x: 0, y: 0, w: 0, h: 0 };
      let left = Infinity,
        top = Infinity,
        right = -Infinity,
        bottom = -Infinity;
      for (const point of shape.points) {
        left = Math.min(left, point.x);
        top = Math.min(top, point.y);
        right = Math.max(right, point.x);
        bottom = Math.max(bottom, point.y);
      }
      return { x: left, y: top, w: right - left, h: bottom - top };
    }
    case 'text':
      return textBounds(shape, ctx);
  }
}

function withinRect(point: Point, bounds: SelectionRect, pad = 0): boolean {
  return (
    point.x >= bounds.x - pad &&
    point.x <= bounds.x + bounds.w + pad &&
    point.y >= bounds.y - pad &&
    point.y <= bounds.y + bounds.h + pad
  );
}

function withinEllipse(dx: number, dy: number, rx: number, ry: number): boolean {
  return rx > 0 && ry > 0 && (dx / rx) ** 2 + (dy / ry) ** 2 <= 1;
}

function distanceToLine(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (!lengthSquared) return Math.hypot(point.x - start.x, point.y - start.y);
  const fraction = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)
  );
  return Math.hypot(point.x - start.x - fraction * dx, point.y - start.y - fraction * dy);
}

export function hitsShape(
  shape: Shape,
  point: Point,
  padding: number,
  ctx?: CanvasRenderingContext2D
): boolean {
  const tolerance = padding + ('strokeWidth' in shape ? shape.strokeWidth / 2 : 0);
  switch (shape.type) {
    case 'rect': {
      const box = getShapeBounds(shape);
      return (
        withinRect(point, box, tolerance) &&
        ((Boolean(shape.fillColor) && shape.fillColor !== 'transparent') ||
          !withinRect(point, box, -tolerance))
      );
    }
    case 'ellipse': {
      const x = point.x - shape.cx,
        y = point.y - shape.cy;
      return (
        withinEllipse(x, y, shape.rx + tolerance, shape.ry + tolerance) &&
        ((Boolean(shape.fillColor) && shape.fillColor !== 'transparent') ||
          !withinEllipse(x, y, shape.rx - tolerance, shape.ry - tolerance))
      );
    }
    case 'number':
      return Math.hypot(point.x - shape.x, point.y - shape.y) <= shape.radius + padding;
    case 'arrow': {
      const tip = { x: shape.x2, y: shape.y2 };
      const segments = [{ x: shape.x1, y: shape.y1 }, ...arrowWings(shape)];
      return segments.some((pointOnArrow) => distanceToLine(point, tip, pointOnArrow) <= tolerance);
    }
    case 'pen':
      return shape.points.some(
        (end, index) =>
          distanceToLine(point, shape.points[Math.max(0, index - 1)], end) <= tolerance
      );
    default:
      return withinRect(point, getShapeBounds(shape, ctx), padding);
  }
}

export function resizeShape(
  shape: Shape,
  handle: string,
  delta: Point,
  bounds: SelectionRect | null
): Shape {
  if (shape.type !== 'rect' && shape.type !== 'ellipse') return shape;
  const { x, y, w, h } = getShapeBounds(shape);
  const start = clampPoint(
    {
      x: x + (handle.includes('e') ? w + delta.x : handle.includes('w') ? delta.x : 0),
      y: y + (handle.includes('s') ? h + delta.y : handle.includes('n') ? delta.y : 0),
    },
    bounds
  );
  const fixedX = handle.includes('w') ? x + w : x;
  const fixedY = handle.includes('n') ? y + h : y;
  const resizeX = handle.includes('e') || handle.includes('w');
  const resizeY = handle.includes('n') || handle.includes('s');
  const left = resizeX ? Math.min(start.x, fixedX) : x;
  const top = resizeY ? Math.min(start.y, fixedY) : y;
  const width = resizeX ? Math.abs(start.x - fixedX) : w;
  const height = resizeY ? Math.abs(start.y - fixedY) : h;
  if (shape.type === 'rect') return { ...shape, x: left, y: top, w: width, h: height };
  return { ...shape, cx: left + width / 2, cy: top + height / 2, rx: width / 2, ry: height / 2 };
}

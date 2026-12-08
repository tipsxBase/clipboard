import { dragShapeBounds } from '../annotationGeometry';
import type { EllipseShape, Point, Shape, ToolState } from '../types';
import { type BaseTool, genShapeId } from './BaseTool';

export class EllipseTool implements BaseTool {
  readonly type = 'ellipse' as const;
  private tempShape: EllipseShape | null = null;
  private startPos: Point = { x: 0, y: 0 };

  onActivate(): void {}
  onDeactivate(): void {
    this.tempShape = null;
  }

  onMouseDown(pos: Point, state: ToolState): void {
    this.startPos = { ...pos };
    this.tempShape = {
      id: genShapeId(),
      type: 'ellipse',
      cx: pos.x,
      cy: pos.y,
      rx: 0,
      ry: 0,
      strokeColor: state.drawingConfig.strokeColor,
      strokeWidth: state.drawingConfig.strokeWidth,
      fillColor: state.drawingConfig.fillColor,
    };
  }

  onMouseMove(pos: Point, state: ToolState): void {
    if (!this.tempShape) return;
    const { x, y, w, h } = dragShapeBounds(
      this.startPos,
      pos,
      state.selection,
      state.constrain ?? false
    );
    this.tempShape = { ...this.tempShape, cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2 };
  }

  onMouseUp(pos: Point, state: ToolState): Shape | null {
    this.onMouseMove(pos, state);
    const shape = this.tempShape;
    this.tempShape = null;
    if (!shape || shape.rx < 2.5 || shape.ry < 2.5) return null;
    return shape;
  }

  renderTemp(ctx: CanvasRenderingContext2D): void {
    if (this.tempShape) this.renderShape(ctx, this.tempShape);
  }

  renderShape(ctx: CanvasRenderingContext2D, shape: Shape): void {
    const s = shape as EllipseShape;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(s.cx, s.cy, s.rx, s.ry, 0, 0, Math.PI * 2);
    if (s.fillColor && s.fillColor !== 'transparent') {
      ctx.fillStyle = s.fillColor;
      ctx.fill();
    }
    ctx.strokeStyle = s.strokeColor;
    ctx.lineWidth = s.strokeWidth;
    ctx.stroke();
    ctx.restore();
  }

  getCursor(): string {
    return 'crosshair';
  }

  getTempShape(): Shape | null {
    return this.tempShape;
  }
}

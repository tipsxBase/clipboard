import type { NumberShape, Point, Shape, ToolState } from '../types';
import { genShapeId, type BaseTool } from './BaseTool';

export class NumberTool implements BaseTool {
  readonly type = 'number' as const;
  private preview: NumberShape | null = null;

  onActivate(): void {}

  onDeactivate(): void {
    this.preview = null;
  }

  onMouseDown(pos: Point, state: ToolState): void {
    const value = state.nextNumber ?? 1;
    const fontSize = state.drawingConfig.fontSize;
    this.preview = {
      id: genShapeId(),
      type: 'number',
      x: pos.x,
      y: pos.y,
      value,
      radius: Math.max(fontSize * 0.82, String(value).length * fontSize * 0.35 + fontSize * 0.3),
      fontSize,
      color: state.drawingConfig.strokeColor,
    };
  }

  onMouseMove(pos: Point): void {
    if (this.preview) this.preview = { ...this.preview, ...pos };
  }

  onMouseUp(pos: Point): Shape | null {
    this.onMouseMove(pos);
    const shape = this.preview;
    this.preview = null;
    return shape;
  }

  renderTemp(ctx: CanvasRenderingContext2D): void {
    if (this.preview) this.renderShape(ctx, this.preview);
  }

  renderShape(ctx: CanvasRenderingContext2D, shape: Shape): void {
    if (shape.type !== 'number') return;
    const { x, y, radius, fontSize, color, value } = shape;
    const rgb = parseInt(color.slice(1), 16);
    const luminance =
      0.299 * ((rgb >> 16) & 255) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255);
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, radius, radius, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `bold ${fontSize}px sans-serif`;
    ctx.fillStyle = luminance >= 150 ? '#111' : '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(value), x, y);
    ctx.restore();
  }

  getCursor(): string {
    return 'crosshair';
  }

  getTempShape(): Shape | null {
    return this.preview;
  }
}

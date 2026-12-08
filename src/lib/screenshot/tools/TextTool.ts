import { annotationFont, TEXT_LINE_HEIGHT } from '../annotationGeometry';
import type { Point, Shape, TextShape, ToolState } from '../types';
import { type BaseTool, genShapeId } from './BaseTool';

export class TextTool implements BaseTool {
  readonly type = 'text' as const;

  onActivate(): void {}
  onDeactivate(): void {}
  onMouseDown(): void {}
  onMouseMove(): void {}

  onMouseUp(): Shape | null {
    return null;
  }

  /** 文字输入完成，创建 TextShape */
  completeText(text: string, pos: Point, config: ToolState['drawingConfig']): TextShape | null {
    if (!text.trim()) return null;
    return {
      id: genShapeId(),
      type: 'text',
      x: pos.x,
      y: pos.y,
      text,
      fontSize: config.fontSize,
      fontFamily: config.fontFamily,
      color: config.strokeColor,
    };
  }

  renderTemp(_ctx: CanvasRenderingContext2D): void {
    // 文字工具无临时预览（TextInput 由 React 渲染）
  }

  renderShape(ctx: CanvasRenderingContext2D, shape: Shape): void {
    const s = shape as TextShape;
    ctx.save();
    ctx.font = annotationFont(s);
    ctx.fillStyle = s.color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    // 支持多行文本
    const lines = s.text.split('\n');
    lines.forEach((line, i) => {
      ctx.fillText(line, s.x, s.y + i * (s.fontSize * TEXT_LINE_HEIGHT));
    });
    ctx.restore();
  }

  getCursor(): string {
    return 'text';
  }

  getTempShape(): Shape | null {
    return null;
  }
}

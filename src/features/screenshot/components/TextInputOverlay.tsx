import React, { useRef, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TEXT_LINE_HEIGHT } from '../../../lib/screenshot/annotationGeometry';
import type { DrawingConfig, Point, SelectionRect } from '../../../lib/screenshot/types';

interface TextInputOverlayProps {
  pos: Point; // 物理像素坐标
  config: DrawingConfig;
  scaleFactor: { x: number; y: number };
  selection: SelectionRect | null;
  initialValue?: string;
  editorRef: React.RefObject<HTMLTextAreaElement>;
  onComplete: (text: string) => void;
  onCancel: () => void;
}

export function TextInputOverlay({
  pos,
  config,
  scaleFactor,
  selection,
  initialValue = '',
  editorRef,
  onComplete,
  onCancel,
}: TextInputOverlayProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initialValue);
  const completedRef = useRef(false);

  // 转换到逻辑像素坐标
  const logicalX = pos.x / scaleFactor.x;
  const logicalY = pos.y / scaleFactor.y;

  const fontSize = config.fontSize / scaleFactor.y;
  const right = Math.min(
    window.innerWidth,
    selection ? selection.x + selection.w : window.innerWidth
  );
  const bottom = Math.min(
    window.innerHeight,
    selection ? selection.y + selection.h : window.innerHeight
  );
  const width = Math.max(1, right - logicalX);
  const height = Math.max(fontSize * TEXT_LINE_HEIGHT, bottom - logicalY);

  useEffect(() => {
    const editor = editorRef.current;
    editor?.focus();
    editor?.setSelectionRange(editor.value.length, editor.value.length);
  }, [editorRef]);

  const completeOnce = () => {
    if (completedRef.current) return;
    completedRef.current = true;
    onComplete(value);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      completeOnce();
    } else if (e.key === 'Escape') {
      completedRef.current = true;
      onCancel();
    }
  };

  return (
    <div
      className="absolute z-60 pointer-events-auto"
      style={{ left: logicalX, top: logicalY }}
      data-no-interaction
      onMouseDown={(e) => e.stopPropagation()}
    >
      <textarea
        ref={editorRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={completeOnce}
        aria-label={t('screenshot.annotationText')}
        wrap="off"
        className="block resize-none border-0 bg-transparent p-0 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
        style={{
          color: config.strokeColor,
          fontSize,
          fontFamily: config.fontFamily,
          lineHeight: TEXT_LINE_HEIGHT,
          caretColor: config.strokeColor,
          width,
          height: Math.min(
            height,
            Math.ceil(value.split('\n').length * fontSize * TEXT_LINE_HEIGHT)
          ),
        }}
        placeholder={t('screenshot.annotationText')}
      />
    </div>
  );
}

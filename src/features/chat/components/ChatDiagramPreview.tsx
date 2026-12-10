import { Minus, Plus } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogContent, DialogTitle } from '@/components/ui/dialog';
import { chatMessageActionClass } from './ChatCopyAction';

export interface ChatDiagramImage {
  url: string;
  width: number;
  height: number;
}

const fitView = { scale: 1, x: 0, y: 0 };
const step = Math.SQRT2;
const canvasPadding = 32;

export function ChatDiagramPreview({ image }: { image: ChatDiagramImage }) {
  const { i18n, t } = useTranslation();
  const [view, setView] = useState(fitView);
  const [fit, setFit] = useState(1);
  const [dragging, setDragging] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | undefined>(undefined);
  const zoomed = view.scale > 1;
  const maxScale = Math.max(1, 4 / fit);
  const percent = new Intl.NumberFormat(i18n?.language, {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(fit * view.scale);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      const availableWidth = element.clientWidth - canvasPadding;
      const availableHeight = element.clientHeight - canvasPadding;
      if (availableWidth <= 0 || availableHeight <= 0) return;
      setFit(Math.min(1, availableWidth / image.width, availableHeight / image.height));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [image.height, image.width]);

  function clamp(view: typeof fitView, element: HTMLDivElement) {
    const maximumX = Math.max(
      0,
      (image.width * fit * view.scale - element.clientWidth + canvasPadding) / 2
    );
    const maximumY = Math.max(
      0,
      (image.height * fit * view.scale - element.clientHeight + canvasPadding) / 2
    );
    return {
      scale: view.scale,
      x: Math.min(maximumX, Math.max(-maximumX, view.x)),
      y: Math.min(maximumY, Math.max(-maximumY, view.y)),
    };
  }

  function move(x: number, y: number) {
    const element = viewport.current;
    if (element)
      setView((previous) => clamp({ ...previous, x: previous.x + x, y: previous.y + y }, element));
  }

  function zoom(factor: number, x = 0, y = 0) {
    const element = viewport.current;
    if (!element) return;
    setView((previous) => {
      const scale = Math.min(maxScale, Math.max(1, previous.scale * factor));
      if (scale === 1) return fitView;
      const ratio = scale / previous.scale;
      return clamp(
        { scale, x: x + (previous.x - x) * ratio, y: y + (previous.y - y) * ratio },
        element
      );
    });
  }

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? element.clientHeight
            : 1;
      if (event.ctrlKey || event.metaKey) {
        const rect = element.getBoundingClientRect();
        zoom(
          Math.exp(event.deltaY * unit * -0.01),
          event.clientX - rect.left - rect.width / 2,
          event.clientY - rect.top - rect.height / 2
        );
      } else {
        const horizontal = event.shiftKey && !event.deltaX;
        move(
          -unit * (horizontal ? event.deltaY : event.deltaX),
          horizontal ? 0 : -unit * event.deltaY
        );
      }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  });

  function handleKey(event: KeyboardEvent) {
    if (event.altKey) return;
    if (event.key === '0') {
      event.preventDefault();
      setView(fitView);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      if (event.key === '+' || event.key === '=' || event.key === '-') {
        event.preventDefault();
        zoom(event.key === '-' ? 1 / step : step);
      }
      return;
    }
    const element = viewport.current;
    if (!element || !zoomed) return;
    const portion = event.shiftKey ? 1 : 0.15;
    const x = portion * element.clientWidth;
    const y = portion * element.clientHeight;
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [x, 0],
      ArrowRight: [-x, 0],
      ArrowUp: [0, y],
      ArrowDown: [0, -y],
    };
    const direction = directions[event.key];
    if (direction) {
      event.preventDefault();
      move(...direction);
    }
  }

  return (
    <DialogContent
      aria-describedby={undefined}
      className="h-[90vh] max-w-[90vw] grid-rows-[minmax(0,1fr)_auto] overflow-hidden pt-10"
      onKeyDown={handleKey}
      onEscapeKeyDown={(event) => {
        if (!zoomed) return;
        event.preventDefault();
        setView(fitView);
      }}
    >
      <DialogTitle className="sr-only">{t('chat.diagram')}</DialogTitle>
      <div
        ref={viewport}
        className="chat-diagram-preview"
        data-zoomed={zoomed}
        data-dragging={dragging}
        onPointerDown={(event) => {
          if (!zoomed || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const previous = drag.current;
          if (!previous || previous.id !== event.pointerId) return;
          move(event.clientX - previous.x, event.clientY - previous.y);
          drag.current = { id: previous.id, x: event.clientX, y: event.clientY };
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
          setDragging(false);
        }}
      >
        <img
          src={image.url}
          alt={t('chat.diagram')}
          draggable={false}
          style={{
            width: image.width * fit,
            height: image.height * fit,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        />
      </div>
      <div className="chat-diagram-toolbar">
        <button
          type="button"
          className={chatMessageActionClass}
          aria-label={t('chat.zoomOut')}
          disabled={!zoomed}
          onClick={() => zoom(1 / step)}
        >
          <Minus className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          className={chatMessageActionClass}
          aria-label={t('chat.resetZoom')}
          onClick={() => setView(fitView)}
        >
          <span className="tabular-nums">{percent}</span>
        </button>
        <button
          type="button"
          className={chatMessageActionClass}
          aria-label={t('chat.zoomIn')}
          disabled={view.scale >= maxScale}
          onClick={() => zoom(step)}
        >
          <Plus className="size-4" aria-hidden="true" />
        </button>
      </div>
    </DialogContent>
  );
}

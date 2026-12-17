import { useOutletContext } from 'react-router-dom';
import { cn } from '@/lib/utils';
import type { WorkspaceOutletContext } from './workspaceContext';
import { type ReactNode, type Ref, useCallback, useEffect, useRef } from 'react';

export function WorkspaceSidebar({
  label,
  children,
  sidebarRef,
}: {
  label: string;
  children: ReactNode;
  sidebarRef?: Ref<HTMLElement>;
}) {
  const shell = useOutletContext<WorkspaceOutletContext>();
  const collapsed = shell?.sidebarCollapsed ?? false;
  return (
    <>
      <aside
        id="workspace-sidebar"
        ref={sidebarRef}
        aria-label={label}
        hidden={collapsed}
        className={cn(
          'workspace-module-sidebar min-w-0 shrink-0 flex-col overflow-hidden border-r border-border/60',
          collapsed ? 'hidden' : 'flex'
        )}
      >
        {children}
      </aside>
      {!collapsed && shell?.resizeSidebar && <ResizeHandle onResize={shell.resizeSidebar} />}
    </>
  );
}

interface ResizeHandleProps {
  onResize: (delta: number) => void;
}

function ResizeHandle({ onResize }: ResizeHandleProps) {
  const isDragging = useRef(false);
  const lastX = useRef(0);
  const pendingDelta = useRef(0);
  const rafId = useRef(0);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    isDragging.current = true;
    lastX.current = e.clientX;
    pendingDelta.current = 0;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!isDragging.current) return;
      pendingDelta.current += e.clientX - lastX.current;
      lastX.current = e.clientX;

      if (!rafId.current) {
        rafId.current = requestAnimationFrame(() => {
          if (pendingDelta.current !== 0) {
            onResize(pendingDelta.current);
            pendingDelta.current = 0;
          }
          rafId.current = 0;
        });
      }
    };

    const handlePointerUp = () => {
      if (isDragging.current) {
        isDragging.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        if (rafId.current) {
          cancelAnimationFrame(rafId.current);
          rafId.current = 0;
        }
        if (pendingDelta.current !== 0) {
          onResize(pendingDelta.current);
          pendingDelta.current = 0;
        }
      }
    };

    document.addEventListener('pointermove', handlePointerMove);
    document.addEventListener('pointerup', handlePointerUp);
    document.addEventListener('lostpointercapture', handlePointerUp);
    window.addEventListener('blur', handlePointerUp);
    return () => {
      window.removeEventListener('blur', handlePointerUp);
      document.removeEventListener('lostpointercapture', handlePointerUp);
      if (isDragging.current) {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
      document.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerup', handlePointerUp);
      if (rafId.current) cancelAnimationFrame(rafId.current);
    };
  }, [onResize]);

  return (
    <div
      className="relative z-30 w-1 shrink-0 self-stretch touch-none cursor-col-resize bg-transparent transition-colors hover:bg-border"
      onPointerDown={handlePointerDown}
    />
  );
}

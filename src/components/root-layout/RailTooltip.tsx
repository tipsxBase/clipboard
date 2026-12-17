import { invoke } from '@tauri-apps/api/core';
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

// Only one native bubble exists. Serialize IPC and skip superseded work, so a
// late cleanup from a previous trigger cannot dismiss the next trigger.
let pending = Promise.resolve();
let owner: symbol | undefined;

function showNative(trigger: HTMLElement, label: string, fallback: () => void) {
  const token = Symbol();
  owner = token;
  pending = pending.then(async () => {
    if (owner !== token) return;
    const bounds = trigger.getBoundingClientRect();
    const shown = await invoke<boolean>('rail_tooltip', {
      hint: {
        text: label,
        updatePhase: trigger.dataset.updatePhase,
        right: bounds.right,
        center: bounds.top + bounds.height / 2,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        dark: document.documentElement.classList.contains('dark'),
      },
    }).catch(() => false);
    if (!shown && owner === token) fallback();
  });
  return () => {
    if (owner !== token) return;
    owner = undefined;
    pending = pending.then(async () => {
      if (!owner) await invoke('rail_tooltip', { hint: null }).catch(() => {});
    });
  };
}

export function RailTooltip({
  label,
  notice,
  children,
}: {
  label: string;
  notice?: string;
  children: ReactElement;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [fallback, setFallback] = useState(false);
  const native = !fallback && '__TAURI_INTERNALS__' in window;
  const text = notice || (open ? label : '');

  useLayoutEffect(() => {
    if (!native || !text || !trigger.current) return;
    const release = showNative(trigger.current, text, () => setFallback(true));
    const dismiss = () => {
      release();
      setOpen(false);
    };
    window.addEventListener('blur', dismiss);
    window.addEventListener('resize', dismiss);
    window.addEventListener('pagehide', dismiss);
    document.addEventListener('visibilitychange', dismiss);
    return () => {
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('pagehide', dismiss);
      document.removeEventListener('visibilitychange', dismiss);
      release();
    };
  }, [native, text]);

  return (
    <>
      <Tooltip open={open} onOpenChange={setOpen} disableHoverableContent>
        <TooltipTrigger asChild ref={trigger}>
          {children}
        </TooltipTrigger>
        <TooltipContent
          side="right"
          sideOffset={4}
          className={native || notice ? 'sr-only pointer-events-none animate-none!' : undefined}
        >
          {label}
        </TooltipContent>
      </Tooltip>
      {notice && (
        <div
          role="status"
          className={
            native
              ? 'sr-only'
              : 'pointer-events-none absolute left-full top-1/2 z-50 ml-2 w-max max-w-xs -translate-y-1/2 rounded-lg bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10'
          }
        >
          {notice}
        </div>
      )}
    </>
  );
}

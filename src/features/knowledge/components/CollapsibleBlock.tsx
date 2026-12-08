/**
 * CollapsibleBlock — a reusable collapsible section for AI message blocks.
 * Used for "thinking" process and tool-call details in the chat workspace.
 */
import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

interface CollapsibleBlockProps {
  title: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  headerClassName?: string;
}

export function CollapsibleBlock({
  title,
  children,
  defaultOpen = false,
  className,
  headerClassName,
}: CollapsibleBlockProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className={cn('rounded-lg border border-border/40 overflow-hidden my-1.5', className)}>
      <button
        type="button"
        aria-expanded={open}
        className={cn(
          'w-full flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors text-left',
          headerClassName
        )}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? (
          <ChevronDown className="size-3 shrink-0" />
        ) : (
          <ChevronRight className="size-3 shrink-0" />
        )}
        <span className="flex-1 truncate">{title}</span>
      </button>
      {open && (
        <div className="px-2.5 py-2 text-xs border-t border-border/40 bg-muted/20">{children}</div>
      )}
    </div>
  );
}

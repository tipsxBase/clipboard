import type { useSettings } from '@/hooks/useSettings';

export interface WorkspaceOutletContext {
  settings: ReturnType<typeof useSettings>;
  sidebarCollapsed: boolean;
  resizeSidebar: (delta: number) => void;
}

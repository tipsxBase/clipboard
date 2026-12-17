import type { useSettings } from '@/hooks/useSettings';
import type { useUpdater } from '@/hooks/useUpdater';

export interface WorkspaceOutletContext {
  settings: ReturnType<typeof useSettings>;
  sidebarCollapsed: boolean;
  resizeSidebar: (delta: number) => void;
  updater: ReturnType<typeof useUpdater>;
}

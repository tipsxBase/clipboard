import type { useSettings } from '@/hooks/useSettings';

export interface WorkspaceOutletContext {
  settings: ReturnType<typeof useSettings>;
  sidebarCollapsed: boolean;
  resizeKnowledgeSidebar: (delta: number) => void;
}

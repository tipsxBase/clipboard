import type { WorkspaceManifest, ViewHandler } from './workspace.ts';
export function packWorkspace<State>(
  manifest: WorkspaceManifest,
  handler: ViewHandler<State>
): Uint8Array;

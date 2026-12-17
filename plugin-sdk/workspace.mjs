import { packMain } from './archive.mjs';
import { workspaceSource } from './workspace.ts';

export function packWorkspace(manifest, handler) {
  const { header, body } = workspaceSource(manifest, handler);
  return packMain(header, body);
}

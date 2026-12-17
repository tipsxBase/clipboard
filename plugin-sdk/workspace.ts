import { validate } from './text.ts';

interface ViewIdentity {
  id: string;
  name: string;
  version: string;
  apiVersion: 1;
}

interface Contributions<Kind> {
  view: { type: Kind };
  activity?: { title: string; icon: 'calendar' | 'panels-top-left' | 'pencil-ruler' | 'network' };
}

export type WorkspaceManifest = ViewIdentity &
  (
    | { permissions: readonly ['workspace.view']; contributes: Contributions<'standalone'> }
    | {
        permissions: readonly ['workspace.view', 'storage.private'];
        contributes: Contributions<'collection'>;
      }
  );

export type Block =
  | { type: 'heading' | 'text'; text: string }
  | { type: 'field'; key: string; label: string; value: string }
  | { type: 'button'; key: string; label: string }
  | { type: 'check'; key: string; label: string; checked: boolean }
  | { type: 'list'; items: string[] };

export interface ViewEvent<State> {
  state: State | null;
  action: string | null;
  values: Record<string, string>;
}
export interface ViewResult<State> {
  state: State;
  blocks: Block[];
}
export type ViewHandler<State> = (event: ViewEvent<State>) => ViewResult<State>;

// Build-time only. The host independently validates the manifest and every response.
export function workspaceSource<State>(manifest: WorkspaceManifest, handler: ViewHandler<State>) {
  const { permissions, contributes, ...identity } = manifest;
  validate({ ...identity, permissions: ['selectedText'] });
  const { view, activity } = contributes;
  const expected =
    view.type === 'collection' ? ['workspace.view', 'storage.private'] : ['workspace.view'];
  if (
    JSON.stringify(permissions) !== JSON.stringify(expected) ||
    Object.keys(contributes).some((k) => k !== 'view' && k !== 'activity') ||
    (view.type !== 'standalone' && view.type !== 'collection') ||
    Object.keys(view).length !== 1 ||
    (activity !== undefined &&
      (!activity ||
        Object.keys(activity).length !== 2 ||
        typeof activity.title !== 'string' ||
        !activity.title.trim() ||
        new TextEncoder().encode(activity.title).length > 64 ||
        /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(activity.title) ||
        !['calendar', 'panels-top-left', 'pencil-ruler', 'network'].includes(activity.icon)))
  )
    throw Error('Invalid workspace manifest');
  const header = JSON.stringify(manifest);
  const body = 'raw => JSON.stringify((' + handler.toString() + ')(JSON.parse(raw)))\n';
  if (new TextEncoder().encode('// ' + header + '\n' + body).length > 256 * 1024)
    throw Error('Workspace source exceeds 256 KiB');
  return { header, body };
}

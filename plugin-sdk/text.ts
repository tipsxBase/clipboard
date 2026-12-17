/** Clipo text extension v1. No imports or runtime dependencies. */
export interface TextManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly apiVersion: 1;
  readonly permissions: readonly ['selectedText'];
}
export type Transform = (text: string) => string;

export function validate(manifest: TextManifest) {
  const { id, name, version, apiVersion, permissions } = manifest;
  if (
    Object.keys(manifest).length !== 5 ||
    typeof id !== 'string' ||
    id.length > 80 ||
    !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(id) ||
    id.startsWith('clipo.') ||
    typeof name !== 'string' ||
    !name.trim() ||
    new TextEncoder().encode(name).length > 100 ||
    /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name) ||
    typeof version !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    version.split('.').some((part) => String(Number(part)) !== part || Number(part) > 4294967295) ||
    apiVersion !== 1 ||
    !Array.isArray(permissions) ||
    permissions.length !== 1 ||
    permissions[0] !== 'selectedText'
  )
    throw Error('Invalid Clipo text manifest');
}

export function pack(manifest: TextManifest, expression: string) {
  validate(manifest);
  const source = '// ' + JSON.stringify(manifest) + '\n' + expression.trim() + '\n';
  if (!expression.trim() || new TextEncoder().encode(source).length > 256 * 1024)
    throw Error('Invalid plugin size');
  return source;
}

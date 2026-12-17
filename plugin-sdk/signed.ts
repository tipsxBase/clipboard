// Pinned independently of the remote registry. Do not load a key from the envelope.
export const registryKey = 'VBbHlzNmsQSrhAU3AeECNICDcDE/qpDwDmWDFieLlYc=';
export const signedIndex =
  'https://raw.githubusercontent.com/tipsxBase/clipo-plugins/main/registry/packages.json';
export const signedBase =
  'https://raw.githubusercontent.com/tipsxBase/clipo-plugins/view-packages/';

export interface PackageEntry {
  id: string;
  name: string;
  version: string;
  apiVersion: 1;
  permissions: readonly string[];
  publisher: string;
  url: string;
  sha256: string;
  size: number;
  contentSha256: string;
  recordHash?: string;
  scriptHash?: string;
}

export interface SignedIndex {
  sequence: number;
  signature: string;
  entries: PackageEntry[];
  known: Map<string, PackageEntry>;
}

function base64(value: string, size: number) {
  const raw = atob(value);
  if (raw.length !== size || btoa(raw) !== value) throw Error('integrity');
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
export function compareRelease(a: string, b: string) {
  const right = b.split('.').map(Number);
  for (const [i, value] of a.split('.').entries()) {
    const d = Number(value) - right[i];
    if (d !== 0) return d;
  }
  return 0;
}
const hash = (s: string) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const editorPermissions = ['workspace.view', 'storage.private', 'editor.drawing'];
export function validateEntry(row: PackageEntry) {
  const {
    id,
    name,
    version,
    publisher,
    permissions,
    apiVersion,
    url,
    sha256,
    size,
    contentSha256,
  } = row;
  const canvas = id === 'clipo.canvas';
  const editor = canvas || id === 'clipo.drawio';
  if (
    Object.keys(row).length !== (editor ? 12 : 10) ||
    typeof id !== 'string' ||
    !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(id) ||
    id.length > 80 ||
    publisher !== id.split('.')[0] ||
    typeof version !== 'string' ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
    version.split('.').some((n) => Number(n) > 4294967295) ||
    apiVersion !== 1 ||
    typeof name !== 'string' ||
    !name.trim() ||
    new TextEncoder().encode(name).length > 100 ||
    /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name) ||
    url !== id + '-' + version + '.clpx' ||
    !hash(sha256) ||
    !hash(contentSha256) ||
    !Number.isSafeInteger(size) ||
    size < 22 ||
    size > (editor ? 134217728 : 524288) ||
    JSON.stringify(permissions) !== JSON.stringify(editor ? editorPermissions : ['selectedText'])
  )
    throw Error('invalid');
  if (editor) {
    if (
      name !== (canvas ? 'Excalidraw' : 'Draw.io') ||
      !hash(row.recordHash!) ||
      compareRelease(version, canvas ? '1.4.1' : '1.1.1') < 0
    )
      throw Error('incompatible');
    base64(row.scriptHash!, 32);
  } else if (publisher === 'clipo') throw Error('reserved');
}

export async function verifyIndex(raw: string, previous?: SignedIndex): Promise<SignedIndex> {
  if (new TextEncoder().encode(raw).length > 262144) throw Error('size');
  const envelope = JSON.parse(raw);
  const { sequence, payload, signature } = envelope;
  if (
    Object.keys(envelope).length !== 3 ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    typeof payload !== 'string' ||
    typeof signature !== 'string'
  )
    throw Error('invalid');
  const key = await crypto.subtle.importKey('raw', base64(registryKey, 32), 'Ed25519', false, [
    'verify',
  ]);
  const message = new TextEncoder().encode('clipo-packages-v1\n' + sequence + '\n' + payload);
  if (!(await crypto.subtle.verify('Ed25519', key, base64(signature, 64), message)))
    throw Error('signature');
  if (
    previous &&
    (sequence < previous.sequence ||
      (sequence === previous.sequence && signature !== previous.signature))
  )
    throw Error('rollback');
  const entries: PackageEntry[] = JSON.parse(payload);
  if (!Array.isArray(entries) || JSON.stringify(entries) !== payload) throw Error('invalid');
  const known = new Map(previous?.known);
  const ids = new Set<string>();
  for (const row of entries) {
    validateEntry(row);
    if (ids.has(row.id)) throw Error('duplicate');
    ids.add(row.id);
    const prior = known.get(row.id);
    if (
      prior &&
      (compareRelease(row.version, prior.version) < 0 ||
        (row.version === prior.version && JSON.stringify(row) !== JSON.stringify(prior)))
    )
      throw Error('conflict');
    known.set(row.id, row);
  }
  return { sequence, signature, entries, known };
}

export async function verifyArchive(
  index: SignedIndex,
  row: PackageEntry,
  bytes: Uint8Array & { buffer: ArrayBuffer }
) {
  if (!index.entries.includes(row) || bytes.length !== row.size) throw Error('integrity');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') !== row.sha256)
    throw Error('integrity');
  return bytes;
}

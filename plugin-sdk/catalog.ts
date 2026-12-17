import { validate, type TextManifest } from './text';

export interface RegistryEntry extends TextManifest {
  readonly publisher: string;
  readonly url: string;
  readonly sha256: string;
}

export function compareVersions(a: string, b: string) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export function parseCatalog(
  value: unknown,
  allowed: (row: RegistryEntry) => boolean
): RegistryEntry[] {
  if (!Array.isArray(value)) throw Error('Invalid catalog');
  const ids = new Set<string>();
  return value.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Invalid entry');
    const { publisher, url, sha256, ...manifest } = row;
    validate(manifest as TextManifest);
    if (
      ids.has(row.id) ||
      typeof publisher !== 'string' ||
      publisher !== row.id.split('.')[0] ||
      typeof url !== 'string' ||
      typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      !allowed(row)
    )
      throw Error('Invalid catalog entry');
    ids.add(row.id);
    return row;
  });
}

export function packageName(name: string) {
  return name.length <= 160 && /^[a-z][a-z0-9.-]*\.js$/.test(name);
}

export function registry(value: unknown, previous: readonly RegistryEntry[] = []) {
  const files = new Set<string>();
  const known = new Map(previous.map((row) => [row.id, row]));
  return parseCatalog(value, (row) => {
    if (!packageName(row.url) || files.has(row.url)) return false;
    files.add(row.url);
    const old = known.get(row.id);
    if (!old) return true;
    const delta = compareVersions(row.version, old.version);
    return (
      delta > 0 ||
      (delta === 0 && old.sha256 === row.sha256 && old.name === row.name && old.url === row.url)
    );
  });
}

export function decodeIndex(text: string, previous: readonly RegistryEntry[] = []) {
  if (new TextEncoder().encode(text).length > 262144) throw Error('size');
  const rows = registry(JSON.parse(text), previous);
  // Require the generator's exact JSON encoding, including unique keys.
  if (JSON.stringify(rows, null, 2) + '\n' !== text) throw Error('integrity');
  return rows;
}

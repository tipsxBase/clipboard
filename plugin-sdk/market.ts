import {
  signedIndex,
  signedBase,
  verifyIndex,
  verifyArchive,
  type PackageEntry,
  type SignedIndex,
} from './signed';
import { decodeIndex, packageName, registry, type RegistryEntry } from './catalog';
import { decodeViews, officialViews, viewDistribution, viewSize, type ViewEntry } from './views';
import { validate } from './text';

export const distribution =
  'https://raw.githubusercontent.com/tipsxBase/clipo-plugins/main/registry/';
export const submission = 'https://github.com/tipsxBase/clipo-plugins/blob/main/CONTRIBUTING.md';

export function offline(value: unknown) {
  const rows = registry(value);
  return { rows, online: false, known: rows, views: [] as ViewEntry[], viewsOnline: false };
}

// Keep the highest observed version even when an entry is temporarily withdrawn.
export function refreshed(current: ReturnType<typeof offline>, text: string) {
  const rows = decodeIndex(text, current.known);
  const known = new Map(current.known.map((row) => [row.id, row]));
  for (const row of rows) known.set(row.id, row);
  return { ...current, rows, online: true, known: [...known.values()] };
}

export async function refreshCatalog(
  current: ReturnType<typeof offline>,
  read: (file: 'views.json' | null) => Promise<string>
) {
  const [text, views] = await Promise.allSettled([
    read(null).then((source) => refreshed(current, source)),
    read('views.json').then(decodeViews),
  ]);
  const next = text.status === 'fulfilled' ? text.value : current;
  return {
    market:
      views.status === 'fulfilled' ? { ...next, views: views.value, viewsOnline: true } : next,
    refreshFailed: text.status === 'rejected',
    viewsFailed: views.status === 'rejected',
  };
}

export async function verifySource(row: RegistryEntry, source: string) {
  const bytes = new TextEncoder().encode(source);
  if (bytes.length > 262144) throw Error('size');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hash = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  const split = source.indexOf('\n');
  if (
    hash !== row.sha256 ||
    !source.startsWith('// ') ||
    split < 0 ||
    !source.slice(split + 1).trim()
  )
    throw Error('integrity');
  try {
    registry([row]);
    const header = source.slice(3, split);
    const manifest = JSON.parse(header);
    validate(manifest);
    if (
      header !== JSON.stringify(manifest) ||
      manifest.id !== row.id ||
      manifest.version !== row.version ||
      manifest.name !== row.name
    )
      throw Error('mismatch');
  } catch {
    throw Error('integrity');
  }
  return source;
}

// Website verifies the envelope in Web Crypto. Native downloads use the Rust verifier.
export async function fetchSignedCatalog(previous?: SignedIndex) {
  return verifyIndex(await readUtf8(signedIndex), previous);
}
export async function fetchPackage(
  index: SignedIndex,
  row: PackageEntry,
  progress: (percent: number) => void
) {
  if (!index.entries.includes(row)) throw Error('integrity');
  const bytes = await receive(signedBase + row.url, row.size, 240000, progress);
  return verifyArchive(index, row, bytes);
}

// Compatibility helpers for the built-in text example and legacy release tests.
export async function fetchText(file?: string, localBase?: string) {
  if (file !== undefined && !packageName(file)) throw Error('integrity');
  return readUtf8((localBase ?? distribution) + (file ?? 'index.json'));
}

export function fetchCatalog(file: 'views.json' | null) {
  return file === 'views.json' ? readUtf8(distribution + 'views.json') : fetchText();
}

async function readUtf8(url: string) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await receive(url, 262144, 15000)
  );
}

export async function fetchView(row: ViewEntry, progress: (percent: number) => void) {
  if (!officialViews.includes(row)) throw Error('integrity');
  const size = viewSize[row.id];
  const bytes = await receive(viewDistribution + row.url, size, 240000, progress);
  if (bytes.length !== size) throw Error('integrity');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') !== row.sha256)
    throw Error('integrity');
  return bytes;
}

async function receive(
  url: string,
  limit: number,
  timeout: number,
  progress?: (percent: number) => void
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (response.status !== 200 || !response.body) throw Error('network');
    if (Number(response.headers.get('Content-Length')) > limit) throw Error('size');
    const reader = response.body.getReader();
    const bytes = new Uint8Array(limit);
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > bytes.length - total) throw Error('size');
      bytes.set(value, total);
      total += value.length;
      progress?.(Math.floor((total * 100) / limit));
    }
    return bytes.subarray(0, total);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

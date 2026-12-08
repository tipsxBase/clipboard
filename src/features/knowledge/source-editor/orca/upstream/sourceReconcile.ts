// Adapted from Orca, MIT, Copyright (c) 2026 Lovecast Inc. See LICENSE.
import {
  applyPatches,
  cleanupEfficiency,
  cleanupSemantic,
  makeDiff,
  makePatches,
} from '@sanity/diff-match-patch';

const MAX_CODE_UNITS = 50_000;
const DIFF_TIMEOUT_SECONDS = 0.01;

export function toLf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

export function restoreSourceEol(text: string, original: string): string {
  return original.includes('\r\n') ? toLf(text).replace(/\n/g, '\r\n') : toLf(text);
}

/** Orca's bounded canonical-delta patch; Clipo never treats its result as a proof. */
export function reconcileSourcePatch(
  original: string,
  baseCanonical: string,
  editedCanonical: string
): string | null {
  const source = toLf(original);
  const base = toLf(baseCanonical);
  const edited = toLf(editedCanonical);
  if (base === edited) return original;
  if (source === base) return restoreSourceEol(edited, original);
  if (source === base + '\n' && !edited.endsWith('\n')) {
    return restoreSourceEol(edited + '\n', original);
  }
  if (Math.max(source.length, base.length, edited.length) > MAX_CODE_UNITS) return null;
  if (hasRepeatedHalfMatchSeed(base, edited)) return null;

  let diffs = makeDiff(base, edited, { checkLines: true, timeout: DIFF_TIMEOUT_SECONDS });
  if (diffs.length > 2) diffs = cleanupEfficiency(cleanupSemantic(diffs));
  const patches = makePatches(base, diffs);
  // This package emits UTF-16 positions but applies patches using UTF-8 offsets.
  const positions = [...new Set(patches.flatMap(({ start1, start2 }) => [start1, start2]))].sort(
    (a, b) => a - b
  );
  const offsets = new Map<number, number>();
  let position = 0;
  let byteOffset = 0;
  for (const target of positions) {
    while (position < Math.min(target, source.length)) {
      const point = source.codePointAt(position)!;
      byteOffset += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
      position += point > 0xffff ? 2 : 1;
    }
    offsets.set(target, byteOffset);
  }
  for (const patch of patches) {
    patch.start1 = offsets.get(patch.start1)!;
    patch.start2 = offsets.get(patch.start2)!;
  }
  const [patched, results] = applyPatches(patches, source);
  if (!results.every(Boolean)) return null;
  // Fuzzy replacement at EOF may consume the original final newline even
  // though the canonical transaction never edited it.
  const suffix = (text: string) => text.match(/\n+$/)?.[0] ?? '';
  const withSuffix =
    suffix(base) === suffix(edited) ? patched.replace(/\n*$/, suffix(source)) : patched;
  return restoreSourceEol(withSuffix, original);
}

function hasRepeatedHalfMatchSeed(a: string, b: string): boolean {
  const min = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < min && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < min - prefix && a[a.length - suffix - 1] === b[b.length - suffix - 1]) {
    suffix += 1;
  }
  const x = a.slice(prefix, a.length - suffix);
  const y = b.slice(prefix, b.length - suffix);
  const [long, short] = x.length > y.length ? [x, y] : [y, x];
  if (long.length < 4 || short.length * 2 < long.length) return false;
  for (const start of [Math.ceil(long.length / 4), Math.ceil(long.length / 2)]) {
    const seed = long.slice(start, start + Math.floor(long.length / 4));
    const first = short.indexOf(seed);
    if (first !== -1 && short.includes(seed, first + 1)) return true;
  }
  return false;
}

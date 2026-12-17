import signedFixture from '../../../plugin-sdk/packages.fixture.json';
import { signedIndex, verifyIndex, verifyArchive } from '../../../plugin-sdk/signed';
import {
  fetchSignedCatalog,
  distribution,
  refreshCatalog,
  fetchView,
  fetchText,
  offline,
  refreshed,
  verifySource,
} from '../../../plugin-sdk/market';
import { officialViews, decodeViews } from '../../../plugin-sdk/views';
import { expect, it, vi } from 'vitest';
import { compareVersions, parseCatalog, decodeIndex } from '../../../plugin-sdk/catalog';
import bundled from '../../../website/static/plugins/index.json';

it('accepts the fallback and compares numeric versions', () => {
  expect(parseCatalog(bundled, () => true)).toEqual(bundled);
  expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
});
it('rejects a malformed catalog as a unit', () => {
  const row = bundled[0];
  for (const bad of [
    { id: 'clipo.private' },
    { sha256: '123' },
    { version: '2.01.0' },
    { permissions: ['workspace.view'] },
    { publisher: 'other' },
    { extra: 1 },
  ]) {
    expect(() => parseCatalog([{ ...row, ...bad }], () => true)).toThrow();
  }
  expect(() => parseCatalog([row, row], () => true)).toThrow();
  expect(() => parseCatalog([row], () => false)).toThrow();
});

const encode = (rows: unknown[]) => JSON.stringify(rows, null, 2) + '\n';
it('accepts withdrawals but remembers the highest version in the session', () => {
  const v2 = { ...bundled[0], version: '2.0.0', url: 'line-2.js' };
  const live = refreshed(offline(bundled), encode([v2]));
  expect(live.online).toBe(true);
  const withdrawn = refreshed(live, encode([]));
  expect(withdrawn.rows).toEqual([]);
  expect(() => refreshed(withdrawn, encode(bundled))).toThrow();
  expect(() => refreshed(live, encode([{ ...v2, sha256: 'f'.repeat(64) }]))).toThrow();
});
it('rejects path escapes, ambiguous indexes and conflicting file names', () => {
  const row = bundled[0];
  for (const url of [
    '../f.js',
    'a/b.js',
    'https://example.org/file.js',
    'a%2fb.js',
    'a#b.js',
    'a?b.js',
    'a.js\n',
  ]) {
    expect(() => decodeIndex(encode([{ ...row, url }]))).toThrow();
  }
  expect(() => decodeIndex(encode([row, { ...row, id: 'example.other' }]))).toThrow();
  expect(() => decodeIndex(encode([row]).replace('"id":', '"id":"other", "id":'))).toThrow();
  expect(() => decodeIndex(' '.repeat(262145))).toThrow('size');
});
it('requires matching metadata even when package bytes match their digest', async () => {
  const source = (await import('../../../website/static/plugins/line-count.js?raw')).default;
  await expect(
    verifySource({ ...offline(bundled).rows[0], name: 'Changed' }, source)
  ).rejects.toThrow('integrity');
});
it('only fetches a bounded anonymous response on request', async () => {
  const get = vi
    .fn()
    .mockResolvedValueOnce(new Response(encode(bundled)))
    .mockResolvedValueOnce(new Response(new Uint8Array(262145)))
    .mockResolvedValueOnce(new Response(new Uint8Array([255])))
    .mockResolvedValueOnce(new Response(null, { status: 302 }));
  vi.stubGlobal('fetch', get);
  try {
    await expect(fetchText('../x.js')).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
    expect(await fetchText()).toEqual(encode(bundled));
    expect(get).toHaveBeenCalledWith(
      distribution + 'index.json',
      expect.objectContaining({
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      })
    );
    await expect(fetchText('a.js')).rejects.toThrow('size');
    await expect(fetchText()).rejects.toThrow();
    await expect(fetchText()).rejects.toThrow('network');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps the two catalogs independent and accepts explicit withdrawal', async () => {
  const initial = offline(bundled);
  const result = await refreshCatalog(initial, async (file) =>
    file ? encode([...officialViews]) : 'bad'
  );
  expect(result.refreshFailed).toBe(true);
  expect(result.market.rows).toEqual(bundled);
  expect(result.market.views).toEqual(officialViews);
  const other = await refreshCatalog(result.market, async (file) => (file ? 'bad' : encode([])));
  expect(other.viewsFailed).toBe(true);
  expect(other.market.rows).toEqual([]);
  expect(other.market.views).toEqual(officialViews);
  const empty = await refreshCatalog(other.market, async () => encode([]));
  expect(empty.market.views).toEqual([]);
});
it('rejects untrusted editor metadata before fetching and rejects truncated responses', async () => {
  const [row] = officialViews;
  for (const patch of [
    { url: '../x.clipoview' },
    { sha256: '0'.repeat(64) },
    { permissions: ['selectedText'] },
    { publisher: 'other' },
    { version: '1.4.2' },
  ])
    expect(() => decodeViews(encode([{ ...row, ...patch }]))).toThrow();
  expect(() => decodeViews(encode([row, row]))).toThrow();
  const request = vi.fn().mockResolvedValueOnce(new Response('bad'));
  vi.stubGlobal('fetch', request);
  try {
    await expect(fetchView({ ...row }, vi.fn())).rejects.toThrow('integrity');
    expect(request).not.toHaveBeenCalled();
    await expect(fetchView(row, vi.fn())).rejects.toThrow('integrity');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('binds package bytes, sequence and version history to the reviewed public catalog', async () => {
  const raw = JSON.stringify(signedFixture);
  const verified = await verifyIndex(raw);
  expect(verified.entries).toHaveLength(3);
  const row = verified.entries[0];
  await expect(verifyIndex(raw.replace('Excalidraw', 'Fake'))).rejects.toThrow('signature');
  await expect(verifyIndex(raw, { ...verified, sequence: 2 })).rejects.toThrow('rollback');
  await expect(
    verifyIndex(raw, {
      ...verified,
      known: new Map([[row.id, { ...row, sha256: 'f'.repeat(64) }]]),
    })
  ).rejects.toThrow('conflict');
  await expect(verifyArchive(verified, row, new Uint8Array(row.size))).rejects.toThrow('integrity');
});

it('never requests unsigned indexes if the official signature is invalid', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ ...signedFixture, sequence: 2 })));
  vi.stubGlobal('fetch', fetch);
  try {
    await expect(fetchSignedCatalog()).rejects.toThrow('signature');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(signedIndex);
  } finally {
    vi.unstubAllGlobals();
  }
});

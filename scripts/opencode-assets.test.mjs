import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  downloadAndStage,
  opencodeAsset,
  stageOpencodeArchive,
  verifyArchiveChecksum,
} from './opencode-assets.mjs';

test('selects the pinned upstream archive for each Clipo release target', () => {
  const builds = [
    ['aarch64-apple-darwin', 'opencode-darwin-arm64.zip', ''],
    ['x86_64-apple-darwin', 'opencode-darwin-x64-baseline.zip', ''],
    ['x86_64-pc-windows-msvc', 'opencode-windows-x64-baseline.zip', '.exe'],
    ['x86_64-unknown-linux-gnu', 'opencode-linux-x64-baseline.tar.gz', ''],
  ];
  for (const [target, filename, extension] of builds) {
    const asset = opencodeAsset(target);
    assert.equal(
      asset.url,
      `https://github.com/anomalyco/opencode/releases/download/v2.4.4/${filename}`
    );
    assert.match(asset.sha256, /^[a-f0-9]{64}$/);
    assert.equal(asset.sidecarFilename, `opencode-${target}${extension}`);
  }
});

test('does not substitute an asset for an unsupported target', () => {
  assert.throws(() => opencodeAsset('x86_64-unknown-linux-musl'), /Unsupported OpenCode target/);
  assert.throws(() => opencodeAsset('constructor'), /Unsupported OpenCode target/);
});

test('rejects corrupted bytes before extraction', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'clipo-opencode-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const archive = join(dir, 'asset.zip');
  const bytes = 'archive content';
  const expected = createHash('sha256').update(bytes).digest('hex');
  await writeFile(archive, bytes);
  await verifyArchiveChecksum(archive, expected);
  await writeFile(archive, 'corrupted archive content');
  await assert.rejects(verifyArchiveChecksum(archive, expected), /SHA-256 mismatch/);
});

test('stages only the verified CLI under its Tauri target name', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'clipo-opencode-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const archive = join(dir, 'asset.tar.gz');
  const executable = 'fixture executable';
  await writeFile(join(dir, 'opencode'), executable);
  await writeFile(join(dir, 'unexpected'), 'not a sidecar');
  execFileSync('tar', ['-czf', archive, '-C', dir, 'opencode', 'unexpected']);
  const sha256 = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex');
  const asset = { sha256, sidecarFilename: 'opencode-x86_64-unknown-linux-gnu' };
  const destination = join(dir, 'bundle');
  const staged = await stageOpencodeArchive(archive, asset, destination);
  assert.equal(staged, join(destination, asset.sidecarFilename));
  assert.equal(await readFile(staged, 'utf8'), executable);
  await assert.rejects(readFile(join(destination, 'unexpected')), { code: 'ENOENT' });
  await assert.rejects(
    stageOpencodeArchive(archive, { ...asset, sha256: '0'.repeat(64) }, destination),
    /SHA-256 mismatch/
  );
  assert.equal(await readFile(staged, 'utf8'), executable);
});

test('downloads to temporary storage and stages only bytes matching the pinned digest', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'clipo-opencode-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const archive = join(dir, 'asset.tar.gz');
  await writeFile(join(dir, 'opencode'), 'sample sidecar');
  execFileSync('tar', ['-czf', archive, '-C', dir, 'opencode']);
  const bytes = await readFile(archive);
  const asset = {
    url: 'https://example.invalid/opencode.tar.gz',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sidecarFilename: 'opencode-x86_64-unknown-linux-gnu',
  };
  const destination = join(dir, 'bundle');
  const result = await downloadAndStage(asset, destination, async (url) => {
    assert.equal(url, asset.url);
    return new globalThis.Response(bytes);
  });
  assert.equal(await readFile(result, 'utf8'), 'sample sidecar');
  await assert.rejects(
    downloadAndStage(asset, destination, async () => new globalThis.Response('unverified')),
    /SHA-256 mismatch/
  );
  assert.equal(await readFile(result, 'utf8'), 'sample sidecar');
});

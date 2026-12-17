import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

// From anomalyco/opencode's v2.4.4 release assets. Pin the version and archive
// digests together; never fetch a mutable "latest" URL for an installer.
const version = 'v2.4.4';
const releases = new Map([
  [
    'aarch64-apple-darwin',
    [
      'opencode-darwin-arm64.zip',
      'c625fe4af6a9351b80f11eecb3932a58484bd3c83dd71dfe4428fbe327317b7b',
    ],
  ],
  [
    'x86_64-apple-darwin',
    [
      'opencode-darwin-x64-baseline.zip',
      'b1e114feb0a9cac3b5e575d71f3cf5ed0cc2ac20afba56009fa63c8bfa336918',
    ],
  ],
  [
    'x86_64-pc-windows-msvc',
    [
      'opencode-windows-x64-baseline.zip',
      'd4bfb040fc558f7fa7ebd77319e2aa2fdea9f847cce765a77b852b25d70b12ae',
    ],
  ],
  [
    'x86_64-unknown-linux-gnu',
    [
      'opencode-linux-x64-baseline.tar.gz',
      'c70a43cb2fbbf9724aaba2c7fa47124f5af434f382083fab01508e08ed51c93c',
    ],
  ],
]);

export function opencodeAsset(target) {
  const artifact = releases.get(target);
  if (!artifact) {
    throw new Error(`Unsupported OpenCode target: ${target}`);
  }
  const [archive, sha256] = artifact;
  const extension = target === 'x86_64-pc-windows-msvc' ? '.exe' : '';
  return {
    url: `https://github.com/anomalyco/opencode/releases/download/${version}/${archive}`,
    sha256,
    sidecarFilename: `opencode-${target}${extension}`,
  };
}

export async function verifyArchiveChecksum(path, expected) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  if (hash.digest('hex') !== expected) {
    throw new Error('OpenCode archive SHA-256 mismatch');
  }
}

export async function stageOpencodeArchive(archive, asset, destination) {
  await verifyArchiveChecksum(archive, asset.sha256);

  const executable = asset.sidecarFilename.endsWith('.exe') ? 'opencode.exe' : 'opencode';
  const entries = execFileSync('tar', ['-tf', archive], { encoding: 'utf8' })
    .split(/\r?\n/u)
    .filter((entry) => basename(entry) === executable);
  if (entries.length !== 1) {
    throw new Error(`Expected exactly one ${executable} in the OpenCode archive`);
  }

  // Stream only the selected member into a path owned by Clipo. No paths from
  // the archive are extracted onto the machine.
  await mkdir(destination, { recursive: true });
  const temp = await mkdtemp(join(destination, '.opencode-'));
  const output = join(temp, executable);
  try {
    const file = await open(output, 'wx');
    try {
      execFileSync('tar', ['-xOf', archive, '--', entries[0]], {
        stdio: ['ignore', file.fd, 'pipe'],
      });
    } finally {
      await file.close();
    }
    if ((await stat(output)).size === 0) {
      throw new Error('OpenCode archive produced an empty executable');
    }
    await chmod(output, 0o755);
    const staged = join(destination, asset.sidecarFilename);
    await rename(output, staged);
    return staged;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function downloadAndStage(asset, destination, download = fetch) {
  const MAX_ARCHIVE_BYTES = 192 * 1024 * 1024;
  await mkdir(destination, { recursive: true });
  const temp = await mkdtemp(join(destination, '.opencode-download-'));
  const archive = join(temp, 'archive');
  try {
    const response = await download(asset.url, { signal: globalThis.AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) {
      throw new Error(`OpenCode download failed (HTTP ${response.status})`);
    }
    await pipeline(
      response.body,
      async function* (source) {
        let bytesRead = 0;
        for await (const chunk of source) {
          bytesRead += chunk.byteLength;
          if (bytesRead > MAX_ARCHIVE_BYTES) {
            throw new Error('OpenCode archive is larger than the allowed size');
          }
          yield chunk;
        }
      },
      createWriteStream(archive, { flags: 'wx' })
    );
    return await stageOpencodeArchive(archive, asset, destination);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

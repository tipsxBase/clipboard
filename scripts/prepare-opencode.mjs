// Cargo supplies the real target triple, including for cross-compiled macOS bundles.
import { execFileSync } from 'node:child_process';
import { chmod, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { downloadAndStage, opencodeAsset } from './opencode-assets.mjs';

const target =
  process.env.TARGET ??
  execFileSync('rustc', ['--print', 'host-tuple'], { encoding: 'utf8' }).trim();
const asset = opencodeAsset(target);
const directory = fileURLToPath(new URL('../src-tauri/target/opencode-sidecars/', import.meta.url));
const binary = join(directory, asset.sidecarFilename);
const stamp = `${binary}.sha256-verified`;
const verified = await Promise.all([stat(binary), readFile(stamp, 'utf8')])
  .then(([file, digest]) => file.isFile() && file.size > 0 && digest === asset.sha256)
  .catch(() => false);

if (!verified) {
  const versionAndFilename = asset.url.split('/download/')[1];
  try {
    await downloadAndStage(asset, directory);
  } catch (primary) {
    try {
      await downloadAndStage(
        { ...asset, url: `https://opencode.ai/files/bin/${versionAndFilename.replace(/^v/u, '')}` },
        directory
      );
    } catch (secondary) {
      throw new AggregateError([primary, secondary], 'Unable to stage the verified OpenCode CLI', {
        cause: secondary,
      });
    }
  }
  await writeFile(stamp, asset.sha256);
}
await chmod(binary, 0o755);

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  editorRecord,
  readReleases,
  fixtureDirectory,
  verifyHostIndex,
} from '../scripts/official-views.mjs';

const available = editorRecord('board.package') && editorRecord('drawio.package');

test('desktop build and runtime have no embedded drawing page or build-time package staging', () => {
  verifyHostIndex();
  for (const name of [
    'build.rs',
    'src/plugins/ui.rs',
    'src/plugins/package.rs',
    'src/plugins/drawio.rs',
  ]) {
    const source = readFileSync(new URL('../src-tauri/' + name, import.meta.url), 'utf8');
    assert.doesNotMatch(
      source,
      /official-views|prepare-views|plugin-releases|OUT_DIR|include_bytes!.*clipoview/
    );
  }
});

test(
  'original independent releases match the host pins and existing identities',
  { skip: !available },
  () => {
    const files = readReleases(fixtureDirectory);
    assert.equal(files.size, 9);
    for (const [file, id, version] of [
      ['board.package', 'clipo.canvas', '1.4.0'],
      ['drawio.package', 'clipo.drawio', '1.1.0'],
    ]) {
      const manifest = JSON.parse(editorRecord(file).split('\n')[0].slice(5, -4));
      assert.equal(manifest.id, id);
      assert.equal(manifest.version, version);
      assert.deepEqual(manifest.permissions, [
        'workspace.view',
        'storage.private',
        'editor.drawing',
      ]);
    }
  }
);

test('reject missing inputs and changed test fixtures', (t) => {
  const bad = mkdtempDisposableSync(join(tmpdir(), 'clipo-host-pin-'));
  t.after(() => bad.remove());
  assert.throws(() => readReleases(() => bad.path), /Missing editor release/);
  assert.throws(() => editorRecord('../other'), /Unknown editor file/);
  if (!available) return;
  for (const file of [
    'board.hash',
    'board.package',
    'clipo.canvas.clipoview',
    'drawio_index.rs',
    'clipo.drawio.sha256',
  ]) {
    writeFileSync(join(bad.path, file), 'changed');
    assert.throws(
      () => readReleases((key) => (key === file ? bad.path : fixtureDirectory(key))),
      /Editor release mismatch/
    );
  }
});

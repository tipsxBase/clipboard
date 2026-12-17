import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalog, entry } from './registry.mjs';
import { manifest, transform } from './example.ts';
import { pack } from './text.ts';
test('catalog matches the reviewed packages, including the example', () => {
  const index = JSON.parse(
    readFileSync(new URL('../website/static/plugins/index.json', import.meta.url), 'utf8')
  );
  assert.deepEqual(index, catalog());
  assert.deepEqual(
    index.find((row) => row.id === manifest.id),
    entry('line-count.js', Buffer.from(pack(manifest, '(' + transform.toString() + ')')))
  );
});
test('untrusted metadata cannot add a remote URL, path or repeated keys', () => {
  for (const file of ['../other.js', 'https://example.com/test.js'])
    assert.throws(() => entry(file, Buffer.from(pack(manifest, 's=>s'))));
  assert.throws(() =>
    entry(
      'test.js',
      Buffer.from(pack(manifest, 's=>s').replace('{"id"', '{"id":"test.other","id"'))
    )
  );
});

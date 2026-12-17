import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { packText, packPage } from './archive.mjs';
import { pack } from './text.ts';
import { manifest, transform } from './example.ts';

function read(bytes) {
  const entries = new Map();
  let at = 0;
  while (bytes.readUInt32LE(at) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(at + 8), 8);
    const name = at + 30,
      start = name + bytes.readUInt16LE(at + 26);
    const end = start + bytes.readUInt32LE(at + 18);
    entries.set(
      bytes.toString('utf8', name, start),
      inflateRawSync(bytes.subarray(start, end)).toString()
    );
    at = end;
  }
  assert.equal(bytes.readUInt32LE(at), 0x02014b50);
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 12), entries.size);
  return entries;
}

test('text ZIP preserves the reviewed source and is reproducible', () => {
  const source = pack(manifest, '(' + transform.toString() + ')');
  const bytes = packText(source);
  assert.deepEqual(packText(source), bytes);
  const entries = read(bytes);
  assert.equal(entries.size, 2);
  assert.equal('// ' + entries.get('manifest.json') + '\n' + entries.get('main.js'), source);
  assert.throws(() => packText(source.replace('example.', 'clipo.')));
});

test('pages share the same ZIP layout and reject ambiguous asset names', () => {
  const view = { ...manifest, permissions: ['workspace.view'] };
  const assets = new Map([
    ['styles/main.css', 'body{}'],
    ['index.html', 'frame'],
  ]);
  const bytes = packPage(view, '<html></html>', assets);
  assert.deepEqual(bytes, packPage(view, '<html></html>', new Map([...assets].reverse())));
  assert.deepEqual(
    [...read(bytes).keys()],
    ['manifest.json', 'index.html', 'assets/index.html', 'assets/styles/main.css']
  );
  for (const name of ['../x', 'a//b', '/x', 'a\\b', 'a:foo', 'INDEX.html']) {
    assert.throws(() => packPage(view, 'html', new Map([...assets, [name, 'extra']])));
  }
});

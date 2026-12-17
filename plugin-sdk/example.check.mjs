import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifest, transform } from './example.ts';
import { pack } from './text.ts';
test('line boundaries', () => {
  assert.equal(transform(''), '0');
  assert.equal(transform('甲\r\n乙\n丙'), '3');
  assert.equal(transform('a\n'), '2');
});
test('reject reserved identifiers, incompatible grants and invalid versions', () => {
  for (const change of [
    { id: 'clipo.canvas' },
    { id: '../private' },
    { permissions: ['workspace.view'] },
    { version: '01.0.0' },
    { apiVersion: 2 },
  ])
    assert.throws(() => pack({ ...manifest, ...change }, 's=>s'));
  assert.throws(() => pack(manifest, 'x'.repeat(262144)));
});

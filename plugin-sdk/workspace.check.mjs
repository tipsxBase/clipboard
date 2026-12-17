import { test } from 'node:test';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { manifest, render } from './checklist.ts';
import { packWorkspace } from './workspace.mjs';
import { workspaceSource } from './workspace.ts';

test('workspace packages are deterministic and independent of text transforms', () => {
  const bytes = packWorkspace(manifest, render);
  assert.deepEqual(bytes, packWorkspace(manifest, render));
  assert.equal(bytes.readUInt16LE(bytes.length - 12), 2);
  assert.ok(bytes.includes(Buffer.from('main.js')));
  assert.doesNotThrow(() =>
    packWorkspace(
      {
        ...manifest,
        permissions: ['workspace.view'],
        contributes: { view: { type: 'standalone' } },
      },
      render
    )
  );
  for (const override of [
    { id: 'clipo.private' },
    { apiVersion: 2 },
    { permissions: ['selectedText'] },
    { permissions: ['workspace.view'] },
    { permissions: ['workspace.view', 'storage.private', 'selectedText'] },
    { extra: true },
    { contributes: { view: { type: 'standalone' } } },
    { contributes: { view: { type: 'unknown' } } },
    { contributes: { ...manifest.contributes, activity: { title: 'Hi', icon: 'other' } } },
  ])
    assert.throws(() => packWorkspace({ ...manifest, ...override }, render));
});

test('checklist dispatches actions using only the preceding response and field values', () => {
  const { body } = workspaceSource(manifest, render);
  assert.ok(!body.includes('as const'));
  let state = null;
  const send = (action, title = '') => {
    const result = render({ state, action, values: { title } });
    state = result.state;
    return result.blocks;
  };
  send(null);
  send('add', '  review  ');
  assert.deepEqual(state, [{ title: 'review', done: false }]);
  assert.equal(send('toggle-0', 'next').find((b) => b.type === 'field').value, 'next');
  assert.equal(state[0].done, true);
  send('clear');
  assert.deepEqual(state, []);
});

test('1.1.0 restores only committed tasks, never unsent form values', () => {
  assert.equal(manifest.version, '1.1.0');
  assert.equal(manifest.contributes.view.type, 'collection');
  const added = render({ state: null, action: 'add', values: { title: 'persist me' } });
  const checked = render({ state: added.state, action: 'toggle-0', values: { title: 'draft' } });
  const json = JSON.stringify(checked.state);
  assert.ok(!json.includes('draft'));
  const reopened = render({ state: JSON.parse(json), action: null, values: {} });
  assert.deepEqual(reopened.state, [{ title: 'persist me', done: true }]);
  assert.equal(reopened.blocks.find((b) => b.type === 'field').value, '');
  assert.throws(() => render({ state: {}, action: null, values: {} }));
});

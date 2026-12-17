// Index only reviewed artifacts checked into the distribution directory.
// Read static headers and bytes. Never import or evaluate submissions here.
import { TextDecoder } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, lstatSync } from 'node:fs';
import { validate } from './text.ts';

export function entry(url, bytes) {
  if (!/^[a-z][a-z0-9.-]*\.js$/.test(url) || bytes.length > 262144) throw Error('Invalid artifact');
  const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const split = source.indexOf('\n');
  if (!source.startsWith('// ') || split < 0 || !source.slice(split + 1).trim())
    throw Error('Missing header or body');
  const m = JSON.parse(source.slice(3, split));
  validate(m);
  if (source.slice(3, split) !== JSON.stringify(m)) throw Error('Non-canonical manifest');
  return {
    ...m,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    url,
    publisher: m.id.split('.')[0],
  };
}
export function catalog() {
  const root = new URL('../website/static/plugins/', import.meta.url);
  const rows = readdirSync(root)
    .filter((file) => file.endsWith('.js'))
    .sort()
    .map((file) => {
      if (!/^[a-z][a-z0-9.-]*\.js$/.test(file)) throw Error('Invalid filename');
      const path = new URL(file, root);
      const info = lstatSync(path);
      if (!info.isFile() || info.size > 262144) throw Error('Invalid artifact');
      return entry(file, readFileSync(path));
    });
  if (new Set(rows.map((r) => r.id)).size !== rows.length) throw Error('Duplicate plugin ID');
  return rows;
}
if (import.meta.main)
  writeFileSync(
    new URL('../website/static/plugins/index.json', import.meta.url),
    JSON.stringify(catalog(), null, 2) + '\n'
  );

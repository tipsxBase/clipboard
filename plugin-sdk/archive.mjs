// ZIP32 writer for the Clipo interchange format. The host validates all inputs again.
import { Buffer } from 'node:buffer';
import { crc32, deflateRawSync } from 'node:zlib';
import { validate } from './text.ts';

const maxBytes = 128 * 1024 * 1024;
const order = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

function zip(entries) {
  if (entries.length > 4096) throw Error('Too many files');
  let offset = 0,
    total = 0;
  const bodies = [],
    directory = [],
    seen = new Set();
  for (const [path, data] of entries) {
    const name = Buffer.from(path);
    if (
      name.length > 512 ||
      !/^[a-zA-Z0-9_., ()/-]+$/.test(path) ||
      path.split('/').some((p) => !p || p === '.' || p === '..' || /[. ]$/.test(p)) ||
      seen.has(path.toLowerCase())
    )
      throw Error('Invalid or duplicate path');
    seen.add(path.toLowerCase());
    const bytes = Buffer.from(data);
    total += bytes.length;
    if (!bytes.length || total > maxBytes) throw Error('Invalid unpacked size');
    const compressed = deflateRawSync(bytes, { level: 6 });
    // Fixed DOS timestamp 1980-01-01, no descriptors, extras or comments.
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    bodies.push(local, name, compressed);
    offset += local.length + name.length + compressed.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  if (offset + index.length + end.length > maxBytes) throw Error('Archive too large');
  return Buffer.concat([...bodies, index, end]);
}

export function packText(source) {
  const split = source.indexOf('\n');
  if (
    !source.startsWith('// ') ||
    split < 4 ||
    !source.slice(split + 1).trim() ||
    Buffer.byteLength(source) > 256 * 1024
  )
    throw Error('Invalid text entry');
  const header = source.slice(3, split);
  validate(JSON.parse(header));
  return packMain(header, source.slice(split + 1));
}

export function packMain(header, body) {
  return zip([
    ['manifest.json', header],
    ['main.js', body],
  ]);
}

// assets maps individual relative paths to bytes. No Rust index is shipped in the ZIP.
export function packPage(manifest, html, assets = new Map()) {
  const header = JSON.stringify(manifest);
  if (
    Buffer.byteLength(header) > 16384 ||
    !manifest.permissions?.includes('workspace.view') ||
    !html.length
  )
    throw Error('Invalid page');
  return zip([
    ['manifest.json', header],
    ['index.html', html],
    ...[...assets.keys()].sort(order).map((name) => ['assets/' + name, assets.get(name)]),
  ]);
}

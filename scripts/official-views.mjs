import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Reviewed host pins. Never update these automatically from a candidate release.
// Optional fixture checks only. Neither Cargo nor the installed application reads these directories.
const pins = {
  'board.hash': 'c637f718ae3618fce215ac353753b94ea3bb86ee12c5a159a5052fbb50ea65b3',
  'board.package': '708d5ba367937b37ee68835a393e421120e16192901127abdc10933dfff4494c',
  'clipo.canvas.clipoview': '2f865258b517ab243d404e44ba8d5d79e2ebc2bc1708bc22b10f3e73fc68b975',
  'clipo.drawio.clipoview': '3436164ff1ab34b98a5775c94fc6a5d2231a0ba97f87a0e9bbc22212d627bba8',
  'drawio.hash': '0b95a74b88dbe1d4b1c493ab1fbc04217a778001e0c07de6760a01ab2575521b',
  'drawio.package': '4a0a4c21f3474a2ba4efeffa8a4bbb1bf1b0ac588a2a5defd965497e220b412e',
  'drawio_index.rs': '99571c3fc886702995ad46c096f893a67c46f35cf7379267b0007243690610d4',
};
export function fixtureDirectory(file) {
  const name = file.includes('drawio') ? 'drawio' : 'excalidraw';
  return join(import.meta.dirname, '../../clipo-plugin-' + name + '/dist/bundled');
}
const filenames = [...Object.keys(pins), 'clipo.canvas.sha256', 'clipo.drawio.sha256'];

function checked(directory, file) {
  if (!filenames.includes(file)) throw Error('Unknown editor file');
  const path = join(directory, file);
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (cause) {
    throw Error('Missing editor release ' + path + '. See src-tauri/plugin-releases/README.md', {
      cause,
    });
  }
  const matches = file.endsWith('.sha256')
    ? bytes.toString() === pins[file.replace('.sha256', '.clipoview')]
    : createHash('sha256').update(bytes).digest('hex') === pins[file];
  if (!matches) throw Error('Editor release mismatch: ' + path);
  return bytes;
}

export function editorRecord(file) {
  if (!['board.package', 'drawio.package'].includes(file)) throw Error('Unknown editor file');
  const dir = fixtureDirectory(file);
  if (!existsSync(join(dir, file))) return null;
  return checked(dir, file).toString('utf8');
}

export function readReleases(directoryFor) {
  const files = new Map(filenames.map((file) => [file, checked(directoryFor(file), file)]));
  const page = files.get('drawio.package');
  if (!files.get('clipo.drawio.clipoview').subarray(0, page.length).equals(page)) {
    throw Error('Draw.io page does not match its package');
  }
  return files;
}

export function verifyHostIndex() {
  checked(join(import.meta.dirname, '../src-tauri/src/plugins'), 'drawio_index.rs');
}

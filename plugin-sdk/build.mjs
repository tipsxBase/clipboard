// Run only with your own development sources. Never import a submitted package.
import { writeFileSync } from 'node:fs';
import { manifest, transform } from './example.ts';
import { packText } from './archive.mjs';
import { pack } from './text.ts';
const source = pack(manifest, '(' + transform.toString() + ')');
writeFileSync(new URL('./' + manifest.id + '.js', import.meta.url), source);
writeFileSync(new URL('./' + manifest.id + '.clpx', import.meta.url), packText(source));

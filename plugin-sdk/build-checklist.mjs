// Only run the build on your own sources.
import { writeFileSync } from 'node:fs';
import { manifest, render } from './checklist.ts';
import { packWorkspace } from './workspace.mjs';

const bytes = packWorkspace(manifest, render);
writeFileSync(new URL('./' + manifest.id + '.clpx', import.meta.url), bytes);

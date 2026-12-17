// Kept for older developer workflows. No editor package is staged in the app.
import { fixtureDirectory, readReleases, verifyHostIndex } from './official-views.mjs';
verifyHostIndex();
readReleases(fixtureDirectory);
console.log('Verified independent editor fixtures. Cargo does not require these files.');

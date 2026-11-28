// Bundles Yjs + y-indexeddb + the deck mapping into public/vendor/yjs/doc.js (one ES module, minified, no CDN).
// Run after changing public/js/doc/* or the yjs / y-indexeddb versions, and commit the output.  npm run build
import { build } from 'esbuild';
import { statSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'public/vendor/yjs/doc.js');
mkdirSync(dirname(out), { recursive: true });
await build({
  entryPoints: [resolve(root, 'public/js/doc/entry.js')], outfile: out, bundle: true, format: 'esm', minify: true, target: 'es2022', platform: 'browser',
  legalComments: 'none', banner: { js: '/* Yjs 13.6.33 + y-indexeddb 9.0.12 + Decks deck mapping. MIT licences: see node_modules/yjs, node_modules/y-indexeddb. Built by scripts/build.mjs. */' },
});
const b = readFileSync(out);
console.log(`public/vendor/yjs/doc.js  ${(b.length / 1024).toFixed(1)} KB, ${(gzipSync(b).length / 1024).toFixed(1)} KB gzipped`);

// Copies the third-party browser code we serve ourselves from node_modules into public/vendor/ (the build has no bundler).
//   npm run vendor        re-run after changing the pinned versions of pdfjs-dist or @brightkumedzro/reveal; commit the result
// pdf.js: module, worker, wasm decoders, cmaps, standard fonts, ICC profiles.  Reveal: only the effect entry modules the
// editor and viewer use (see PACKS in public/js/player/fx.js) plus whatever they import, kept in their original layout.
import { cpSync, mkdirSync, rmSync, readFileSync, existsSync, copyFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKS } from '../public/js/player/fx.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public/vendor');
rmSync(out, { recursive: true, force: true });

/* pdf.js */
const pdf = join(root, 'node_modules/pdfjs-dist'), pdfOut = join(out, 'pdfjs');
mkdirSync(pdfOut, { recursive: true });
for (const f of ['build/pdf.min.mjs', 'build/pdf.worker.min.mjs', 'LICENSE']) copyFileSync(join(pdf, f), join(pdfOut, f.split('/').pop()));
for (const d of ['wasm', 'cmaps', 'standard_fonts', 'iccs']) cpSync(join(pdf, d), join(pdfOut, d), { recursive: true });

/* Reveal: breadth-first over relative imports from each used entry module */
const rv = join(root, 'node_modules/@brightkumedzro/reveal'), seen = new Set();
const queue = Object.entries(PACKS).flatMap(([pack, names]) => names.map((n) => `js/entry/${pack}/${n}.js`));
while (queue.length) {
  const f = queue.shift(); if (seen.has(f)) continue; seen.add(f);
  const src = readFileSync(join(rv, f), 'utf8');
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const next = posix.join(posix.dirname(f), m[1]);
    if (!existsSync(join(rv, next))) throw new Error(`missing ${next} imported by ${f}`);
    queue.push(next);
  }
}
for (const f of seen) { mkdirSync(dirname(join(out, 'reveal', f)), { recursive: true }); copyFileSync(join(rv, f), join(out, 'reveal', f)); }
copyFileSync(join(rv, 'LICENSE'), join(out, 'reveal/LICENSE'));
const v = (p) => JSON.parse(readFileSync(join(root, 'node_modules', p, 'package.json'), 'utf8')).version;
console.log(`vendored pdfjs-dist ${v('pdfjs-dist')} and @brightkumedzro/reveal ${v('@brightkumedzro/reveal')} (${seen.size} reveal modules, ${readdirSync(pdfOut).length} pdfjs entries)`);

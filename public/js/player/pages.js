/* Page-number helpers for PDF import (pure: no DOM, shared by the editor, the deck validators and the server).

   A "page spec" is what a person types in the import dialog: "all", "32-70", "5", "1-5, 9, 12-14" (hyphen, en dash or em dash).
   A "range string" is what the deck stores about an import: the canonical, ascending, non-overlapping form "1-31,40,50-52".
   Both are untrusted input: every parser returns a plain result and never throws. */
export const MAX_PDF_PAGES = 5000;   // what the deck metadata accepts as a PDF's page count (the editor imports at most 80 slides anyway)
const RANGES = /^\d{1,4}(-\d{1,4})?(,\d{1,4}(-\d{1,4})?){0,39}$/;
export const RANGES_MAX = 200;

/* "1-5, 9" -> { ok, pages: [1,2,3,4,5,9] } or { ok: false, error }. total = the PDF's page count. */
export function parsePageSpec(text, total) {
  const s = String(text ?? '').trim().replace(/[–—−]/g, '-').replace(/\s+/g, '');
  if (!s) return { ok: false, error: 'Enter the pages to import, for example 32-70.' };
  if (/^all$/i.test(s)) return { ok: true, pages: Array.from({ length: total }, (_, i) => i + 1) };
  if (s.length > 100 || !/^[\d,-]+$/.test(s)) return { ok: false, error: 'Use numbers, dashes and commas only, for example 32-70 or 1-5, 9.' };
  const set = new Set();
  const parts = s.split(',');
  if (parts.length > 40) return { ok: false, error: 'That is too many ranges. Use at most 40.' };
  for (const part of parts) {
    if (!part) return { ok: false, error: 'There is an extra comma in that list.' };
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);
    if (!m) return { ok: false, error: `"${part.slice(0, 12)}" is not a page or a range like 32-70.` };
    const a = +m[1], b = m[2] === undefined ? a : +m[2];
    if (a < 1 || b < 1) return { ok: false, error: 'Pages start at 1.' };
    if (a > b) return { ok: false, error: `${a}-${b} runs backwards. Write it as ${b}-${a}.` };
    if (a > total || b > total) return { ok: false, error: `This PDF has ${total} page${total === 1 ? '' : 's'}.` };
    for (let p = a; p <= b; p++) set.add(p);
  }
  return { ok: true, pages: [...set].sort((x, y) => x - y) };
}

/* [1,2,3,5] -> "1-3,5" (the canonical stored form) */
export function formatRanges(pages) {
  const a = [...new Set(pages)].filter((n) => Number.isInteger(n) && n >= 1).sort((x, y) => x - y);
  const out = [];
  for (let i = 0; i < a.length;) { let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++; out.push(j > i ? `${a[i]}-${a[j]}` : String(a[i])); i = j + 1; }
  return out.join(',');
}
/* the stored form back to a sorted page list, or null when it is not exactly canonical (ascending, no overlap, no adjacent pieces) */
export function parseRanges(str) {
  if (typeof str !== 'string' || str.length > RANGES_MAX) return null;
  if (str === '') return [];
  if (!RANGES.test(str)) return null;
  const pages = [];
  for (const part of str.split(',')) {
    const [a, b = a] = part.split('-').map(Number);
    if (a < 1 || b < a || b > MAX_PDF_PAGES) return null;
    for (let p = a; p <= b; p++) { if (pages.length && p <= pages.at(-1)) return null; pages.push(p); }
  }
  return formatRanges(pages) === str ? pages : null;
}

/* One import record as the deck stores it: { pages: <count>, done: "<canonical ranges>" }. Returns the clean record or null. */
export function cleanImport(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const pages = r.pages, done = parseRanges(r.done);
  if (!Number.isInteger(pages) || pages < 1 || pages > MAX_PDF_PAGES || !done || done.at(-1) > pages) return null;
  return { pages, done: formatRanges(done) };
}
export const HASH = /^[a-f0-9]{64}$/;
export const MAX_IMPORTS = 8;

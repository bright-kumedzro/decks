/* A deck as a Yjs document: the storage format of Decks accounts, on the server and in the browser (this file is bundled for
   the browser by scripts/build.mjs and imported by the server as-is).

   root Y.Map "deck":
     title: Y.Text   theme: Y.Map{name,bg,ink,accent,font}   og: string   assets: Y.Map<assetId, Y.Map{w,h,type,size}>
     imports: Y.Map<sha256 hex, Y.Map{pages, done: "1-31,40"}>   (which PDFs the slides came from, and which of their pages are in)
     slides: Y.Array<Y.Map{ id, type, asset, align, size, title: Y.Text, notes: Y.Text,
        transition: Y.Map{effect,duration,direction}, theme: Y.Map, lines: Y.Array<Y.Text>,
        hotspots: Y.Array<Y.Map{x,y,w,h,url}>, steps: Y.Array<Y.Map{kind, rect: Y.Map{x,y,w,h}, label: Y.Text, count?: Y.Map{from,to,decimals,prefix,suffix}}> }>

   The editor keeps working on plain deck JSON; applyJson() reconciles that JSON into the document with the smallest change
   (text by prefix/suffix diff, slides by id), and docToJson() reads it back. Phase B (live co-editing) only adds a transport.
   checkShape() is the server's strict structural validation: unknown keys, wrong types and oversized strings are refused. */
import * as Y from 'yjs';
import { ContentType, ContentString, ContentAny } from 'yjs';
import { cleanImport, HASH, MAX_IMPORTS, MAX_PDF_PAGES, parseRanges, RANGES_MAX } from '../player/pages.js';
export { Y };
export const ROOT = 'deck';

const isText = (v) => v instanceof Y.Text, isMap = (v) => v instanceof Y.Map, isArr = (v) => v instanceof Y.Array;
const txt = (v) => (isText(v) ? v.toString() : typeof v === 'string' ? v : undefined);
const scalar = (v) => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : undefined);
const plain = (m, keys) => { if (!isMap(m)) return undefined; const o = {}; for (const k of keys) { const v = scalar(m.get(k)); if (v !== undefined) o[k] = v; } return o; };
const arr = (a) => (isArr(a) ? a.toArray() : []);

/* ---------------- Y -> JSON ---------------- */
export function slideToJson(m) {
  const s = { id: scalar(m.get('id')), type: scalar(m.get('type')) };
  for (const k of ['asset', 'align', 'size', 'src', 'page', 'lo']) { const v = scalar(m.get(k)); if (v !== undefined) s[k] = v; }
  for (const k of ['title', 'notes']) { const v = txt(m.get(k)); if (v !== undefined) s[k] = v; }
  const tr = plain(m.get('transition'), ['effect', 'duration', 'direction']); if (tr) s.transition = tr;
  const th = plain(m.get('theme'), ['name', 'bg', 'ink', 'accent', 'font']); if (th) s.theme = th;
  if (isArr(m.get('lines'))) s.lines = arr(m.get('lines')).map((t) => txt(t) ?? '');
  if (isArr(m.get('hotspots'))) s.hotspots = arr(m.get('hotspots')).filter(isMap).map((h) => plain(h, ['x', 'y', 'w', 'h', 'url']));
  if (isArr(m.get('steps'))) s.steps = arr(m.get('steps')).filter(isMap).map((st) => { const o = { kind: scalar(st.get('kind')), rect: plain(st.get('rect'), ['x', 'y', 'w', 'h']) }; const l = txt(st.get('label')); if (l) o.label = l; const c = plain(st.get('count'), ['from', 'to', 'decimals', 'prefix', 'suffix']); if (c) o.count = c; return o; });
  return s;
}
export function docToJson(doc) {
  const r = doc.getMap(ROOT);
  const assets = {};
  const am = r.get('assets');
  if (isMap(am)) for (const [k, v] of am.entries()) if (isMap(v)) assets[k] = plain(v, ['w', 'h', 'type', 'size']);
  const out = { version: 1, title: txt(r.get('title')) ?? 'Untitled deck', aspect: '16:9', theme: plain(r.get('theme'), ['name', 'bg', 'ink', 'accent', 'font']) || {}, assets, slides: arr(r.get('slides')).filter(isMap).map(slideToJson) };
  const og = scalar(r.get('og')); if (og) out.og = og;
  const im = r.get('imports');
  if (isMap(im) && im.size) { out.imports = {}; for (const [k, v] of im.entries()) if (isMap(v)) out.imports[k] = plain(v, ['pages', 'done']); }
  return out;
}

/* ---------------- JSON -> Y ---------------- */
function diffText(t, s) {
  const cur = t.toString(); if (cur === s) return;
  let p = 0; const max = Math.min(cur.length, s.length);
  while (p < max && cur.charCodeAt(p) === s.charCodeAt(p)) p++;
  let e = 0;
  while (e < max - p && cur.charCodeAt(cur.length - 1 - e) === s.charCodeAt(s.length - 1 - e)) e++;
  if (cur.length - p - e > 0) t.delete(p, cur.length - p - e);
  const ins = s.slice(p, s.length - e); if (ins) t.insert(p, ins);
}
const setVal = (m, k, v) => { if (v === undefined || v === null) { if (m.has(k)) m.delete(k); } else if (m.get(k) !== v) m.set(k, v); };
function setText(m, k, v) {
  if (v === undefined || v === null) { if (m.has(k)) m.delete(k); return; }
  let t = m.get(k);
  if (!isText(t)) { t = new Y.Text(); m.set(k, t); if (v) t.insert(0, String(v)); } else diffText(t, String(v));
}
function fillPlain(c, o) {
  for (const [k, v] of Object.entries(o)) setVal(c, k, scalar(v));
  for (const k of [...c.keys()]) if (!(k in o) || scalar(o[k]) === undefined) c.delete(k);
}
function setPlain(m, k, o) {   // a nested Y.Map of scalars
  if (!o || typeof o !== 'object') { if (m.has(k)) m.delete(k); return; }
  let c = m.get(k); if (!isMap(c)) { c = new Y.Map(); m.set(k, c); }
  fillPlain(c, o);
}
function syncList(a, list, make, sync) {   // by index: grow, shrink, update in place
  const n = list.length;
  if (a.length > n) a.delete(n, a.length - n);
  for (let i = 0; i < n; i++) {
    if (i < a.length) { const cur = a.get(i); if (make.check(cur)) { sync(cur, list[i]); continue; } a.delete(i, 1); }
    const c = make(); a.insert(i, [c]); sync(c, list[i]);
  }
}
const mkMap = Object.assign(() => new Y.Map(), { check: isMap });
const mkText = Object.assign(() => new Y.Text(), { check: isText });

function syncSlide(m, s) {
  for (const k of ['id', 'type', 'asset', 'align', 'size', 'src', 'page', 'lo']) setVal(m, k, scalar(s[k]));
  setText(m, 'title', s.title); setText(m, 'notes', s.notes);
  setPlain(m, 'transition', s.transition); setPlain(m, 'theme', s.theme);
  const list = (k, items, make, sync) => { if (!items) { if (m.has(k)) m.delete(k); return; } let a = m.get(k); if (!isArr(a)) { a = new Y.Array(); m.set(k, a); } syncList(a, items, make, sync); };
  list('lines', s.lines, mkText, (t, v) => diffText(t, String(v)));
  list('hotspots', s.hotspots, mkMap, fillPlain);
  list('steps', s.steps, mkMap, (st, v) => { setVal(st, 'kind', scalar(v.kind)); setPlain(st, 'rect', v.rect); setText(st, 'label', v.label || undefined); setPlain(st, 'count', v.count); });
}

/* longest common subsequence of two id lists: the slides in it keep their Y.Map (and so concurrent edits to them) */
function lcs(a, b) {
  const t = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const keep = new Set(); let i = 0, j = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { keep.add(a[i]); i++; j++; } else if (t[i + 1][j] >= t[i][j + 1]) i++; else j++; }
  return keep;
}

/* Reconcile plain deck JSON (cleanDeck output) into the document. Origin tags the transaction. */
export function applyJson(doc, d, origin = 'local') {
  doc.transact(() => {
    const r = doc.getMap(ROOT);
    setText(r, 'title', d.title); setPlain(r, 'theme', d.theme); setVal(r, 'og', d.og);
    let am = r.get('assets'); if (!isMap(am)) { am = new Y.Map(); r.set('assets', am); }
    for (const [k, v] of Object.entries(d.assets || {})) { let a = am.get(k); if (!isMap(a)) { a = new Y.Map(); am.set(k, a); } fillPlain(a, v); }
    for (const k of [...am.keys()]) if (!(d.assets && k in d.assets)) am.delete(k);
    const want_im = d.imports && Object.keys(d.imports).length ? d.imports : null;
    if (!want_im) { if (r.has('imports')) r.delete('imports'); }
    else {
      let im = r.get('imports'); if (!isMap(im)) { im = new Y.Map(); r.set('imports', im); }
      for (const [k, v] of Object.entries(want_im)) { let e = im.get(k); if (!isMap(e)) { e = new Y.Map(); im.set(k, e); } fillPlain(e, v); }
      for (const k of [...im.keys()]) if (!(k in want_im)) im.delete(k);
    }
    let sl = r.get('slides'); if (!isArr(sl)) { sl = new Y.Array(); r.set('slides', sl); }
    const want = d.slides.map((x) => x.id);
    const have = sl.toArray().map((m) => (isMap(m) ? m.get('id') : undefined));
    const keep = lcs(have.filter((x) => x !== undefined && want.includes(x)), want.filter((x) => have.includes(x)));
    for (let i = have.length - 1; i >= 0; i--) if (!keep.has(have[i]) || have.indexOf(have[i]) !== i) sl.delete(i, 1);   // deleted, moved (re-inserted below) or duplicated
    d.slides.forEach((x, i) => {
      const cur = sl.get(i);
      if (isMap(cur) && cur.get('id') === x.id) { syncSlide(cur, x); return; }
      const m = new Y.Map(); sl.insert(i, [m]); syncSlide(m, x);
    });
    if (sl.length > d.slides.length) sl.delete(d.slides.length, sl.length - d.slides.length);
  }, origin);
}

export const newDoc = () => new Y.Doc();
export function docFromState(state, updates = []) {
  const d = new Y.Doc();
  if (state) Y.applyUpdate(d, state);
  for (const u of updates) Y.applyUpdate(d, u);
  return d;
}

/* ---------------- strict shape check (server) ---------------- */
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const STR = (v, n) => typeof v === 'string' && v.length <= n;
const NUM = (v) => typeof v === 'number' && Number.isFinite(v);
const MAXLIST = { slides: 80, lines: 12, steps: 24, hotspots: 60, assets: 92 };

function strictMap(m, spec, where) {
  if (!isMap(m)) throw bad(`${where} is malformed`);
  for (const [k, v] of m.entries()) {
    const f = Object.hasOwn(spec, k) && spec[k];   // not inherited names (constructor, toString…)
    if (!f) throw bad(`${where}: unknown field "${String(k).slice(0, 20)}"`);
    if (!f(v)) throw bad(`${where}: bad value for "${k}"`);
  }
}
const s = (n) => (v) => STR(v, n), num = (v) => NUM(v), t = (n) => (v) => isText(v) && v.length <= n, sub = (spec, name) => (v) => { strictMap(v, spec, name); return true; };
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const THEME = { name: s(30), bg: s(7), ink: s(7), accent: s(7), font: s(30) };
const RECT = { x: num, y: num, w: num, h: num };
const COUNT = { from: num, to: num, decimals: num, prefix: s(8), suffix: s(8) };   // a count-up step's numbers (cleanDeck bounds them)
const LIST = (what, item, max) => (v) => { if (!isArr(v) || v.length > max) throw bad(`${what} is malformed or too long`); for (const x of v.toArray()) if (!item(x)) throw bad(`${what}: bad item`); return true; };
const SLIDE = {
  id: (v) => typeof v === 'string' && ID.test(v), type: s(20), asset: s(40), align: s(8), size: s(4),
  lo: (v) => v === true, src: (v) => typeof v === 'string' && HASH.test(v), page: (v) => Number.isInteger(v) && v >= 1 && v <= MAX_PDF_PAGES,
  title: t(140), notes: t(5000), transition: sub({ effect: s(20), duration: num, direction: s(2) }, 'transition'), theme: sub(THEME, 'slide theme'),
  lines: LIST('lines', (x) => isText(x) && x.length <= 200, MAXLIST.lines),
  hotspots: LIST('hotspots', (x) => { strictMap(x, { x: num, y: num, w: num, h: num, url: s(2000) }, 'hotspot'); return true; }, MAXLIST.hotspots),
  steps: LIST('steps', (x) => { strictMap(x, { kind: s(24), rect: sub(RECT, 'rect'), label: t(80), count: sub(COUNT, 'count') }, 'step'); return true; }, MAXLIST.steps),
};
const ASSET = { w: num, h: num, type: s(20), size: num };
/* one import record: the page count and the canonical list of pages that are in the deck (see player/pages.js); both are required */
const IMPORT = { pages: (v) => Number.isInteger(v) && v >= 1 && v <= MAX_PDF_PAGES, done: (v) => typeof v === 'string' && v.length <= RANGES_MAX && parseRanges(v) !== null };

/* ---- raw structure: what the visible API does not show ----
   Y.Map.get(), Y.Text.toString() and Y.Array.toArray() only show part of what a document stores. A client can also put list items
   in a Y.Map, keyed values on a Y.Array or Y.Text, format attributes, embeds and whole sub-documents inside a Y.Text, and nest types
   thousands deep: none of it is visible to strictMap(), all of it is kept by compaction, counts against the deck's size, and deep
   nesting makes Yjs throw RangeError on a later delete. So the linked items are walked directly:
     Y.Text   only live ContentString items, no keys                    Y.Array  only live child types, no keys
     Y.Map    only live keyed items (one scalar, or one child type), no list items
   and the depth is the schema's (deck > slides > slide > steps > step > rect = 5 levels below the root). */
const MAX_DEPTH = 5;
const rawBad = () => bad('That deck carries data the editor never writes.');
function* live(start) { for (let it = start; it; it = it.right) if (!it.deleted) yield it; }
function walk(type, depth) {
  if (depth > MAX_DEPTH) throw rawBad();
  const child = (it) => { const c = it.content; if (!(c instanceof ContentType) || it.length !== 1) throw rawBad(); walk(c.type, depth + 1); };
  if (isText(type)) {
    if (type._map.size) throw rawBad();
    for (const it of live(type._start)) if (!(it.content instanceof ContentString)) throw rawBad();
  } else if (isArr(type)) {
    if (type._map.size) throw rawBad();
    for (const it of live(type._start)) child(it);
  } else if (isMap(type)) {
    if (type._start !== null) throw rawBad();
    for (const it of type._map.values()) {
      if (it.deleted) continue;
      if (it.content instanceof ContentType) child(it);
      else if (!(it.content instanceof ContentAny) || it.content.arr.length !== 1) throw rawBad();
    }
  } else throw rawBad();
}
export function checkRaw(doc) {
  for (const k of doc.share.keys()) if (k !== ROOT) throw bad('That document has other roots.');
  walk(doc.getMap(ROOT), 0);
}

export function checkShape(doc) {
  checkRaw(doc);   // first: strictMap() below only looks at what the API shows
  const r = doc.getMap(ROOT);
  strictMap(r, {
    title: t(120), theme: sub(THEME, 'theme'), og: s(40),
    assets: (v) => { if (!isMap(v) || v.size > MAXLIST.assets) throw bad('assets malformed'); for (const [k, a] of v.entries()) { if (!ID.test(k)) throw bad('bad asset id'); strictMap(a, ASSET, 'asset'); } return true; },
    imports: (v) => {
      if (!isMap(v) || v.size > MAX_IMPORTS) throw bad('imports malformed');
      for (const [k, e] of v.entries()) { if (!HASH.test(k)) throw bad('bad import id'); strictMap(e, IMPORT, 'import'); if (!e.has('pages') || !e.has('done') || !cleanImport({ pages: e.get('pages'), done: e.get('done') })) throw bad('import: bad pages'); }
      return true;
    },
    slides: LIST('slides', (m) => { strictMap(m, SLIDE, 'slide'); return true; }, MAXLIST.slides),
  }, 'deck');
}

/* The deck format and its validator. Shared by the browser (IndexedDB decks, published decks) and the server (what a client
   asks to publish): deck JSON is untrusted everywhere. Only known fields survive, enums and numbers are clamped, URLs are
   limited to http, https and mailto, and text is only ever shown with textContent.

   { version: 1, id?, title, aspect: "16:9", theme: {bg, ink, accent, font}, og?: assetId,
     assets: { [id]: { w, h, type?, size?, url? } },
     slides: [ { id, type: "image", asset, title?, hotspots: [{x,y,w,h,url}] }
             | { id, type: "statement", lines: [], align, size, theme? }
             | { id, type: <anything else> }   (a future type: kept as an empty slide the player skips)
       each slide also: transition: {effect, duration 200..10000 ms, direction?}, notes?,
       steps: [{kind: "zoom"|"spotlight"|"highlight"|"circle"|"arrow"|"blur"|"reveal"|"magnify"
                      |"click"|"pulse"|"underline"|"strike"|"box"|"note"|"stamp"|"countup", rect: {x,y,w,h}, label?, count?}]
       label: a caption (up to 80 characters); a note's text, a stamp's text (up to 24). count (countup steps only): {from, to, decimals 0..3, prefix, suffix}.
       (a step of a kind this code does not know is kept, and the player skips it; statement slides can have steps too) ] } */
import { cleanImport, HASH, MAX_IMPORTS, MAX_PDF_PAGES } from './pages.js';
export const LIMITS = { slides: 80, bytes: 40 * 1024 * 1024, json: 600 * 1024, asset: 4 * 1024 * 1024, lines: 12, steps: 24, hotspots: 60, notes: 5000 };
export const EFFECTS = ['none', 'fade', 'push', 'slideover', 'wipe', 'zoomin', 'zoomout', 'flip', 'cube', 'iris', 'blinds', 'pixel',
  'fire', 'water', 'air', 'earth', 'lightning', 'frost', 'snow', 'clone', 'vortex', 'spiral', 'blade', 'storm', 'twister', 'magma', 'shuriken', 'curl', 'fold', 'draw'];
/* l/r/u/d = the way the picture travels; h/v = horizontal or vertical. The first entry is the default. */
export const DIRECTIONS = { push: ['l', 'r', 'u', 'd'], slideover: ['l', 'r', 'u', 'd'], wipe: ['l', 'r', 'u', 'd'], flip: ['h', 'v'], cube: ['l', 'r'], blinds: ['h', 'v'] };
export const STEP_KINDS = ['zoom', 'spotlight', 'highlight', 'circle', 'arrow', 'blur', 'reveal', 'magnify', 'click', 'pulse', 'underline', 'strike', 'box', 'note', 'stamp', 'countup'];
/* How long a step's text may be: a caption or note 80, a stamp 24. A count-up's numbers stay within +-1e12 and show 0 to 3 decimals. */
export const LABEL_MAX = { stamp: 24 };
export const labelMax = (kind) => LABEL_MAX[kind] || 80;
export const COUNT_MAX = 1e12;
export const OWN_TEXT = ['note', 'stamp'];   // kinds that show their label themselves (the caption bar is for the others)
export const MAX_MS = 10000;
export const FONT_NAMES = ['Plus Jakarta Sans', 'Fraunces', 'Space Grotesk', 'Instrument Serif'];

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const KIND = /^[a-z][a-z0-9_-]{0,23}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const str = (s, n) => (typeof s === 'string' ? s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n) : '');
const num = (v, lo, hi, d = lo) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const bad = (m) => Object.assign(new Error(m), { status: 400 });

/* Only http, https and mailto survive. javascript:, data:, file:, intent: and the rest are dropped. */
export function cleanUrl(u) {
  if (typeof u !== 'string' || u.length > 2000 || /[\u0000-\u001f\u007f\s]/.test(u)) return null;
  try { const x = new URL(u); return ['http:', 'https:', 'mailto:'].includes(x.protocol) ? x.href : null; } catch { return null; }
}
/* A count-up step's numbers. Anything that is not a finite number falls back to 0 -> 100; numbers beyond +-1e12 are clamped. */
export function cleanCount(c) {
  const o = c && typeof c === 'object' && !Array.isArray(c) ? c : {};
  return { from: num(o.from, -COUNT_MAX, COUNT_MAX, 0), to: num(o.to, -COUNT_MAX, COUNT_MAX, 100), decimals: Math.round(num(o.decimals, 0, 3, 0)), prefix: str(o.prefix, 8), suffix: str(o.suffix, 8) };
}
const rect = (r) => {
  if (!r || typeof r !== 'object') return null;
  const x = num(r.x, 0, 1, 0), y = num(r.y, 0, 1, 0);
  return { x, y, w: num(r.w, 0.01, 1 - x, 0.01), h: num(r.h, 0.01, 1 - y, 0.01) };
};
function theme(t, fb) {
  const f = fb || { bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' };
  if (!t || typeof t !== 'object') return { ...f };
  return { name: str(t.name, 30) || undefined, bg: HEX.test(t.bg) ? t.bg : f.bg, ink: HEX.test(t.ink) ? t.ink : f.ink, accent: HEX.test(t.accent) ? t.accent : f.accent, font: FONT_NAMES.includes(t.font) ? t.font : f.font };
}

/* opts.assetUrl(url) -> boolean: when given, every asset must have a url it accepts (published decks).
   opts.local: keep id, notes and publish info (a deck on the owner's own device).
   opts.cloud: an account deck (the shape stored in the Yjs document): notes and asset type/size kept, no urls, no id. Throws a 400 error on a malformed deck. */
export function cleanDeck(d, opts = {}) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw bad('Not a deck.');
  if (!Array.isArray(d.slides) || d.slides.length < (opts.local || opts.cloud ? 0 : 1)) throw bad('A deck needs at least one slide.');
  if (d.slides.length > LIMITS.slides) throw bad(`Decks can have up to ${LIMITS.slides} slides.`);
  const assets = {};
  const entries = d.assets && typeof d.assets === 'object' && !Array.isArray(d.assets) ? Object.entries(d.assets) : [];
  for (const [aid, a] of entries.slice(0, LIMITS.slides + 12)) {
    if (!ID.test(aid) || !a || typeof a !== 'object') continue;
    const out = { w: num(a.w, 1, 8000, 1920), h: num(a.h, 1, 8000, 1080) };
    if (opts.assetUrl) { if (typeof a.url !== 'string' || !opts.assetUrl(a.url)) continue; out.url = a.url; }
    else { out.type = ['image/webp', 'image/jpeg', 'image/png'].includes(a.type) ? a.type : 'image/webp'; out.size = num(a.size, 0, LIMITS.bytes, 0); }
    assets[aid] = out;
  }
  const slides = d.slides.map((s, n) => {
    if (!s || typeof s !== 'object') throw bad(`Slide ${n + 1} is malformed.`);
    const out = { id: ID.test(s.id) ? s.id : 's' + n, type: str(s.type, 20) };
    out.title = str(s.title, 140) || undefined;
    const t = s.transition;
    const effect = EFFECTS.includes(t?.effect) ? t.effect : 'fade';
    out.transition = { effect, duration: num(t?.duration, 200, MAX_MS, 1300) };
    if (DIRECTIONS[effect]) out.transition.direction = DIRECTIONS[effect].includes(t?.direction) ? t.direction : DIRECTIONS[effect][0];
    // a kind from a newer version is kept (and skipped by the player); anything that is not a plain lowercase word is dropped
    const kindOf = (k) => (k === undefined ? 'zoom' : STEP_KINDS.includes(k) ? k : typeof k === 'string' && KIND.test(k) ? k : null);
    out.steps = (Array.isArray(s.steps) ? s.steps : []).slice(0, LIMITS.steps).map((st) => {
      const kind = kindOf(st?.kind), o = { kind, rect: rect(st?.rect), label: str(st?.label, labelMax(kind)) || undefined };
      if (kind === 'countup') o.count = cleanCount(st?.count);
      return o;
    }).filter((st) => st.rect && st.kind);
    if (opts.local || opts.cloud) out.notes = str(s.notes, LIMITS.notes);
    if (out.type === 'image') {
      if (!assets[s.asset]) throw bad(`Slide ${n + 1} is missing its image.`);
      out.asset = s.asset;
      // a low-resolution preview of a PDF page, waiting for its full-quality version: remembers which file and page (never published)
      if ((opts.local || opts.cloud) && s.lo === true && typeof s.src === 'string' && HASH.test(s.src) && Number.isInteger(s.page) && s.page >= 1 && s.page <= MAX_PDF_PAGES) { out.lo = true; out.src = s.src; out.page = s.page; }
      out.hotspots = (Array.isArray(s.hotspots) ? s.hotspots : []).slice(0, LIMITS.hotspots).map((h) => { const r = rect(h), url = cleanUrl(h?.url); return r && url ? { ...r, url } : null; }).filter(Boolean);
    } else if (out.type === 'statement') {
      out.lines = (Array.isArray(s.lines) ? s.lines : []).slice(0, LIMITS.lines).map((l) => str(l, 200)).filter((l) => l.trim());
      out.align = s.align === 'center' ? 'center' : 'left';
      out.size = ['m', 'l', 'xl'].includes(s.size) ? s.size : 'l';
      if (s.theme) out.theme = theme(s.theme);
    } else if (out.type === 'pending') {
      // a PDF page that could not be imported: the slide remembers which file (hash) and page, so it can be retried
      if ((opts.local || opts.cloud) && typeof s.src === 'string' && HASH.test(s.src) && Number.isInteger(s.page) && s.page >= 1 && s.page <= MAX_PDF_PAGES) { out.src = s.src; out.page = s.page; }
      out.steps = [];
    } else out.steps = [];
    return out;
  });
  const og = typeof d.og === 'string' && assets[d.og] ? d.og : undefined;
  const clean = { version: 1, title: str(d.title, 120) || 'Untitled deck', aspect: '16:9', theme: theme(d.theme), og, assets, slides };
  if (opts.local || opts.cloud) {
    // which PDFs this deck was imported from: { <sha256 of the file>: { pages, done: "1-31,40" } } (never in a published copy)
    const imports = {};
    if (d.imports && typeof d.imports === 'object' && !Array.isArray(d.imports)) for (const [h, r] of Object.entries(d.imports).slice(0, MAX_IMPORTS)) { const c = HASH.test(h) && cleanImport(r); if (c) imports[h] = c; }
    if (Object.keys(imports).length) clean.imports = imports;
  }
  if (opts.local) {
    clean.id = ID.test(d.id) ? d.id : (() => { throw bad('Deck has no id.'); })();
    clean.updatedAt = num(d.updatedAt, 0, 8.64e15, Date.now());
    const p = d.published;
    if (p && typeof p === 'object' && /^[A-Za-z0-9_-]{16}$/.test(p.id) && cleanUrl(p.url)) {
      const pa = {}; for (const [k, v] of Object.entries(p.assets && typeof p.assets === 'object' ? p.assets : {})) if (ID.test(k) && cleanUrl(v)) pa[k] = v;
      clean.published = { id: p.id, url: cleanUrl(p.url), at: num(p.at, 0, 8.64e15, 0), assets: pa };
      // who the owner emailed the link to: kept on this device only (never part of a published deck, so never uploaded)
      const sw = (Array.isArray(p.sharedWith) ? p.sharedWith : []).filter((s) => s && typeof s.email === 'string' && s.email.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+$/.test(s.email)).slice(0, 200).map((s) => ({ email: s.email, at: num(s.at, 0, 8.64e15, 0) }));
      if (sw.length) clean.published.sharedWith = sw;
    }
  } else {
    const used = new Set(slides.map((s) => s.asset).filter(Boolean).concat(og ? [og] : []));
    for (const k of Object.keys(assets)) if (!used.has(k)) delete assets[k];   // published decks only keep images something uses
    if (JSON.stringify(clean).length > LIMITS.json) throw bad('This deck is too large to publish.');
  }
  return clean;
}

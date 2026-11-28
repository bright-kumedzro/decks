/* Server side of the deck format: the shared validator (public/js/player/schema.js) with the rule that every image must live
   in this deck's own blob folder, plus magic-number sniffing for uploads. Speaker notes are dropped (never published). */
import { cleanDeck, LIMITS, EFFECTS, cleanUrl } from '../public/js/player/schema.js';
export { LIMITS, EFFECTS, cleanUrl };

export function sanitizeDeck(d, { id, base }) {
  const prefix = `${base}decks/${id}/a/`;
  return cleanDeck(d, { assetUrl: (u) => u.startsWith(prefix) && /^[A-Za-z0-9_-]+\.(webp|jpg|png)$/.test(u.slice(prefix.length)) });
}

/* Image bytes -> { type, ext, w, h }, by parsing the real structure (never trust the header or a bare magic number).
   Only what the editor produces: PNG, JPEG, WebP. The file must be exactly the image: a PNG must end at IEND, a JPEG at its
   first real EOI, a WebP must match its RIFF size, so an image with HTML or script appended (a polyglot) is refused.
   Width and height must be 1..MAX_DIM. Returns null for anything else. */
export const MAX_DIM = 4096;
const sane = (w, h) => w >= 1 && h >= 1 && w <= MAX_DIM && h <= MAX_DIM;

function png(b) {
  if (b.length < 45 || b.toString('hex', 0, 8) !== '89504e470d0a1a0a') return null;
  let p = 8, w = 0, h = 0, first = true;
  while (p + 12 <= b.length) {
    const len = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8), end = p + 12 + len;
    if (end > b.length) return null;
    if (first) { if (type !== 'IHDR' || len !== 13) return null; w = b.readUInt32BE(p + 8); h = b.readUInt32BE(p + 12); first = false; }
    if (type === 'IEND') return end === b.length && len === 0 && sane(w, h) ? { type: 'image/png', ext: 'png', w, h } : null;
    p = end;
  }
  return null;
}

function jpeg(b) {
  if (b.length < 12 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  let p = 2, w = 0, h = 0;
  while (p + 2 <= b.length) {
    if (b[p] !== 0xff) return null;
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }                          // fill byte
    if (m === 0xd9) return p + 2 === b.length && w ? (sane(w, h) ? { type: 'image/jpeg', ext: 'jpg', w, h } : null) : null;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { p += 2; continue; }   // markers without a length
    if (p + 4 > b.length) return null;
    const len = b.readUInt16BE(p + 2);
    if (len < 2 || p + 2 + len > b.length) return null;
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) { if (len < 8) return null; h = b.readUInt16BE(p + 5); w = b.readUInt16BE(p + 7); }
    p += 2 + len;
    if (m === 0xda) {                                           // entropy-coded data: skip to the next real marker
      while (p + 1 < b.length && !(b[p] === 0xff && b[p + 1] !== 0x00 && b[p + 1] !== 0xff && !(b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7))) p++;
      if (p + 1 >= b.length) return null;
    }
  }
  return null;
}

function webp(b) {
  if (b.length < 20 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  if (b.readUInt32LE(4) !== b.length - 8) return null;
  let p = 12, w = 0, h = 0, seen = false;
  while (p + 8 <= b.length) {
    const cc = b.toString('latin1', p, p + 4), len = b.readUInt32LE(p + 4), d = p + 8, end = d + len + (len & 1);
    if (end > b.length) return null;
    if (!seen) {
      if (cc === 'VP8 ') { if (len < 10 || b[d + 3] !== 0x9d || b[d + 4] !== 0x01 || b[d + 5] !== 0x2a) return null; w = b.readUInt16LE(d + 6) & 0x3fff; h = b.readUInt16LE(d + 8) & 0x3fff; }
      else if (cc === 'VP8L') { if (len < 5 || b[d] !== 0x2f) return null; const v = b.readUInt32LE(d + 1); w = (v & 0x3fff) + 1; h = ((v >> 14) & 0x3fff) + 1; }
      else if (cc === 'VP8X') { if (len < 10) return null; w = b.readUIntLE(d + 4, 3) + 1; h = b.readUIntLE(d + 7, 3) + 1; }
      else return null;
      seen = true;
    }
    p = end;
  }
  return p === b.length && seen && sane(w, h) ? { type: 'image/webp', ext: 'webp', w, h } : null;
}

export const sniffImage = (buf) => (Buffer.isBuffer(buf) ? png(buf) || jpeg(buf) || webp(buf) : null);

/* ---- account decks ---- */
const EXT = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };
export const extOf = (type) => EXT[type] || 'webp';
export const ASSET_ID = /^[a-f0-9]{32}$/;   // content hash: the first 128 bits of the image's SHA-256, in hex
/* What an account deck holds (editors and owners see it all, notes included). */
export const cloudDeck = (d) => cleanDeck(d, { cloud: true });
/* What viewers get: no speaker notes, images through the authenticated /api/a route (never a storage URL). */
export function viewerDeck(d, id) {
  const c = cleanDeck(d, { cloud: true });
  const assets = {};
  for (const [k, a] of Object.entries(c.assets)) if (ASSET_ID.test(k)) assets[k] = { w: a.w, h: a.h, url: `/api/a/${id}/${k}.${extOf(a.type)}` };
  return cleanDeck({ ...c, assets, slides: c.slides.map(({ notes, ...s }) => s) }, { assetUrl: (u) => u.startsWith(`/api/a/${id}/`) });
}

/* Text fields and the document. The editor works on plain deck JSON and writes a field's text into its Y.Text as the smallest
   change (see applyJson in doc/ydeck.js), so two people typing in the same field merge character by character. What this adds is the
   other direction: when somebody else's change lands, the field is drawn again from the merged document, and the caret and selection
   are carried over with Yjs relative positions (they stay with the letters they were on, not with a character count), so text
   arriving before the caret moves it along and the caret never jumps.

   A field is named by its slide and a field id: 'title', 'notes', 'lines' (the statement textarea: one Y.Text per line), 'step<k>'
   (a step's caption) and 'dtitle' (the deck title, no slide). */
import { Y, ROOT } from '../../vendor/yjs/doc.js';

export const FIELDS = /^(title|notes|lines|dtitle|step\d{1,2})$/;
const slideMap = (doc, id) => { const a = doc.getMap(ROOT).get('slides'); return a instanceof Y.Array ? a.toArray().find((m) => m instanceof Y.Map && m.get('id') === id) : undefined; };
/* the Y.Text (or, for 'lines', the Y.Array of them) behind a field */
export function typeOf(doc, slideId, fid) {
  if (fid === 'dtitle') { const t = doc.getMap(ROOT).get('title'); return t instanceof Y.Text ? t : null; }
  const m = slideMap(doc, slideId); if (!m) return null;
  if (fid === 'title' || fid === 'notes') { const t = m.get(fid); return t instanceof Y.Text ? t : null; }
  if (fid === 'lines') { const a = m.get('lines'); return a instanceof Y.Array ? a : null; }
  const k = /^step(\d+)$/.exec(fid)?.[1]; if (k == null) return null;
  const st = m.get('steps'); const s = st instanceof Y.Array ? st.get(+k) : null; const t = s instanceof Y.Map ? s.get('label') : null;
  return t instanceof Y.Text ? t : null;
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
/* offset in the statement textarea -> (index among its non-empty lines, column in that trimmed line) */
export function linePos(value, off) {
  const lines = value.split('\n'); let pos = 0, k = 0;
  for (const L of lines) {
    const end = pos + L.length;
    if (off <= end) { const t = L.trim(); if (!t) return { k, col: 0 }; return { k, col: clamp(off - pos - (L.length - L.trimStart().length), 0, t.length) }; }
    if (L.trim()) k++;
    pos = end + 1;
  }
  return { k, col: 0 };
}
/* the textarea may hold blank lines and spaces the deck does not (they are only what is being typed): where line k of the deck (the k-th
   non-blank line) with column col is in that text */
export function domOffset(value, k, col) {
  let pos = 0, n = 0, last = 0;
  for (const L of value.split('\n')) {
    const t = L.trim();
    if (t) { if (n === k) return pos + (L.length - L.trimStart().length) + Math.min(col, t.length); n++; last = pos + L.length; }
    pos += L.length + 1;
  }
  return n ? last : value.length;
}
/* Another person changed some lines of the deck while this person's textarea holds text that is not exactly the deck's (a trailing
   space, a new empty line they have just started). Apply the same change to what is in the box, so none of that is lost.
   oldL / newL: the deck's lines before and after. */
export function mergeLines(dom, oldL, newL) {
  const D = dom.split('\n'), idx = [];
  D.forEach((l, i) => { if (l.trim()) idx.push(i); });
  if (idx.length !== oldL.length || idx.some((i, k) => D[i].trim() !== oldL[k])) return newL.join('\n');   // the box is not what we thought: show the deck's own text
  let p = 0; while (p < oldL.length && p < newL.length && oldL[p] === newL[p]) p++;
  let s = 0; while (s < oldL.length - p && s < newL.length - p && oldL[oldL.length - 1 - s] === newL[newL.length - 1 - s]) s++;
  const om = oldL.length - p - s, nm = newL.length - p - s;
  const startD = om ? idx[p] : (p < idx.length ? idx[p] : D.length), endD = om ? idx[p + om - 1] + 1 : startD;
  const repl = newL.slice(p, p + nm).map((t, j) => { const old = j < om ? D[idx[p + j]] : ''; return (old.match(/^\s*/)?.[0] || '') + t + (old.trim() ? old.match(/\s*$/)[0] : ''); });
  const out = D.slice(); out.splice(startD, endD - startD, ...repl);
  return out.join('\n');
}

// a selection end sticks to the letter before it, so text typed right after the selection is not swallowed into it
const rel = (t, i, assoc = 0) => Y.createRelativePositionFromTypeIndex(t, clamp(i, 0, t.length), assoc);
/* remember where the caret and selection are in `el` (an input or textarea bound to a field) */
export function captureCaret(doc, slideId, fid, el) {
  const type = typeOf(doc, slideId, fid); if (!type) return null;
  const a = el.selectionStart ?? 0, b = el.selectionEnd ?? a, dir = el.selectionDirection || 'none';
  if (type instanceof Y.Array) {
    const texts = type.toArray().filter((t) => t instanceof Y.Text);
    const pa = linePos(el.value, a), pb = linePos(el.value, b);
    const at = (p, assoc = 0) => (texts[p.k] ? { k: p.k, r: rel(texts[p.k], p.col, assoc) } : { k: texts.length, r: null });
    return { fid, slideId, dir, a: at(pa), b: at(pb, b > a ? -1 : 0) };
  }
  return { fid, slideId, dir, a: { r: rel(type, a) }, b: { r: rel(type, b, b > a ? -1 : 0) } };
}
/* where the remembered caret is now, as offsets into the field's new text (or null when the text it was in is gone) */
export function resolveCaret(doc, cap, text) {
  if (!cap) return null;
  const type = typeOf(doc, cap.slideId, cap.fid); if (!type) return null;
  const one = (p) => {
    if (type instanceof Y.Array) {
      const texts = type.toArray().filter((t) => t instanceof Y.Text);
      if (!p.r) return text.length;
      const abs = Y.createAbsolutePositionFromRelativePosition(p.r, doc);
      const k = abs ? texts.indexOf(abs.type) : -1;
      return k < 0 ? text.length : domOffset(text, k, abs.index);
    }
    const abs = Y.createAbsolutePositionFromRelativePosition(p.r, doc);
    return abs && abs.type === type ? clamp(abs.index, 0, text.length) : text.length;
  };
  return { start: clamp(one(cap.a), 0, text.length), end: clamp(one(cap.b), 0, text.length), dir: cap.dir };
}

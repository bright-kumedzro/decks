/* Bulk edits on the editor's plain deck JSON (apply to all, multi-select delete / duplicate / move). Pure functions, no DOM: the
   editor calls one of these and then touch(), which writes the whole change into the Yjs document in ONE transaction (so co-editors
   get it at once and this person's Undo reverts it in one step). Each returns what is needed to put things back by hand. */
import { DIRECTIONS } from '../player/schema.js';

const copy = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

/* The slides an "apply to all" touches: every slide except the first (nothing arrives "into" the first slide). */
export const allButFirst = (deck) => deck.slides.slice(1);

/* Set the effect (and its direction, which only some effects have) on the given slides. Returns the previous transitions by slide id. */
export function applyEffect(slides, effect, direction) {
  const prev = slides.map((s) => ({ id: s.id, t: copy(s.transition) }));
  for (const s of slides) {
    const t = (s.transition ||= { effect: 'fade', duration: 1300 });
    t.effect = effect;
    if (DIRECTIONS[effect]) t.direction = DIRECTIONS[effect].includes(direction) ? direction : DIRECTIONS[effect][0]; else delete t.direction;
  }
  return prev;
}
export function applyDuration(slides, ms) {
  const prev = slides.map((s) => ({ id: s.id, t: copy(s.transition) }));
  for (const s of slides) (s.transition ||= { effect: 'fade', duration: 1300 }).duration = ms;
  return prev;
}
/* put each slide's previous transition back (slides that were deleted meanwhile are skipped) */
export function restoreTransitions(deck, prev) {
  const by = new Map(deck.slides.map((s) => [s.id, s]));
  for (const { id, t } of prev) { const s = by.get(id); if (!s) continue; if (t) s.transition = copy(t); else delete s.transition; }
}

/* slides from index a to b inclusive (either order) */
export const idsBetween = (deck, a, b) => deck.slides.slice(Math.min(a, b), Math.max(a, b) + 1).map((s) => s.id);

/* Remove the slides with these ids. Returns [{ i, slide }] in deck order (i = the index each had before) for reinsert(). */
export function removeSlides(deck, ids) {
  const set = new Set(ids), gone = [];
  deck.slides.forEach((slide, i) => { if (set.has(slide.id)) gone.push({ i, slide }); });
  if (gone.length) deck.slides.splice(0, deck.slides.length, ...deck.slides.filter((s) => !set.has(s.id)));
  return gone;
}
export function reinsert(deck, gone) {
  const have = new Set(deck.slides.map((s) => s.id));
  for (const { i, slide } of gone) if (!have.has(slide.id)) deck.slides.splice(Math.min(i, deck.slides.length), 0, slide);
}

/* Copy the selected slides (in deck order) as a block right after the last selected one. Returns the new ids. */
export function duplicateSlides(deck, ids, newId) {
  const set = new Set(ids), src = deck.slides.filter((s) => set.has(s.id));
  if (!src.length) return [];
  const last = deck.slides.reduce((m, s, i) => (set.has(s.id) ? i : m), -1);
  const copies = src.map((s) => { const c = copy(s); c.id = newId(); return c; });
  deck.slides.splice(last + 1, 0, ...copies);
  return copies.map((c) => c.id);
}

/* Move the selected slides, keeping their order, so they sit together at the drop position `to` (an index in the deck as it is now,
   between slides: 0 = before the first, n = after the last). Returns the index of the first moved slide, or -1 when nothing changed. */
export function moveSlides(deck, ids, to) {
  const set = new Set(ids), picked = deck.slides.filter((s) => set.has(s.id));
  if (!picked.length) return -1;
  const before = deck.slides.slice(0, to).filter((s) => set.has(s.id)).length;
  const rest = deck.slides.filter((s) => !set.has(s.id)), at = Math.max(0, Math.min(rest.length, to - before));
  const next = [...rest.slice(0, at), ...picked, ...rest.slice(at)];
  if (next.every((s, i) => s === deck.slides[i])) return -1;
  deck.slides.splice(0, deck.slides.length, ...next);
  return at;
}

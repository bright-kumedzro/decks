/* Which transitions and focus steps a deck uses, for the admin dashboard ("Effects used"). effectsOf(clean) takes a cleaned deck (lib/deckfmt.js cloudDeck)
   and returns { t: { <transition>: slides using it }, f: { <step kind>: steps of that kind } }. commitUpdate (lib/decks.js) stores it on the deck row with
   every edit, so the dashboard adds up stored numbers and never opens a document; decks made before this existed (effects IS NULL) are counted by
   backfillEffects (daily cleanup, and the "Count them now" button), a few hundred at a time. */
import { db } from './db.js';
import { EFFECTS, STEP_KINDS } from '../public/js/player/schema.js';

/* "Pro" is a product decision made here, in one place: Flip, Cube, every cinematic pack, and the focus steps below. Free: everything else. */
export const PRO_TRANSITIONS = ['flip', 'cube', 'fire', 'water', 'air', 'earth', 'lightning', 'frost', 'snow', 'clone', 'vortex', 'spiral', 'blade', 'storm', 'twister', 'magma', 'shuriken', 'curl', 'fold', 'draw'];
export const PRO_STEPS = ['click', 'pulse', 'magnify', 'blur', 'reveal', 'strike', 'note', 'stamp', 'countup'];
export const STEP_NAMES = { zoom: 'Zoom', spotlight: 'Spotlight', highlight: 'Highlight', circle: 'Circle', arrow: 'Arrow', blur: 'Blur', reveal: 'Reveal', magnify: 'Magnify', click: 'Click', pulse: 'Pulse', underline: 'Underline', strike: 'Strike', box: 'Box', note: 'Note', stamp: 'Stamp', countup: 'Count up' };
export const TRANSITION_NAMES = Object.fromEntries(EFFECTS.map((e) => [e, e === 'none' ? 'None' : e === 'slideover' ? 'Slide over' : e === 'zoomin' ? 'Zoom in' : e === 'zoomout' ? 'Zoom out' : e[0].toUpperCase() + e.slice(1)]));

export function effectsOf(clean) {
  const t = {}, f = {};
  for (const s of clean.slides || []) {
    const e = s.transition?.effect || 'fade';
    t[e] = (t[e] || 0) + 1;
    for (const st of s.steps || []) if (STEP_KINDS.includes(st.kind)) f[st.kind] = (f[st.kind] || 0) + 1;
  }
  return { t, f };
}
export const effectsJson = (clean) => JSON.stringify(effectsOf(clean));

/* decks with no counts yet: read each once (bounded) */
export async function backfillEffects(limit = 200) {
  const q = await db();
  const rows = await q`SELECT id FROM decks WHERE effects IS NULL AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT ${limit}`;
  const { loadState } = await import('./decks.js');
  const { docToJson } = await import('../public/js/doc/ydeck.js');
  const { cloudDeck } = await import('./deckfmt.js');
  let n = 0;
  for (const r of rows) {
    try {
      const clean = cloudDeck(docToJson((await loadState(r.id)).doc));
      await q`UPDATE decks SET effects = ${effectsJson(clean)}::jsonb WHERE id = ${r.id} AND effects IS NULL`; n++;
    } catch { await q`UPDATE decks SET effects = '{"t":{},"f":{}}'::jsonb WHERE id = ${r.id} AND effects IS NULL`.catch(() => {}); }   // an unreadable deck is marked counted (empty) so it is not retried every day
  }
  return n;
}

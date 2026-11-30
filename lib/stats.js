/* Reading viewer analytics (owner and editors, via lib/deckroutes.js). Everything is aggregated at read time with SQL over `visits`
   and `visit_slides`, bounded by the 12-month retention and the indexes visits(deck_id, started_at) and visit_slides(visit_id, idx).
   If a deck ever gets so many visits that these queries are slow, the next step is a daily rollup table per (deck, day, slide);
   v1 does not need it. */
import { db } from './db.js';
import { deckJson } from './decks.js';
import { viewerDeck } from './deckfmt.js';
import { purgeDeckCache } from './cdn.js';
import { isMode, DEFAULT_MODE } from '../public/js/doc/notify.js';

export const RANGES = [7, 30, 90, 0];   // days; 0 = everything kept (12 months)
export const PAGE = 50;

/* the slides the viewer plays, as the current deck has them */
export async function slidesOf(deckId) {
  const d = viewerDeck(await deckJson(deckId), deckId);
  return d.slides.filter((s) => s.type === 'image' || s.type === 'statement').map((s, i) => ({ id: s.id, n: i + 1, title: s.title || '' }));
}

const SQL_DAYS = (d) => (d === 0 ? 366 : d);   // "all time" is the 12 months kept: the query is bounded by the retention
export async function analytics(deckId, days, before, { identities = true } = {}) {
  const q = await db();
  const shown = RANGES.includes(days) ? days : 30, d = SQL_DAYS(shown);
  const slides = await slidesOf(deckId);
  const [t] = await q`SELECT count(*)::int AS opens, count(DISTINCT visitor_key)::int AS viewers, COALESCE(sum(active_ms), 0)::bigint AS total_ms,
      COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY active_ms), 0)::float8 AS median_ms,
      count(*) FILTER (WHERE n_slides > 0 AND max_slide >= n_slides - 1)::int AS completed
    FROM visits WHERE deck_id = ${deckId} AND started_at > now() - make_interval(days => ${d}::int)`;
  const per = await q`SELECT s.slide_id, count(*)::int AS reached, COALESCE(sum(s.ms), 0)::bigint AS ms
    FROM visit_slides s JOIN visits v ON v.id = s.visit_id
    WHERE v.deck_id = ${deckId} AND v.started_at > now() - make_interval(days => ${d}::int) GROUP BY s.slide_id`;
  const by = new Map(per.map((r) => [r.slide_id, r]));
  const opens = t.opens;
  const chart = slides.map((s) => {
    const r = by.get(s.id), reached = r ? r.reached : 0;
    return { ...s, reached, avgMs: reached ? Math.round(Number(r.ms) / reached) : 0 };
  });
  const cutoff = before && Number.isFinite(Date.parse(before)) ? new Date(before).toISOString() : null;
  const rows = await q`SELECT v.id, v.link_name, v.visitor_key, v.viewer_email, v.country, v.device, v.started_at, v.active_ms, v.max_slide, v.n_slides, u.email AS user_email, u.name AS user_name, vn.n AS viewer_n
    FROM visits v LEFT JOIN users u ON u.id = v.user_id
    JOIN (SELECT visitor_key, row_number() OVER (ORDER BY min(started_at), visitor_key) AS n FROM visits WHERE deck_id = ${deckId} GROUP BY visitor_key) vn ON vn.visitor_key = v.visitor_key
    WHERE v.deck_id = ${deckId} AND v.started_at > now() - make_interval(days => ${d}::int) AND (${cutoff}::timestamptz IS NULL OR v.started_at < ${cutoff}::timestamptz)
    ORDER BY v.started_at DESC, v.id LIMIT ${PAGE + 1}`;
  return {
    days: shown, slides: chart.length,
    tiles: { opens, viewers: t.viewers, totalMs: Number(t.total_ms), medianMs: Math.round(t.median_ms), completion: opens ? Math.round((t.completed / opens) * 100) : 0 },
    chart,
    visits: rows.slice(0, PAGE).map((r) => visitRow(r, identities)),
    more: rows.length > PAGE ? new Date(rows[PAGE - 1].started_at).toISOString() : null,
  };
}
/* identities = false (an editor): everything is shown except the address a viewer typed at an email gate: that visit is "Viewer n" (kind 'entered'). An invited
   signed-in viewer shows by name, with the account email beneath (kind 'account', fields `label` and `email`; the name is the account's own, which the people
   who share the deck can already see; with no name the label is the email as before), as in Share, which editors can already read. The owner sees everything.
   Stripped here, in the API response. Anonymous visits never carry a name. */
const visitRow = (r, identities = true) => ({
  id: r.id, viewer: r.visitor_key, label: r.user_email ? r.user_name || r.user_email : identities ? r.viewer_email || `Viewer ${r.viewer_n}` : `Viewer ${r.viewer_n}`, ...(r.user_email && r.user_name ? { email: r.user_email } : {}), kind: r.user_email ? 'account' : r.viewer_email ? 'entered' : 'anonymous',
  link: r.link_name || null, country: r.country, device: r.device, at: new Date(r.started_at).toISOString(), ms: Number(r.active_ms), reached: Math.min(r.max_slide + 1, r.n_slides), of: r.n_slides,
});

export async function visitTimeline(deckId, visitId, { identities = true } = {}) {
  const q = await db();
  const [v] = await q`SELECT v.*, u.email AS user_email, u.name AS user_name, (SELECT n FROM (SELECT visitor_key AS k, row_number() OVER (ORDER BY min(started_at), visitor_key) AS n FROM visits WHERE deck_id = ${deckId} GROUP BY visitor_key) x WHERE x.k = v.visitor_key) AS viewer_n
    FROM visits v LEFT JOIN users u ON u.id = v.user_id WHERE v.id = ${visitId} AND v.deck_id = ${deckId}`;
  if (!v) return null;
  const slides = await slidesOf(deckId);
  const pos = new Map(slides.map((s) => [s.id, s]));
  const rows = await q`SELECT idx, slide_id, ms FROM visit_slides WHERE visit_id = ${visitId} ORDER BY ord, idx`;
  return {
    ...visitRow(v, identities),
    steps: rows.map((r) => { const s = pos.get(r.slide_id); return { n: s ? s.n : r.idx + 1, title: s?.title || '', removed: !s, ms: r.ms }; }),
  };
}

export async function deleteViewer(deckId, key) { const q = await db(); return (await q`DELETE FROM visits WHERE deck_id = ${deckId} AND visitor_key = ${key} RETURNING id`).length; }
export async function deleteAll(deckId) { const q = await db(); return (await q`DELETE FROM visits WHERE deck_id = ${deckId} RETURNING id`).length; }

/* a deck's view-email mode: its own, else what the old on/off switch said (no row: on, which is "links") */
export const modeOf = (s) => (s ? (isMode(s.notify_mode) ? s.notify_mode : s.notify === false ? 'off' : DEFAULT_MODE) : DEFAULT_MODE);
export async function getSettings(deckId) {
  const q = await db();
  const [s] = await q`SELECT notify, notify_mode, ask_email FROM deck_settings WHERE deck_id = ${deckId}`;
  const mode = modeOf(s);
  return { mode, notify: mode !== 'off', askEmail: s ? s.ask_email : false };
}
export async function setSettings(deckId, p) {
  const q = await db(), cur = await getSettings(deckId);
  // `mode` is the setting; the old boolean is still understood (true keeps a mode that mails, otherwise the default; false is off)
  const mode = isMode(p.mode) ? p.mode : typeof p.notify === 'boolean' ? (p.notify ? (cur.mode === 'off' ? DEFAULT_MODE : cur.mode) : 'off') : cur.mode, notify = mode !== 'off';
  const ask = typeof p.askEmail === 'boolean' ? p.askEmail : cur.askEmail;
  await q`INSERT INTO deck_settings (deck_id, notify, notify_mode, ask_email) VALUES (${deckId}, ${notify}, ${mode}, ${ask}) ON CONFLICT (deck_id) DO UPDATE SET notify = EXCLUDED.notify, notify_mode = EXCLUDED.notify_mode, ask_email = EXCLUDED.ask_email`;
  if (ask !== cur.askEmail) await purgeDeckCache(deckId);   // CDN copies of the open page were made under the other setting
  return { mode, notify, askEmail: ask };
}

export async function onWaitlist(userId) { const q = await db(); return (await q`SELECT 1 AS x FROM pro_waitlist WHERE user_id = ${userId}`).length === 1; }
/* idempotent: joining twice is the same as once. Returns true when this call added the row. */
export async function joinWaitlist(userId) { const q = await db(); return (await q`INSERT INTO pro_waitlist (user_id) VALUES (${userId}) ON CONFLICT DO NOTHING RETURNING user_id`).length === 1; }

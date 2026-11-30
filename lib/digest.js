/* The daily summary of views (public/js/doc/notify.js: modes links, every and daily get it; off does not).
   One email per owner per UTC day, covering every one of their decks in those modes that had views the day before (UTC day boundaries, so any
   run on the same day uses the same window), and only when there were views. Run by api/digest.js from the schedules in vercel.json
   (07:00 UTC, about 07:00 in Ghana, and again at 07:30 so an owner left over by the batch cap is picked up).
   Idempotent: the owner's row in digests_sent is claimed before anything is sent (INSERT ... ON CONFLICT DO NOTHING), so a retry, an overlap
   or a second run never mails the same day twice; a mail that fails releases the claim so the next run tries again. Bounded: at most `cap`
   owners per run (the rest wait for the next run), and at most 20 decks in one email.
   No tracking pixel, no per-viewer detail: counts, a median, the slide with most time and the names of the named links that were opened. */
import { db } from './db.js';
import { APP_URL } from './http.js';
import { sendMail } from './mail.js';
import { digestEmail } from './emails.js';
import { unsubUrl } from './viewlog.js';
import { slidesOf } from './stats.js';
import { track } from './events.js';

export const DIGEST_OWNERS_PER_RUN = 200, DIGEST_DECKS = 20;
const DAY = 86400_000;
export const dayStart = (d) => new Date(Math.floor(d.getTime() / DAY) * DAY);

/* the owners (not yet mailed for `day`) with views in [from, to) on a deck whose mode is not "off" */
async function owners(q, day, from, to, cap) {
  return q`SELECT DISTINCT d.owner_id FROM visits v JOIN decks d ON d.id = v.deck_id LEFT JOIN deck_settings s ON s.deck_id = d.id
    WHERE d.deleted_at IS NULL AND COALESCE(s.notify_mode, CASE WHEN COALESCE(s.notify, true) THEN 'links' ELSE 'off' END) <> 'off'
      AND v.started_at >= ${from.toISOString()}::timestamptz AND v.started_at < ${to.toISOString()}::timestamptz
      AND NOT EXISTS (SELECT 1 FROM digests_sent g WHERE g.owner_id = d.owner_id AND g.day = ${day.toISOString().slice(0, 10)}::date)
    ORDER BY d.owner_id LIMIT ${cap}`;
}

/* one owner's decks for the window, with what the email says about each */
export async function digestDecks(q, ownerId, from, to) {
  const F = from.toISOString(), T = to.toISOString();
  const rows = await q`SELECT d.id, d.title, count(*)::int AS opens, count(DISTINCT v.visitor_key)::int AS viewers,
      COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY v.active_ms), 0)::float8 AS median_ms,
      count(*) FILTER (WHERE v.n_slides > 0 AND v.max_slide >= v.n_slides - 1)::int AS completed
    FROM visits v JOIN decks d ON d.id = v.deck_id LEFT JOIN deck_settings s ON s.deck_id = d.id
    WHERE d.owner_id = ${ownerId} AND d.deleted_at IS NULL AND COALESCE(s.notify_mode, CASE WHEN COALESCE(s.notify, true) THEN 'links' ELSE 'off' END) <> 'off'
      AND v.started_at >= ${F}::timestamptz AND v.started_at < ${T}::timestamptz
    GROUP BY d.id, d.title ORDER BY opens DESC, d.id LIMIT ${DIGEST_DECKS}`;
  const out = [];
  for (const d of rows) {
    const [top] = await q`SELECT vs.slide_id, sum(vs.ms)::bigint AS ms FROM visit_slides vs JOIN visits v ON v.id = vs.visit_id
      WHERE v.deck_id = ${d.id} AND v.started_at >= ${F}::timestamptz AND v.started_at < ${T}::timestamptz GROUP BY vs.slide_id ORDER BY 2 DESC, 1 LIMIT 1`;
    let topSlide = null;
    if (top) { try { const s = (await slidesOf(d.id)).find((x) => x.id === top.slide_id); if (s) topSlide = { n: s.n, title: s.title || '' }; } catch { /* the deck changed: the slide is simply not named */ } }
    const links = (await q`SELECT DISTINCT v.link_name FROM visits v WHERE v.deck_id = ${d.id} AND v.link_name IS NOT NULL AND v.started_at >= ${F}::timestamptz AND v.started_at < ${T}::timestamptz ORDER BY 1 LIMIT 10`).map((r) => r.link_name);
    out.push({ id: d.id, title: d.title, opens: d.opens, viewers: d.viewers, medianMs: Math.round(d.median_ms), completed: d.completed, topSlide, links, url: `${APP_URL()}/e/${d.id}/analytics`, unsubUrl: unsubUrl(d.id) });
  }
  return out;
}

/* Send today's summaries (for the previous UTC day). Returns { sent, skipped, failed, more } where `more` says the cap was reached. */
export async function runDigests({ now = new Date(), cap = DIGEST_OWNERS_PER_RUN } = {}) {
  const q = await db();
  const day = dayStart(now), from = new Date(+day - DAY), res = { sent: 0, skipped: 0, failed: 0, more: false };
  const list = await owners(q, day, from, day, cap);
  res.more = list.length >= cap;
  for (const { owner_id: id } of list) {
    const key = day.toISOString().slice(0, 10);
    try {
      const [claim] = await q`INSERT INTO digests_sent (owner_id, day) VALUES (${id}, ${key}::date) ON CONFLICT DO NOTHING RETURNING owner_id`;   // inside the try: an owner deleted since the list was read fails here, and only this owner is skipped
      if (!claim) { res.skipped++; continue; }   // another run has it
      const [u] = await q`SELECT email, name FROM users WHERE id = ${id}`;
      const decks = u ? await digestDecks(q, id, from, day) : [];
      if (!decks.length) { await q`DELETE FROM digests_sent WHERE owner_id = ${id} AND day = ${key}::date`; res.skipped++; continue; }
      await q`UPDATE digests_sent SET decks = ${decks.length} WHERE owner_id = ${id} AND day = ${key}::date`;
      await sendMail({ to: u.email, kind: 'digest', ...digestEmail({ person: u.name, day: from, decks, profileUrl: `${APP_URL()}/account` }) });
      track('digest_sent', id, { count: decks.length });
      res.sent++;
    } catch (e) {
      res.failed++; console.error('digest error', e?.message);
      // release the claim so the next run retries. (If the mail was in fact accepted by the provider before the error, that retry is a rare duplicate: preferred to a day without a summary.)
      try { await q`DELETE FROM digests_sent WHERE owner_id = ${id} AND day = ${key}::date`; } catch { /* the claim stays: tomorrow's window is another day */ }
    }
  }
  return res;
}

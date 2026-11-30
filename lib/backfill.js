/* The one-off fill of activity_days ('seen' / 'made' days) from rows that existed before it did: sessions, sign-in events, decks and the live update log.
   It is NOT part of the migration (that only does quick DDL). It runs a few small batches at a time, each its own short statement, from the daily clean-up and from the admin
   "Count older decks" button, and it resumes where it stopped: backfill_state keeps one cursor per source (the last key done) and a done flag. Every batch is idempotent
   (ON CONFLICT DO NOTHING), so running it twice, or two runs at once, only repeats work. */
import { db } from './db.js';

const SOURCES = ['sessions', 'events', 'decks', 'updates'];
export const BATCH = 2000;

async function step(q, name, cur, n) {
  if (name === 'sessions') return q`WITH b AS (SELECT token_hash, user_id, created_at, last_seen_at FROM sessions WHERE token_hash > ${cur} ORDER BY token_hash LIMIT ${n}::int),
      a AS (INSERT INTO activity_days (user_id, day, kind) SELECT user_id, created_at::date, 'seen' FROM b ON CONFLICT DO NOTHING),
      c AS (INSERT INTO activity_days (user_id, day, kind) SELECT user_id, last_seen_at::date, 'seen' FROM b WHERE last_seen_at IS NOT NULL ON CONFLICT DO NOTHING)
    SELECT max(token_hash) AS c, count(*)::int AS n FROM b`;
  if (name === 'events') return q`WITH b AS (SELECT id, user_id, at, name FROM product_events WHERE id > ${cur}::bigint ORDER BY id LIMIT ${n}::int),
      a AS (INSERT INTO activity_days (user_id, day, kind) SELECT user_id, at::date, 'seen' FROM b WHERE user_id IS NOT NULL AND EXISTS (SELECT 1 FROM users u WHERE u.id = b.user_id) AND name IN ('signed_up', 'signed_in') ON CONFLICT DO NOTHING)
    SELECT max(id)::text AS c, count(*)::int AS n FROM b`;
  if (name === 'decks') return q`WITH b AS (SELECT id, owner_id, created_at, updated_at FROM decks WHERE id > ${cur} ORDER BY id LIMIT ${n}::int),
      a AS (INSERT INTO activity_days (user_id, day, kind) SELECT owner_id, created_at::date, 'made' FROM b ON CONFLICT DO NOTHING),
      c AS (INSERT INTO activity_days (user_id, day, kind) SELECT owner_id, updated_at::date, 'made' FROM b WHERE updated_at > created_at + interval '1 minute' ON CONFLICT DO NOTHING)
    SELECT max(id) AS c, count(*)::int AS n FROM b`;
  return q`WITH b AS (SELECT seq, user_id, created_at FROM deck_updates WHERE seq > ${cur}::bigint ORDER BY seq LIMIT ${n}::int),
      a AS (INSERT INTO activity_days (user_id, day, kind) SELECT u.id, b.created_at::date, 'made' FROM b JOIN users u ON u.id = b.user_id ON CONFLICT DO NOTHING)
    SELECT max(seq)::text AS c, count(*)::int AS n FROM b`;
}

/* Up to `batches` batches in all; returns { batches, done } where done says every source is finished. */
export async function backfillActivity({ batches = 25, size = BATCH } = {}) {
  const q = await db();
  let used = 0;
  for (const name of SOURCES) {
    await q`INSERT INTO backfill_state (name) VALUES (${name}) ON CONFLICT DO NOTHING`;
    for (;;) {
      const [st] = await q`SELECT cursor, done FROM backfill_state WHERE name = ${name}`;
      if (st.done) break;
      if (used >= batches) return { batches: used, done: false };
      const isNum = name === 'events' || name === 'updates';
      const [r] = await step(q, name, st.cursor || (isNum ? '0' : ''), size);
      used++;
      if (!r.n) { await q`UPDATE backfill_state SET done = true WHERE name = ${name}`; break; }
      await q`UPDATE backfill_state SET cursor = ${r.c} WHERE name = ${name}`;
    }
  }
  return { batches: used, done: true };
}

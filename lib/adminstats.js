/* The numbers on the admin dashboard's Overview (lib/adminroutes.js: GET /api/admin/overview?days=). Everything is counted from what is stored, in SQL, in UTC;
   nothing is estimated. Where a thing cannot be measured the answer says so (`measurable: false` with the reason) and the page shows that plainly.
   Where each number comes from:
     sign-ups, new people per week .......... users.created_at
     how people sign in ..................... product_events signed_up / signed_in (method), the range's events
     active creators (week, month) .......... activity_days kind 'made' (a deck was created or edited that day); written by commitUpdate and createDeck
     "came back" ............................. activity_days (any 'seen' or 'made' day), per sign-up week: a person counts for week 1 when they were active on any day of
                                               the week that starts 7 days after their sign-up week, and for week 4 likewise 28 days after. A cell stays empty until that week is over.
     decks created, by how .................. product_events deck_created (source), and the decks table for the total
     decks shared, and viewed ............... audit_log share.general_changed (to link) / share.member_invited, decks that still exist, with at least one row in visits
     viewer visits, median time ............. visits (kept 12 months; a deleted deck's or deleted analytics' visits are gone)
     where people drop off .................. people who signed up in the range, then: owns a deck, shared one, a shared deck got a viewer
     Pro list ................................ pro_waitlist
     effects used ............................ decks.effects (lib/effects.js), kept current by every edit; decks not counted yet are listed as such */
import { db } from './db.js';
import { EFFECTS, STEP_KINDS } from '../public/js/player/schema.js';
import { PRO_TRANSITIONS, PRO_STEPS, TRANSITION_NAMES, STEP_NAMES } from './effects.js';

export const RANGES = [7, 30, 90, 365];
export const rangeOf = (d) => (RANGES.includes(Number(d)) ? Number(d) : 30);
const DAY = 86400_000;
const dayStr = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

export async function overview(daysIn) {
  const days = rangeOf(daysIn), q = await db();
  const W = Math.max(4, Math.ceil(days / 7)), M = Math.max(3, Math.ceil(days / 30)), C = Math.min(12, W);

  const signups = await q`SELECT to_char(w, 'YYYY-MM-DD') AS week, count(u.id)::int AS n
    FROM generate_series(date_trunc('week', now() AT TIME ZONE 'utc') - make_interval(weeks => ${W - 1}::int), date_trunc('week', now() AT TIME ZONE 'utc'), interval '1 week') w
    LEFT JOIN users u ON date_trunc('week', u.created_at AT TIME ZONE 'utc') = w GROUP BY w ORDER BY w`;
  const [tot] = await q`SELECT count(*)::int AS people, count(*) FILTER (WHERE created_at > now() - make_interval(days => ${days}::int))::int AS fresh, count(*) FILTER (WHERE suspended_at IS NOT NULL)::int AS suspended FROM users`;
  const methods = await q`SELECT COALESCE(props->>'method', 'unknown') AS method, count(*)::int AS n FROM product_events
    WHERE name IN ('signed_up', 'signed_in') AND at > now() - make_interval(days => ${days}::int) GROUP BY 1 ORDER BY 2 DESC`;
  const [evFirst] = await q`SELECT min(at) AS at FROM product_events WHERE name IN ('signed_up', 'signed_in')`;

  const creatorsWeek = await q`SELECT to_char(w, 'YYYY-MM-DD') AS week, count(DISTINCT a.user_id)::int AS n
    FROM generate_series(date_trunc('week', now() AT TIME ZONE 'utc') - make_interval(weeks => ${W - 1}::int), date_trunc('week', now() AT TIME ZONE 'utc'), interval '1 week') w
    LEFT JOIN activity_days a ON a.kind = 'made' AND date_trunc('week', a.day::timestamp) = w GROUP BY w ORDER BY w`;
  const creatorsMonth = await q`SELECT to_char(m, 'YYYY-MM') AS month, count(DISTINCT a.user_id)::int AS n
    FROM generate_series(date_trunc('month', now() AT TIME ZONE 'utc') - make_interval(months => ${M - 1}::int), date_trunc('month', now() AT TIME ZONE 'utc'), interval '1 month') m
    LEFT JOIN activity_days a ON a.kind = 'made' AND date_trunc('month', a.day::timestamp) = m GROUP BY m ORDER BY m`;
  const [act] = await q`SELECT count(DISTINCT user_id) FILTER (WHERE day > (now() AT TIME ZONE 'utc')::date - 7)::int AS w, count(DISTINCT user_id) FILTER (WHERE day > (now() AT TIME ZONE 'utc')::date - 30)::int AS m FROM activity_days WHERE kind = 'made'`;
  const [actFirst] = await q`SELECT min(day) AS day FROM activity_days`;

  const [made] = await q`SELECT count(*)::int AS n FROM decks WHERE created_at > now() - make_interval(days => ${days}::int)`;
  const bySource = await q`SELECT COALESCE(props->>'source', 'unknown') AS source, count(*)::int AS n FROM product_events WHERE name = 'deck_created' AND at > now() - make_interval(days => ${days}::int) GROUP BY 1`;
  const src = { blank: 0, pdf_import: 0, duplicate: 0 };
  for (const r of bySource) if (r.source in src) src[r.source] = r.n;
  const known = src.blank + src.pdf_import + src.duplicate;
  const [shared] = await q`WITH s AS (
      SELECT DISTINCT a.deck_id FROM audit_log a JOIN decks d ON d.id = a.deck_id AND d.deleted_at IS NULL
      WHERE a.at > now() - make_interval(days => ${days}::int) AND ((a.action = 'share.general_changed' AND a.details->>'general' = 'link_view') OR a.action = 'share.member_invited'))
    SELECT count(*)::int AS shared, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM visits v WHERE v.deck_id = s.deck_id))::int AS viewed FROM s`;

  const [vis] = await q`SELECT count(*)::int AS n, count(DISTINCT visitor_key)::int AS viewers, COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY active_ms), 0)::float8 AS median_ms FROM visits WHERE started_at > now() - make_interval(days => ${days}::int)`;
  const visitsWeek = await q`SELECT to_char(w, 'YYYY-MM-DD') AS week, count(v.id)::int AS n
    FROM generate_series(date_trunc('week', now() AT TIME ZONE 'utc') - make_interval(weeks => ${W - 1}::int), date_trunc('week', now() AT TIME ZONE 'utc'), interval '1 week') w
    LEFT JOIN visits v ON date_trunc('week', v.started_at AT TIME ZONE 'utc') = w GROUP BY w ORDER BY w`;

  const cohorts = await q`SELECT to_char(c, 'YYYY-MM-DD') AS week, count(u.id)::int AS size,
      count(u.id) FILTER (WHERE EXISTS (SELECT 1 FROM activity_days a WHERE a.user_id = u.id AND a.day >= (c + interval '7 days')::date AND a.day < (c + interval '14 days')::date))::int AS w1,
      count(u.id) FILTER (WHERE EXISTS (SELECT 1 FROM activity_days a WHERE a.user_id = u.id AND a.day >= (c + interval '28 days')::date AND a.day < (c + interval '35 days')::date))::int AS w4
    FROM generate_series(date_trunc('week', now() AT TIME ZONE 'utc') - make_interval(weeks => ${C - 1}::int), date_trunc('week', now() AT TIME ZONE 'utc'), interval '1 week') c
    LEFT JOIN users u ON date_trunc('week', u.created_at AT TIME ZONE 'utc') = c GROUP BY c ORDER BY c`;
  const nowMs = Date.now();
  const cohort = cohorts.map((r) => {
    const start = Date.parse(r.week + 'T00:00:00Z');
    return { week: r.week, size: r.size, w1: start + 14 * DAY <= nowMs ? r.w1 : null, w4: start + 35 * DAY <= nowMs ? r.w4 : null };
  });

  const [f] = await q`WITH nu AS (SELECT id FROM users WHERE created_at > now() - make_interval(days => ${days}::int)),
      sd AS (SELECT d.owner_id, d.id FROM decks d WHERE d.deleted_at IS NULL AND (d.general_access = 'link_view' OR EXISTS (SELECT 1 FROM deck_members m WHERE m.deck_id = d.id)))
    SELECT (SELECT count(*) FROM nu)::int AS signed,
      (SELECT count(*) FROM nu WHERE EXISTS (SELECT 1 FROM decks d WHERE d.owner_id = nu.id))::int AS made,
      (SELECT count(*) FROM nu WHERE EXISTS (SELECT 1 FROM sd WHERE sd.owner_id = nu.id))::int AS shared,
      (SELECT count(*) FROM nu WHERE EXISTS (SELECT 1 FROM sd WHERE sd.owner_id = nu.id AND EXISTS (SELECT 1 FROM visits v WHERE v.deck_id = sd.id)))::int AS viewed`;

  const [pro] = await q`SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at > now() - make_interval(days => ${days}::int))::int AS fresh FROM pro_waitlist`;
  const proWeek = await q`SELECT to_char(w, 'YYYY-MM-DD') AS week, count(p.user_id)::int AS n
    FROM generate_series(date_trunc('week', now() AT TIME ZONE 'utc') - make_interval(weeks => ${W - 1}::int), date_trunc('week', now() AT TIME ZONE 'utc'), interval '1 week') w
    LEFT JOIN pro_waitlist p ON date_trunc('week', p.created_at AT TIME ZONE 'utc') = w GROUP BY w ORDER BY w`;

  return {
    days, generatedAt: new Date().toISOString(),
    people: { total: tot.people, new: tot.fresh, suspended: tot.suspended, signupsByWeek: signups, methods: methods.map((m) => ({ method: m.method, n: m.n })), methodsSince: evFirst?.at ? new Date(evFirst.at).toISOString() : null },
    creators: { week: act.w, month: act.m, byWeek: creatorsWeek, byMonth: creatorsMonth, trackedSince: actFirst?.day ? dayStr(actFirst.day) : null },
    decks: { created: made.n, blank: src.blank, pdfImport: src.pdf_import, duplicate: src.duplicate, notRecorded: Math.max(0, made.n - known), shared: shared.shared, sharedViewed: shared.viewed },
    visits: { total: vis.n, viewers: vis.viewers, medianMs: Math.round(vis.median_ms), byWeek: visitsWeek },
    comingBack: { cohorts: cohort },
    dropOff: {
      tried: { measurable: false, reason: 'People can try the editor without signing up, and nothing is recorded about them (no cookies or counters on the landing page or in the local editor), so this step cannot be counted.' },
      steps: [{ id: 'signed', label: 'Signed up', n: f.signed }, { id: 'made', label: 'Made a deck', n: f.made }, { id: 'shared', label: 'Shared it', n: f.shared }, { id: 'viewed', label: 'Someone viewed it', n: f.viewed }],
    },
    pro: { total: pro.total, new: pro.fresh, byWeek: proWeek },
  };
}

export async function effects() {
  const q = await db();
  const [c] = await q`SELECT count(*)::int AS decks, count(*) FILTER (WHERE effects IS NOT NULL)::int AS counted FROM decks WHERE deleted_at IS NULL`;
  const rows = await q`SELECT 't' AS kind, e.key AS name, count(*)::int AS decks, sum(e.value::int)::int AS uses FROM decks d, jsonb_each_text(d.effects->'t') e WHERE d.deleted_at IS NULL AND d.effects IS NOT NULL GROUP BY e.key
    UNION ALL SELECT 'f', e.key, count(*)::int, sum(e.value::int)::int FROM decks d, jsonb_each_text(d.effects->'f') e WHERE d.deleted_at IS NULL AND d.effects IS NOT NULL GROUP BY e.key`;
  const at = (kind, name) => rows.find((r) => r.kind === kind && r.name === name);
  return {
    decks: c.decks, counted: c.counted,
    transitions: EFFECTS.map((id) => ({ id, name: TRANSITION_NAMES[id], pro: PRO_TRANSITIONS.includes(id), decks: at('t', id)?.decks || 0, uses: at('t', id)?.uses || 0 })),
    steps: STEP_KINDS.map((id) => ({ id, name: STEP_NAMES[id], pro: PRO_STEPS.includes(id), decks: at('f', id)?.decks || 0, uses: at('f', id)?.uses || 0 })),
  };
}

export async function eventCounts(daysIn) {
  const days = rangeOf(daysIn), q = await db();
  const rows = await q`SELECT name, count(*)::int AS n, count(DISTINCT user_id)::int AS people FROM product_events WHERE at > now() - make_interval(days => ${days}::int) GROUP BY name ORDER BY 2 DESC, 1`;
  return { days, events: rows.map((r) => ({ name: r.name, n: r.n, people: r.people })) };
}

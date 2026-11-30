/* The admin dashboard's System page: how the service itself is doing. Emails sent (email_log), the scheduled jobs (cron_runs), the database's size and its main
   tables, how busy the rate limits were, and recent server errors (error_log). Nothing here holds a person's address, a request body or a token. */
import { db } from './db.js';

const iso = (d) => (d ? new Date(d).toISOString() : null);

export async function system() {
  const q = await db();
  const out = {};
  const mails = await q`SELECT e.id, e.sent_at, e.kind, e.status, e.provider_id, u.name, u.email FROM email_log e LEFT JOIN users u ON u.id = e.to_user_id ORDER BY e.id DESC LIMIT 50`;
  const mailCounts = await q`SELECT kind, status, count(*) FILTER (WHERE sent_at > now() - interval '7 days')::int AS d7, count(*) FILTER (WHERE sent_at > now() - interval '30 days')::int AS d30 FROM email_log WHERE sent_at > now() - interval '30 days' GROUP BY kind, status ORDER BY kind, status`;
  out.email = {
    counts: mailCounts.map((r) => ({ kind: r.kind, status: r.status, last7: r.d7, last30: r.d30 })),
    recent: mails.map((r) => ({ id: Number(r.id), at: iso(r.sent_at), kind: r.kind, status: r.status, providerId: r.provider_id || null, to: r.email ? { name: r.name || '', email: r.email } : null })),
  };
  const last = await q`SELECT DISTINCT ON (job) job, started_at, duration_ms, ok, counts FROM cron_runs ORDER BY job, started_at DESC`;
  const runs = await q`SELECT id, job, started_at, duration_ms, ok, counts FROM cron_runs ORDER BY started_at DESC LIMIT 20`;
  const cron = (r) => ({ job: r.job, at: iso(r.started_at), ms: r.duration_ms, ok: r.ok, counts: r.counts || {} });
  out.cron = { last: last.map(cron), recent: runs.map(cron) };
  let size = null;
  try { size = Number((await q`SELECT pg_database_size(current_database()) AS b`)[0].b); } catch { size = null; }
  const tables = await q`SELECT 'users' AS t, count(*)::bigint AS n FROM users UNION ALL SELECT 'sessions', count(*) FROM sessions UNION ALL SELECT 'decks', count(*) FROM decks
    UNION ALL SELECT 'deck_updates', count(*) FROM deck_updates UNION ALL SELECT 'deck_snapshots', count(*) FROM deck_snapshots UNION ALL SELECT 'deck_members', count(*) FROM deck_members
    UNION ALL SELECT 'deck_links', count(*) FROM deck_links UNION ALL SELECT 'visits', count(*) FROM visits UNION ALL SELECT 'visit_slides', count(*) FROM visit_slides
    UNION ALL SELECT 'product_events', count(*) FROM product_events UNION ALL SELECT 'audit_log', count(*) FROM audit_log UNION ALL SELECT 'activity_days', count(*) FROM activity_days
    UNION ALL SELECT 'email_log', count(*) FROM email_log UNION ALL SELECT 'error_log', count(*) FROM error_log UNION ALL SELECT 'cron_runs', count(*) FROM cron_runs
    UNION ALL SELECT 'pro_waitlist', count(*) FROM pro_waitlist UNION ALL SELECT 'allowed_emails', count(*) FROM allowed_emails UNION ALL SELECT 'rate_limits', count(*) FROM rate_limits
    UNION ALL SELECT 'admin_access_reasons', count(*) FROM admin_access_reasons`;
  out.database = { bytes: size, tables: tables.map((r) => ({ name: r.t, rows: Number(r.n) })) };
  const buckets = await q`SELECT bucket, sum(n)::int AS uses, sum(GREATEST(n - COALESCE(lim, n), 0))::int AS blocked, count(*)::int AS counters, max(n)::int AS busiest
    FROM rate_limits WHERE at > now() - interval '24 hours' AND bucket IS NOT NULL GROUP BY bucket ORDER BY blocked DESC, uses DESC LIMIT 15`;
  const signin = await q`SELECT COALESCE(details->>'kind', 'other') AS kind, count(*)::int AS n FROM audit_log WHERE action = 'auth.signin_limited' AND at > now() - interval '24 hours' GROUP BY 1 ORDER BY 2 DESC`;
  out.limits = { buckets: buckets.map((r) => ({ name: r.bucket, uses: r.uses, blocked: r.blocked, counters: r.counters, busiest: r.busiest })), signinRefused: signin.map((r) => ({ kind: r.kind, n: r.n })) };
  const errs = await q`SELECT id, at, route, status, class, message FROM error_log ORDER BY id DESC LIMIT 50`;
  const byRoute = await q`SELECT route, count(*)::int AS n FROM error_log WHERE at > now() - interval '24 hours' GROUP BY route ORDER BY 2 DESC`;
  out.errors = { last24h: byRoute.map((r) => ({ route: r.route, n: r.n })), recent: errs.map((r) => ({ id: Number(r.id), at: iso(r.at), route: r.route, status: r.status, class: r.class, message: r.message })) };
  return out;
}

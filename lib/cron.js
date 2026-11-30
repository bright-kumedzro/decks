/* The scheduled jobs (api/cleanup.js, api/digest.js) leave one row each time in cron_runs: when it started, how long it took, whether it worked and its
   counts (numbers only: whatever the job returned that is a number), for the admin dashboard's System page. Kept 90 days. Never throws. */
import { db } from './db.js';

export async function recordCron(job, fn) {
  const t0 = Date.now(), started = new Date(t0);
  let ok = true, out = null, error = null;
  try { out = await fn(); } catch (e) { ok = false; error = e; }
  try {
    const counts = {};
    for (const [k, v] of Object.entries(out || {})) if (typeof v === 'number' && Number.isFinite(v)) counts[String(k).slice(0, 30)] = v; else if (typeof v === 'boolean') counts[String(k).slice(0, 30)] = v ? 1 : 0;
    const q = await db();
    await q`INSERT INTO cron_runs (job, started_at, duration_ms, ok, counts) VALUES (${job}, ${started.toISOString()}::timestamptz, ${Date.now() - t0}, ${ok}, ${JSON.stringify(counts)}::jsonb)`;
  } catch { /* the job's own result matters more than its record */ }
  if (!ok) throw error;
  return out;
}

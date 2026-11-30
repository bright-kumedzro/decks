/* The daily summary of views, started by the schedules in vercel.json (path schedules: Vercel sends `Authorization: Bearer $CRON_SECRET`).
   Without CRON_SECRET (16+ characters) set, this refuses everything. See lib/digest.js (idempotent, bounded, safe to run twice). */
import { json, safeEq } from '../lib/http.js';
import { runDigests } from '../lib/digest.js';
import { recordCron } from '../lib/cron.js';
import { logError } from '../lib/errlog.js';

export default async function handler(req, res) {
  const key = process.env.CRON_SECRET;
  if (!key || key.length < 16) return json(res, 503, { error: 'unavailable' });
  if (!safeEq(req.headers.authorization || '', `Bearer ${key}`)) return json(res, 401, { error: 'unauthorized' });
  try { return json(res, 200, { ok: true, ...(await recordCron('digest', () => runDigests())) }); }
  catch (e) { console.error('digest run error', e?.code || e?.message); logError('digest', 502, e); return json(res, 502, { error: 'unavailable' }); }
}

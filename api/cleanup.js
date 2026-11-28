/* Daily housekeeping, started by the schedule in vercel.json (a path schedule: Vercel sends `Authorization: Bearer $CRON_SECRET`).
   Without CRON_SECRET (16+ characters) set, this refuses everything. */
import { getStore } from '../lib/blob.js';
import { cleanupOrphans } from '../lib/cleanup.js';
import { json, safeEq } from '../lib/http.js';

export default async function handler(req, res) {
  const key = process.env.CRON_SECRET;
  if (!key || key.length < 16) return json(res, 503, { error: 'unavailable' });
  if (!safeEq(req.headers.authorization || '', `Bearer ${key}`)) return json(res, 401, { error: 'unauthorized' });
  try { return json(res, 200, { ok: true, ...(await cleanupOrphans(getStore())) }); }
  catch (e) { console.error('cleanup error', e?.message); return json(res, 502, { error: 'unavailable' }); }
}

/* Server errors for the admin dashboard (System > Recent errors): table error_log, written from the top-level catch of each API handler.
   What is stored: the route (a fixed word chosen by the handler), the status, the error's class and a short message with anything that looks
   like an email address or a token removed. Never a request body, a header, a cookie, a URL or a person. Never throws, never waits for the
   caller; kept 30 days (lib/cleanup.js). */
import { waitUntil } from '@vercel/functions';
import { db } from './db.js';

export const scrub = (m) => String(m ?? '')
  .replace(/[^\s@'"()<>]{1,64}@[^\s@'"()<>]{1,255}/g, '[email]')
  .replace(/[A-Za-z0-9_\-+/=.]{24,}/g, '[token]')
  .replace(/[\u0000-\u001f\u007f]+/g, ' ')
  .slice(0, 200);
const ROUTE = /^[a-z_-]{1,30}$/;

export function logError(route, status, err) {
  try {
    if (!ROUTE.test(route)) return Promise.resolve();
    const cls = String(err?.name && err.name !== 'Error' ? err.name : err?.code || err?.constructor?.name || 'Error').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 60);
    const msg = scrub(err?.message);
    const run = (async () => {
      const q = await db();
      await q`INSERT INTO error_log (route, status, class, message) VALUES (${route}, ${Number(status) || 500}, ${cls}, ${msg})`;
    })().catch(() => {});
    try { waitUntil(run); } catch { /* no Vercel runtime (tests, dev) */ }
    return run;
  } catch { return Promise.resolve(); }
}

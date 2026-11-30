/* GET /api/auth/google/callback: where Google sends the browser back to. See lib/google.js. */
import { clientIp } from '../../../lib/http.js';
import { limit } from '../../../lib/limits.js';
import { googleConfigured, googleCallback } from '../../../lib/google.js';
import { authPage } from '../../../lib/pages.js';
import { missingConfig } from '../[action].js';
import { logError } from '../../../lib/errlog.js';

const unavailable = (res, status) => authPage(res, status, { title: 'Sign-in is unavailable', message: 'Please try again in a little while.', art: 'offline', actions: [{ href: '/', label: 'Back to Decks', primary: true }] });

export default async function handler(req, res) {
  try {
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end(); }
    if (!googleConfigured()) { res.setHeader('Cache-Control', 'no-store'); return res.status(404).end(); }   // says nothing about what is missing
    if (missingConfig().length) return unavailable(res, 503);
    if (!(await limit('gc:' + clientIp(req), 60, 3600_000))) { res.setHeader('Retry-After', '600'); return authPage(res, 429, { title: 'Slow down', message: 'Too many sign-in attempts from here. Wait a little and try again.', actions: [{ href: '/', label: 'Back to Decks', primary: true }] }); }
    return await googleCallback(req, res);
  } catch (e) {
    console.error('google callback error', e?.code || e?.name || 'unknown');
    logError('google', 502, e);
    if (!res.headersSent) return unavailable(res, 502);
  }
}

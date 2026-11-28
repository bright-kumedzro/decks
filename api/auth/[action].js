/* Owner sign-in by email link. me: GET. request: POST {email, deck?}. verify: POST {token} (GET only forwards to the /signin page,
   because mail scanners prefetch links). logout: POST (revokes every session issued so far).
   Responses never reveal whether an email is allowed, how long it took, or which settings are missing. */
import { waitUntil } from '@vercel/functions';
import { APP_URL, json, readBody, sameOrigin, rate, clientIp, goodSecret } from '../../lib/http.js';
import { sendMail, mailConfigured } from '../../lib/mail.js';
import { signInEmail, cleanDeckTitle } from '../../lib/emails.js';
import { getStore, blobConfigured } from '../../lib/blob.js';
import { allowed, normEmail, limitKey, validEmail, loginToken, readLogin, sessionCookie, clearCookie, getOwner, currentOwner, revokeSessions, signupOpen, ownerList, TOKEN_MINUTES } from '../../lib/auth.js';

/* Names of what is missing: for the server log only. Clients get `configured: false` and nothing more. */
export function missingConfig() {
  const m = [];
  if (!blobConfigured()) m.push('BLOB_STORE_ID or BLOB_READ_WRITE_TOKEN');
  if (!goodSecret(process.env.SESSION_SECRET)) m.push('SESSION_SECRET');
  if (process.env.OWNER_KEY && !goodSecret(process.env.OWNER_KEY)) m.push('OWNER_KEY');
  if (!mailConfigured()) m.push('RESEND_API_KEY');
  if (!signupOpen() && !ownerList().length) m.push('ALLOWED_OWNERS');
  return m;
}
let warned = '';
const logMissing = (m) => { const k = m.join(','); if (k !== warned) { warned = k; console.error('config missing:', k); } };

export default async function handler(req, res) {
  const action = req.query?.action || new URL(req.url, 'http://x').pathname.split('/').pop();
  try {
    if (action === 'me') return await me(req, res);
    if (action === 'request') return await request(req, res);
    if (action === 'verify') return await verify(req, res);
    if (action === 'logout') return await logout(req, res);
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('auth error', e?.code || e?.message || 'unknown');   // no emails or tokens in logs
    return json(res, e?.code === 'NO_SECRET' || e?.code === 'NO_BLOB' ? 503 : 502, { error: 'unavailable' });
  }
}

async function me(req, res) {
  const missing = missingConfig();
  if (missing.length) { logMissing(missing); return json(res, 200, { configured: false, email: null }); }
  const owner = await currentOwner(req);
  return json(res, 200, { configured: true, email: owner?.email || null });
}

async function request(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  const missing = missingConfig();
  if (missing.length) { logMissing(missing); return json(res, 503, { error: 'unavailable', configured: false }); }
  const body = readBody(req, 1000);
  const email = normEmail(body?.email);
  const deck = cleanDeckTitle(body?.deck);   // optional: only names what is being published in the email; same work whether or not it is given
  if (!validEmail(email)) return json(res, 400, { error: 'email' });
  // limits count every attempt, allowed or not, so the answer never depends on who is on the list
  if (!rate('e:' + limitKey(email), 5, 3600_000) || !rate('i:' + clientIp(req), 20, 3600_000)) return json(res, 429, { error: 'slow down' });
  // the same work for everyone; only the mail is conditional, and it is sent after the response so timing tells nothing
  const { token } = loginToken(email);
  const ok = allowed(email);
  const link = `${APP_URL()}/signin?token=${token}`;   // a page, not the API: opening it consumes nothing
  const work = (async () => {
    if (!ok) return;
    try { await sendMail({ to: email, ...signInEmail({ link, minutes: TOKEN_MINUTES, deck }) }); } catch (e) { console.error('mail error', e?.message); }
  })();
  waitUntil(work);
  json(res, 200, { ok: true });
  await work;   // locally (no Vercel runtime) this keeps the work attached to the request; the response is already sent
}

async function verify(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method === 'GET') {
    const t = String(req.query?.token || '');
    res.setHeader('Location', /^[A-Za-z0-9_.-]{20,600}$/.test(t) ? `/signin?token=${t}` : '/?error=link');
    return res.status(302).end();
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  if (missingConfig().length) return json(res, 503, { error: 'unavailable', configured: false });
  const p = readLogin(String(readBody(req, 700)?.token || ''));
  if (!p || !allowed(p.e) || !/^[A-Za-z0-9_-]{8,40}$/.test(p.n || '')) return json(res, 400, { error: 'link' });
  // single use: the first request to write the marker wins
  const first = await getStore().putNew(`auth/used/${p.n}`, '1', { contentType: 'text/plain' });
  if (!first) return json(res, 400, { error: 'link' });
  res.setHeader('Set-Cookie', sessionCookie(p.e));
  return json(res, 200, { ok: true, to: '/' });
}

async function logout(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  res.setHeader('Set-Cookie', clearCookie());
  const owner = getOwner(req);
  if (owner) {
    try { await revokeSessions(owner); } catch (e) { console.error('revoke error', e?.message); return json(res, 502, { error: 'unavailable' }); }
  }
  return json(res, 200, { ok: true });
}

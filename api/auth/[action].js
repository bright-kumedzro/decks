/* Sign-in by emailed link or 6-digit code.
     me:      GET                      { configured, email, owner }
     request: POST {email}             emails a code and a link (the answer never depends on who is allowed); sets the pre-auth cookie
     code:    POST {email, code}       sign in with the code (5 attempts, 10 minutes; only from the browser that asked: pre-auth cookie)
     verify:  POST {token}             sign in with the link (GET only forwards to /signin: mail scanners prefetch links)
     logout:  POST {everywhere?}       revokes this session (or every session)
     name:    POST {name, source?}      saves the signed-in person's display name (10 changes a day); { ok, name } or 400 { error: 'name', reason }
     account / prefs / sessions / export / delete: Account settings (lib/accountroutes.js)
     google:  GET ?next=               starts Continue with Google (the return is api/auth/google/callback.js); 404 until GOOGLE_CLIENT_ID and _SECRET are set
   Responses never reveal whether an email is allowed, how long it took, or which settings are missing. */
import { waitUntil } from '@vercel/functions';
import { APP_URL, json, readBody, sameOrigin, clientIp, goodSecret } from '../../lib/http.js';
import { sendMail, mailConfigured } from '../../lib/mail.js';
import { signInEmail } from '../../lib/emails.js';
import { privateConfigured } from '../../lib/blob.js';
import { dbConfigured, db } from '../../lib/db.js';
import { tell } from '../../lib/pubsub.js';
import { limit, peek } from '../../lib/limits.js';
import { beginSession } from '../../lib/signin.js';
import { audit } from '../../lib/audit.js';
import * as A from '../../lib/accountroutes.js';
import { isAdmin } from '../../lib/admin.js';
import { logError } from '../../lib/errlog.js';
import { googleConfigured, googleStart } from '../../lib/google.js';
import { saveName, nameStep, guessName, NAME_CHANGES_PER_DAY } from '../../lib/names.js';
import { cleanName } from '../../public/js/doc/name.js';
import { nameFor } from '../../public/js/doc/people.js';
const DAY = 86400_000;
import { normEmail, limitKey, validEmail, canSignIn, startLogin, redeemLink, redeemCode, clearCookie, currentUser, revokeSession, newNonce, preCookie, readPre, signupOpen, ownerList, TOKEN_MINUTES } from '../../lib/auth.js';

/* Names of what is missing: for the server log only. Clients get `configured: false` and nothing more. */
export function missingConfig() {
  const m = [];
  if (!dbConfigured()) m.push('DATABASE_URL');
  if (!privateConfigured()) m.push('PRIVATE_BLOB_STORE_ID');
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
    if (action === 'code') return await code(req, res);
    if (action === 'verify') return await verify(req, res);
    if (action === 'logout') return await logout(req, res);
    if (action === 'google') return await google(req, res);
    if (action === 'name') return await name(req, res);
    if (action === 'account') return await A.account(req, res);
    if (action === 'prefs') return await A.prefs(req, res);
    if (action === 'sessions') return await A.sessions(req, res);
    if (action === 'export') return await A.exportData(req, res);
    if (action === 'delete') return await A.deleteMe(req, res);
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('auth error', e?.code || e?.message || 'unknown');   // no emails, codes or tokens in logs
    logError('auth', 502, e);
    return json(res, ['NO_SECRET', 'NO_DB', 'NO_BLOB'].includes(e?.code) ? 503 : 502, { error: 'unavailable' });
  }
}

async function me(req, res) {
  const missing = missingConfig();
  if (missing.length) { logMissing(missing); return json(res, 200, { configured: false, email: null }); }
  const u = await currentUser(req);
  // `name`: what others see (the chosen name, else the guess from the address); `nameSet`: the person has confirmed one; `nameStep`: 'required' | 'offer' | null (lib/names.js)
  return json(res, 200, { configured: true, email: u?.email || null, owner: !!u?.owner, admin: isAdmin(u), google: googleConfigured(), ...(u ? { name: nameFor(u.email, u.name), nameSet: !!u.nameSetAt, nameStep: nameStep(u), guess: guessName(u.email) } : {}) });
}

async function request(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  const missing = missingConfig();
  if (missing.length) { logMissing(missing); return json(res, 503, { error: 'unavailable', configured: false }); }
  const body = readBody(req, 1000);
  const email = normEmail(body?.email);
  // nothing else from the request goes into the email: a stranger types the address, so the mail is the same generic text for everyone
  if (!validEmail(email)) return json(res, 400, { error: 'email' });
  // limits count every attempt, allowed or not, so the answer never depends on who is on the list
  // (the pair limit stops one address from using up an address's whole budget; it is lower than the per-address one on purpose)
  if (!(await limit('e:' + limitKey(email), 10, 3600_000)) || !(await limit('ep:' + clientIp(req) + '|' + limitKey(email), 3, 3600_000)) || !(await limit('i:' + clientIp(req), 20, 3600_000))) { audit(req, { action: 'auth.signin_limited', details: { kind: 'email_request' }, user: null }); return json(res, 429, { error: 'slow down' }); }
  // the same work for everyone; only the mail is conditional, and it is sent after the response so timing tells nothing.
  // The code is bound to this browser: a cookie nonce, whose hash is stored with the row.
  const nonce = newNonce();
  const { token, code } = await startLogin(email, nonce);
  res.setHeader('Set-Cookie', preCookie(nonce));
  const ok = await canSignIn(email);
  const link = `${APP_URL()}/signin?token=${token}`;   // a page, not the API: opening it consumes nothing
  const work = (async () => {
    if (!ok) return;
    try { await sendMail({ to: email, kind: 'sign_in', ...signInEmail({ link, code, minutes: TOKEN_MINUTES }) }); } catch (e) { console.error('mail error', e?.message); }
  })();
  waitUntil(work);
  json(res, 200, { ok: true });
  await work;   // locally (no Vercel runtime) this keeps the work attached to the request; the response is already sent
}

async function finish(req, res, email) {
  let s;
  try { s = await beginSession(req, email); }
  catch (e) { if (e?.code === 'SUSPENDED') return json(res, 403, { error: 'suspended' }); throw e; }   // proved by the code or the link: only now is it said
  res.setHeader('Set-Cookie', s.cookie);
  return json(res, 200, { ok: true, email });
}

async function code(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  if (missingConfig().length) return json(res, 503, { error: 'unavailable', configured: false });
  const b = readBody(req, 500);
  const email = normEmail(b?.email), c = typeof b?.code === 'string' ? b.code.replace(/\s+/g, '') : '';
  if (!validEmail(email) || !/^\d{6}$/.test(c)) return json(res, 400, { error: 'code' });
  if (!(await limit('ce:' + limitKey(email), 30, 3600_000)) || !(await limit('ci:' + clientIp(req), 60, 3600_000))) { audit(req, { action: 'auth.signin_limited', details: { kind: 'code' }, user: null }); return json(res, 429, { error: 'slow down' }); }
  // a daily cap on failed codes per address, counted only for real attempts (a row of this browser), so strangers cannot use it up
  if (!(await peek('cf:' + limitKey(email), 40, DAY))) { audit(req, { action: 'auth.signin_limited', details: { kind: 'code_daily' }, user: null }); return json(res, 429, { error: 'slow down' }); }
  const r = await redeemCode(email, c, readPre(req));
  if (!r.email) { if (r.counted) await limit('cf:' + limitKey(email), 40, DAY); return json(res, 400, { error: 'code' }); }
  return finish(req, res, r.email);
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
  if (!(await limit('vi:' + clientIp(req), 60, 3600_000))) { audit(req, { action: 'auth.signin_limited', details: { kind: 'link' }, user: null }); return json(res, 429, { error: 'slow down' }); }
  const who = await redeemLink(String(readBody(req, 700)?.token || ''));   // single use: the first request to flip used_at wins
  if (!who) return json(res, 400, { error: 'link' });
  return finish(req, res, who);
}

async function name(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  if (missingConfig().length) return json(res, 503, { error: 'unavailable' });
  const u = await currentUser(req);
  if (!u) return json(res, 401, { error: 'Sign in to continue.' });
  if (!(await limit('nma:' + u.id, 30, 3600_000))) return json(res, 429, { error: 'Too many tries. Wait a little and try again.' });   // attempts of any kind, valid or not
  const b = readBody(req, 1000);
  const v = cleanName(b?.name);
  if (!v.ok) return json(res, 400, { error: 'name', reason: v.reason });   // a typo does not use up the day's changes
  if (!(await limit('nm:' + u.id, NAME_CHANGES_PER_DAY, DAY))) return json(res, 429, { error: 'You changed your name a lot today. Try again tomorrow.' });
  const r = await saveName(u.id, b?.name, b?.source, { req });
  if (!r.ok) return json(res, 400, { error: 'name', reason: r.reason });
  // live editors in the decks this account has a stream on pick the new name up now, not at their next check
  try {
    const q = await db();
    for (const x of await q`SELECT DISTINCT deck_id FROM stream_conns WHERE user_id = ${u.id}::uuid AND expires_at > now() LIMIT 20`) await tell(x.deck_id, { t: 'a' });
  } catch (e) { console.error('name notify error', e?.message); }
  return json(res, 200, { ok: true, name: r.name });
}

async function logout(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  res.setHeader('Set-Cookie', clearCookie());
  res.setHeader('Clear-Site-Data', '"cache", "storage"');   // nothing of the account stays readable in this browser (HTTP cache, IndexedDB, localStorage)
  const u = await currentUser(req);
  if (u) {
    const everywhere = readBody(req, 100)?.everywhere === true;
    await revokeSession(u, everywhere);
    audit(req, { action: everywhere ? 'auth.signout_all' : 'auth.signout', targetKind: 'user', targetId: u.id, user: u });
    // live streams of this account notice at once, not at their next periodic check: tell every deck it has a stream on to re-check access
    try {
      const q = await db();
      for (const r of await q`SELECT DISTINCT deck_id FROM stream_conns WHERE user_id = ${u.id}::uuid AND expires_at > now() LIMIT 20`) await tell(r.deck_id, { t: 'a' });
    } catch (e) { console.error('logout notify error', e?.message); }
  }
  return json(res, 200, { ok: true });
}

async function google(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'method' });
  if (!googleConfigured()) return json(res, 404, { error: 'not found' });   // nothing says which setting is missing
  if (missingConfig().length) return json(res, 503, { error: 'unavailable' });
  if (!(await limit('gs:' + clientIp(req), 30, 3600_000))) { audit(req, { action: 'auth.signin_limited', details: { kind: 'google' }, user: null }); return json(res, 429, { error: 'slow down' }); }
  return googleStart(req, res);
}

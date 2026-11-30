/* Continue with Google: OpenID Connect, authorization code flow with PKCE (S256). No library: node:crypto and fetch.
   Start (GET /api/auth/google?next=): a random state, PKCE verifier and nonce go into ONE short-lived signed cookie
   (__Host-decks_goog: HttpOnly, Secure, SameSite=Lax, 10 minutes, Path=/), and the browser goes to Google.
   Return (GET /api/auth/google/callback): the state in the URL must equal the one in the cookie, which is cleared in every case;
   the state is then spent in the database (a replayed return finds it used). The code is exchanged server to server, and the ID
   token is verified: RS256 signature against Google's published keys (cached by kid), iss, aud (our client id), exp and iat
   with a minute of skew, the nonce, and email_verified === true. Only the verified email is used. It must pass canSignIn()
   (allow-list or invite), exactly like the emailed code; everyone else gets one neutral page. Nothing from Google is stored except the display name,
   and only when it passes the same rules as a typed name (public/js/doc/name.js): no tokens, no picture. Scopes: openid email profile (only the name is read from the profile). */
import { createHash, createPublicKey, randomBytes, verify as rsaVerify } from 'node:crypto';
import { APP_URL, sign, verify, safeEq } from './http.js';
import { db } from './db.js';
import { normEmail, validEmail, canSignIn } from './auth.js';
import { beginSession } from './signin.js';
import { authPage } from './pages.js';

export const GOOGLE_COOKIE = '__Host-decks_goog';
export const STATE_MINUTES = 10;
const SKEW = 60_000, MAX_AGE_IAT = 10 * 60_000;
const DEFAULTS = { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', jwks: 'https://www.googleapis.com/oauth2/v3/certs' };
/* the test seam: the endpoints can only be changed by code that imports this function (never from the environment), so no setting
   in production can point sign-in at another server. __setGoogle(null) restores them. */
let endpoints = DEFAULTS;
let keyCache = { keys: new Map(), exp: 0, at: 0 };
export function __setGoogle(o) { endpoints = o ? { ...DEFAULTS, ...o } : DEFAULTS; keyCache = { keys: new Map(), exp: 0, at: 0 }; }

export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const redirectUri = () => `${APP_URL()}/api/auth/google/callback`;
const sha = (s) => createHash('sha256').update(s).digest();

/* a place to return to: only this site's own deck links, never a URL (no open redirect) */
export const NEXT_RE = /^\/(d|e)\/[A-Za-z0-9_-]{16}$/;
export const safeNext = (n) => (typeof n === 'string' && NEXT_RE.test(n) ? n : '');

const cookie = (v, maxAge) => `${GOOGLE_COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${maxAge}`;
const readCookie = (req) => new RegExp(`(?:^|;\\s*)${GOOGLE_COOKIE}=([A-Za-z0-9_.-]{20,600})(?:;|$)`).exec(req.headers?.cookie || '')?.[1] || '';

export function googleStart(req, res) {
  const state = randomBytes(24).toString('base64url'), verifier = randomBytes(32).toString('base64url'), nonce = randomBytes(24).toString('base64url');
  const next = safeNext(String(req.query?.next || ''));
  const jar = sign({ s: state, v: verifier, n: nonce, x: next, exp: Date.now() + STATE_MINUTES * 60_000 }, 'goog');
  const u = new URL(endpoints.auth);
  u.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(), response_type: 'code', scope: 'openid email profile',
    state, nonce, code_challenge: sha(verifier).toString('base64url'), code_challenge_method: 'S256', prompt: 'select_account',
  }).toString();
  res.setHeader('Set-Cookie', cookie(jar, STATE_MINUTES * 60));
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Location', u.toString());
  return res.status(302).end();
}

/* ---- Google's signing keys, cached by kid for as long as Google says (Cache-Control max-age), refreshed at most once a minute when a kid is unknown ---- */
async function loadKeys() {
  const r = await fetch(endpoints.jwks, { signal: AbortSignal.timeout(6000), headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error('jwks ' + r.status);
  const age = Number(/max-age=(\d+)/.exec(r.headers.get('cache-control') || '')?.[1]);
  const body = JSON.parse((await r.text()).slice(0, 100_000));
  const keys = new Map();
  for (const k of Array.isArray(body?.keys) ? body.keys.slice(0, 20) : []) {
    if (k?.kty !== 'RSA' || typeof k.kid !== 'string' || (k.alg && k.alg !== 'RS256') || (k.use && k.use !== 'sig')) continue;
    try { keys.set(k.kid, createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' })); } catch { /* a malformed key is skipped */ }
  }
  keyCache = { keys, exp: Date.now() + Math.min(Math.max(Number.isFinite(age) ? age : 3600, 60), 86400) * 1000, at: Date.now() };
}
async function keyFor(kid) {
  if (Date.now() > keyCache.exp) await loadKeys();
  else if (!keyCache.keys.has(kid) && Date.now() - keyCache.at > 60_000) await loadKeys();
  return keyCache.keys.get(kid) || null;
}

class Bad extends Error { constructor(reason) { super(reason); this.reason = reason; } }
const b64json = (s) => { try { return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); } catch { return null; } };

/* the name Google shows for the account: `name`, else given_name + family_name. Only a string, at most 200 characters; the caller validates it with cleanName() and drops it if it does not pass. Nothing else of the profile is read (no picture, no locale). */
export function googleName(claims) {
  const s = (v) => (typeof v === 'string' ? v.slice(0, 200) : '');
  return s(claims?.name).trim() || [s(claims?.given_name), s(claims?.family_name)].map((x) => x.trim()).filter(Boolean).join(' ');
}

/* Verify an ID token. Returns { email, name } for a good one, throws Bad(reason) otherwise. `now` is for tests. */
export async function verifyIdToken(token, { nonce, clientId = process.env.GOOGLE_CLIENT_ID, now = Date.now() } = {}) {
  if (typeof token !== 'string' || token.length > 6000) throw new Bad('token');
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) throw new Bad('token');
  const head = b64json(parts[0]), claims = b64json(parts[1]);
  if (!head || !claims || head.alg !== 'RS256' || typeof head.kid !== 'string') throw new Bad('alg');   // RS256 only: never "none", never HS256 keyed with a public key
  const key = await keyFor(head.kid);
  if (!key) throw new Bad('kid');
  if (!rsaVerify('sha256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'))) throw new Bad('signature');
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') throw new Bad('iss');
  if (typeof claims.aud !== 'string' || !clientId || claims.aud !== clientId) throw new Bad('aud');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 < now - SKEW) throw new Bad('exp');
  if (typeof claims.iat !== 'number' || claims.iat * 1000 > now + SKEW || claims.iat * 1000 < now - MAX_AGE_IAT - SKEW) throw new Bad('iat');
  if (typeof claims.nonce !== 'string' || !nonce || !safeEq(claims.nonce, nonce)) throw new Bad('nonce');
  if (claims.email_verified !== true) throw new Bad('unverified');
  const email = normEmail(claims.email);
  if (!validEmail(email) || typeof claims.sub !== 'string' || !claims.sub) throw new Bad('email');
  // email_verified only means something for addresses Google itself hosts: for any other domain a personal Google account can be
  // created with that address and "verified" with a link, without owning the mailbox. Accept gmail.com / googlemail.com, or a
  // Workspace account whose hosted domain (hd) is the address's domain.
  const dom = email.slice(email.lastIndexOf('@') + 1);
  if (!(dom === 'gmail.com' || dom === 'googlemail.com' || (typeof claims.hd === 'string' && claims.hd.toLowerCase() === dom))) throw new Bad('foreign');
  return { email, name: googleName(claims) };
}

async function exchange(code, verifier) {
  const r = await fetch(endpoints.token, {
    method: 'POST', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(), client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, code_verifier: verifier }).toString(),
  });
  if (!r.ok) throw new Bad('exchange ' + r.status);
  const j = JSON.parse((await r.text()).slice(0, 20_000));
  if (typeof j?.id_token !== 'string') throw new Bad('no id_token');
  return j.id_token;   // the access token is never read, kept or logged
}

const back = (next) => `/?signin=1${next ? '&next=' + encodeURIComponent(next) : ''}`;
const fail = (res, status, title, message, next, art) => authPage(res, status, { title, message, art, actions: [{ href: back(next), label: 'Sign in by email instead', primary: true }, { href: '/', label: 'Back to Decks' }] });

export async function googleCallback(req, res) {
  res.setHeader('Set-Cookie', cookie('', 0));   // single use: whatever happens below, this cookie is gone
  const q = req.query || {};
  const jar = verify(readCookie(req), 'goog');
  const state = typeof q.state === 'string' ? q.state : '';
  if (!jar || typeof jar.s !== 'string' || !jar.v || !jar.n || !state || !safeEq(state, jar.s)) {
    return fail(res, 400, 'That sign-in did not finish', 'The sign-in window expired, or it was opened in another browser. Start again from here.', '');
  }
  const next = safeNext(jar.x);
  if (typeof q.error === 'string') {   // the person pressed Cancel, or Google refused
    return fail(res, 400, 'Sign-in was cancelled', 'Nothing was changed. You can try Google again, or sign in with a code we email you.', next);
  }
  const code = typeof q.code === 'string' && q.code.length <= 2000 ? q.code : '';
  if (!code) return fail(res, 400, 'That sign-in did not finish', 'Google did not send back what we need. Start again from here.', next);
  // spend the state: a second return carrying the same state (a replay, Back and forward) finds it used
  const sql = await db();
  const [spent] = await sql`INSERT INTO auth_challenges (id, kind, expires_at) VALUES (${createHash('sha256').update('goog|' + jar.s).digest('base64url')}, 'goog', now() + ${STATE_MINUTES + ' minutes'}::interval) ON CONFLICT (id) DO NOTHING RETURNING id`;
  if (!spent) return fail(res, 400, 'That sign-in did not finish', 'This sign-in was already used. Start again from here.', next);
  let email, gname = '';
  try { ({ email, name: gname } = await verifyIdToken(await exchange(code, jar.v), { nonce: jar.n })); }
  catch (e) {
    console.error('google sign-in refused:', e instanceof Bad ? e.reason : (e?.name || 'error'));   // a reason, never a token or an address
    if (e instanceof Bad && e.reason === 'unverified') return fail(res, 403, 'Google has not verified this address', 'Verify the email address on your Google account, or sign in with a code we email you.', next);
    if (e instanceof Bad && e.reason === 'foreign') return fail(res, 403, 'Use an email code for this address', 'Google cannot vouch for this kind of address. Sign in with a code we email you instead.', next);
    return fail(res, 400, 'Google sign-in did not work', 'Something went wrong talking to Google. Try again, or sign in with a code we email you.', next);
  }
  if (!(await canSignIn(email))) {
    // one page for every address that is not on the early-access list and has no invite; it says nothing about which of the two
    return fail(res, 403, 'We could not sign you in', 'This Google account is not set up for Decks yet. Decks is in early access: sign in with the email address you were invited with.', next);
  }
  let s;
  try { s = await beginSession(req, email, 'google', { name: gname }); }
  catch (e) { if (e?.code === 'SUSPENDED') return fail(res, 403, 'This account is unavailable', 'Contact contact@brightkumedzro.com.', next); throw e; }
  res.setHeader('Set-Cookie', [cookie('', 0), s.cookie]);
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Location', `/?signin=done${next ? '&next=' + encodeURIComponent(next) : ''}`);
  return res.status(302).end();
}

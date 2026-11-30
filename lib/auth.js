/* Accounts and sessions (Postgres). Sign-in is by a one-time emailed link OR the 6-digit code from the same email.
   - login_tokens: one row per sign-in email. The link carries a signed token naming the row (id); the code is stored only as an
     HMAC. Both expire in 10 minutes and work once; a code allows 5 wrong attempts. The code is also bound to the browser that asked
     for it (a short-lived pre-auth cookie whose hash is stored with the row), so somebody who triggers an email for your address
     cannot guess at it, or burn its attempts, from elsewhere. Asking for a code never retires another one: only a successful
     sign-in does (retireOthers), so a stranger cannot cancel the code you are about to type.
   - sessions: the cookie holds 32 random bytes, only their SHA-256 is stored. A session can be revoked (logout) and is
     re-checked against the allow list on every request, so removing someone ends their access at once.
   Who may sign in: ALLOWED_OWNERS (or SIGNUP=open), plus anyone holding a deck invite (INVITEES_MAY_SIGN_IN, on unless set to
   "0"). Only allowed addresses may OWN decks. */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { sign, verify, secret } from './http.js';
import { db } from './db.js';

/* __Host- needs Secure + Path=/ + no Domain, so a sibling subdomain cannot plant a session (login CSRF). Chrome also accepts
   it on http://localhost, which is what the dev server and tests use. */
export const COOKIE = '__Host-decks_session';
export const SESSION_DAYS = 30;
export const TOKEN_MINUTES = 10;
export const CODE_ATTEMPTS = 5;
export const PRE_COOKIE = '__Host-decks_pre';

export const normEmail = (e) => (typeof e === 'string' ? e.trim().toLowerCase() : '');
export const validEmail = (e) => e.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(e) && !/[\u0000-\u001f\u007f]/.test(e);
/* the per-email rate-limit key: a+1@x.com, a+2@x.com ... all count against a@x.com */
export const limitKey = (e) => { const [l, d] = normEmail(e).split('@'); return `${(l || '').split('+')[0]}@${d || ''}`; };

export const signupOpen = () => process.env.SIGNUP === 'open';
export const ownerList = () => (process.env.ALLOWED_OWNERS || '').split(',').map(normEmail).filter(Boolean);
/* may this address own decks (and sign in on its own account)? */
export function allowed(email) {
  const e = normEmail(email);
  if (!e) return false;
  if (signupOpen()) return true;
  return ownerList().includes(e);
}
/* the early-access list kept in the database (admin dashboard); ALLOWED_OWNERS above stays a read-only fallback, SIGNUP=open admits everyone */
export async function allowedAny(email) {
  const e = normEmail(email);
  if (!e) return false;
  const q = await db();
  const listed = (await q`SELECT 1 AS x FROM allowed_emails WHERE email = ${e}`).length > 0;   // always asked, so the time never says whether the address is in ALLOWED_OWNERS
  return listed || allowed(e);
}
export async function isSuspended(email) {
  const q = await db();
  return (await q`SELECT 1 AS x FROM users WHERE email = ${normEmail(email)} AND suspended_at IS NOT NULL`).length > 0;
}
export const inviteesMaySignIn = () => process.env.INVITEES_MAY_SIGN_IN !== '0';
export async function hasInvite(email) {
  const q = await db();
  const [r] = await q`SELECT 1 AS x FROM deck_members m JOIN decks d ON d.id = m.deck_id WHERE m.email = ${normEmail(email)} AND d.deleted_at IS NULL LIMIT 1`;
  return !!r;
}
export async function canSignIn(email) {
  const invited = inviteesMaySignIn() ? await hasInvite(email) : false;   // always asked, so the time never says which rule applied
  return invited || (await allowedAny(email));
}

const sha = (s) => createHash('sha256').update(s).digest('hex');
const codeMac = (code, id, email) => createHmac('sha256', secret()).update(`code|${id}|${email}|${code}`).digest('hex');
const safeHex = (a, b) => { const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex'); return x.length === y.length && timingSafeEqual(x, y); };

/* A new sign-in: stores the hashed code (and the hash of the browser's pre-auth nonce), returns the link token and the code.
   Older unused rows stay valid until a sign-in succeeds. The same work happens for every address, allowed or not (the caller
   only decides whether to mail it). */
export async function startLogin(email, nonce) {
  const q = await db();
  const id = randomBytes(12).toString('base64url'), code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await q`INSERT INTO login_tokens (id, email, code_hash, pre_hash, expires_at) VALUES (${id}, ${email}, ${codeMac(code, id, email)}, ${preHash(nonce)}, now() + ${TOKEN_MINUTES + ' minutes'}::interval)`;
  return { id, code, token: sign({ e: email, n: id, exp: Date.now() + TOKEN_MINUTES * 60_000 }, 'login') };
}
/* after a successful sign-in: every other unused code and link for the address is spent */
export async function retireOthers(email) { const q = await db(); await q`UPDATE login_tokens SET used_at = now() WHERE email = ${email} AND used_at IS NULL`; }
export const newNonce = () => randomBytes(16).toString('base64url');
const preHash = (nonce) => (typeof nonce === 'string' && /^[A-Za-z0-9_-]{22}$/.test(nonce) ? sha('pre|' + nonce) : null);
export const preCookie = (nonce) => `${PRE_COOKIE}=${nonce}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${TOKEN_MINUTES * 60}`;
export const readPre = (req) => new RegExp(`(?:^|;\\s*)${PRE_COOKIE}=([A-Za-z0-9_-]{22})(?:;|$)`).exec(req.headers?.cookie || '')?.[1] || '';
export const readLogin = (t) => verify(t, 'login');

/* the link: valid once. Returns the email, or null. */
export async function redeemLink(token) {
  const p = readLogin(token);
  if (!p || !/^[A-Za-z0-9_-]{8,40}$/.test(p.n || '') || typeof p.e !== 'string') return null;
  const q = await db();
  const [r] = await q`UPDATE login_tokens SET used_at = now() WHERE id = ${p.n} AND email = ${p.e} AND used_at IS NULL AND expires_at > now() RETURNING email`;
  return r && (await canSignIn(r.email)) ? r.email : null;
}

/* the code: counts the attempt first (so parallel guesses cannot beat the limit), then compares in constant time. Only a row
   created from THIS browser (the pre-auth nonce) can be tried at all. Unknown addresses, other browsers and spent rows do the
   same work and fail the same way. Returns { email } on success, else { email: null, counted } where `counted` says an attempt
   was really spent on a row of this browser (the daily failure cap counts those, so strangers cannot use it up). */
export async function redeemCode(email, code, nonce) {
  const q = await db();
  const c = /^\d{6}$/.test(code || '') ? code : '000000';
  const [row] = await q`UPDATE login_tokens SET attempts = attempts + 1 WHERE id = (
      SELECT id FROM login_tokens WHERE email = ${email} AND pre_hash = ${preHash(nonce)} AND used_at IS NULL AND expires_at > now() AND attempts < ${CODE_ATTEMPTS} ORDER BY created_at DESC LIMIT 1)
    RETURNING id, code_hash`;
  const good = codeMac(c, row?.id || 'none', email);
  const match = row ? safeHex(good, row.code_hash) && /^\d{6}$/.test(code || '') : (safeHex(good, good) && false);
  if (!match) { await canSignIn(email); return { email: null, counted: !!row }; }
  const [used] = await q`UPDATE login_tokens SET used_at = now() WHERE id = ${row.id} AND used_at IS NULL RETURNING email`;
  return { email: used && (await canSignIn(email)) ? used.email : null, counted: true };
}

/* Sign in an address that proved it: make the account, attach pending invites, start a session. */
export async function startSession(email, meta = {}) {
  const q = await db();
  const [u] = await q`INSERT INTO users (email) VALUES (${email}) ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id, (xmax = 0) AS created, suspended_at`;
  if (u.suspended_at) throw Object.assign(new Error('suspended'), { code: 'SUSPENDED' });   // whatever method proved the address: no session for a suspended account
  await q`UPDATE deck_members SET user_id = ${u.id} WHERE email = ${email} AND user_id IS NULL`;
  const raw = randomBytes(32).toString('base64url');
  await q`INSERT INTO sessions (token_hash, user_id, expires_at, device, country, last_seen_at) VALUES (${sha(raw)}, ${u.id}, now() + ${SESSION_DAYS + ' days'}::interval, ${meta.device || null}, ${meta.country || null}, now())`;
  return { userId: u.id, created: !!u.created, cookie: `${COOKIE}=${raw}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${SESSION_DAYS * 86400}` };
}
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`;

const rawSession = (req) => new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(req.headers?.cookie || '')?.[1] || null;

/* The signed-in user { id, email, name, nameSetAt, joinedAt, sid, owner } from the cookie, or null (no cookie, unknown, expired, revoked, or revoked). `owner` says whether they may own decks (the allow-list); a verified session stays valid without it. One query. */
export async function currentUser(req) {
  const raw = rawSession(req);
  if (!raw) return null;
  const q = await db();
  const sid = sha(raw);
  const [r] = await q`SELECT u.id, u.email, u.name, u.name_set_at, u.created_at AS joined_at, s.created_at, s.last_seen_at, EXISTS (SELECT 1 FROM allowed_emails a WHERE a.email = u.email) AS listed FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ${sid} AND s.revoked_at IS NULL AND s.expires_at > now() AND u.suspended_at IS NULL`;
  if (!r) return null;
  // last active, for the Devices list: written at most every 10 minutes (one cheap UPDATE, only when stale), so a busy tab is not a write per request
  if (!r.last_seen_at || Date.now() - new Date(r.last_seen_at).getTime() > SEEN_MINUTES * 60_000) { await q`UPDATE sessions SET last_seen_at = now() WHERE token_hash = ${sid}`.catch(() => {}); await q`INSERT INTO activity_days (user_id, day, kind) VALUES (${r.id}, (now() AT TIME ZONE 'utc')::date, 'seen') ON CONFLICT DO NOTHING`.catch(() => {}); }
  // The early-access allow-list gates STARTING a sign-in and the owner's powers (`owner`), never the validity of a session that was already
  // verified by an emailed code: an account that lost its last invite (or was de-listed) stays signed in, just without access to anything.
  // `invited`: a de-listed owner keeps edit on their own decks only while somebody's invite still lets them sign in (see access()).
  const owner = allowed(r.email) || !!r.listed;
  const invited = !owner && inviteesMaySignIn() ? await hasInvite(r.email) : false;
  return { id: r.id, email: r.email, name: r.name || null, nameSetAt: r.name_set_at ? new Date(r.name_set_at).getTime() : null, joinedAt: new Date(r.joined_at).getTime(), sid, owner, invited, createdAt: new Date(r.created_at).getTime() };
}

/* is the session itself still good (not revoked, not expired)? Distinguishes "signed out" from "the account lost its access" (an invitee whose last invite was removed can no longer sign in, but the session row is intact). */
export async function sessionAlive(req) {
  const raw = rawSession(req); if (!raw) return false;
  const q = await db();
  const [r] = await q`SELECT 1 AS x FROM sessions WHERE token_hash = ${sha(raw)} AND revoked_at IS NULL AND expires_at > now()`;
  return !!r;
}

export async function revokeSession(user, everywhere = false) {
  const q = await db();
  if (everywhere) await q`UPDATE sessions SET revoked_at = now() WHERE user_id = ${user.id} AND revoked_at IS NULL`;
  else await q`UPDATE sessions SET revoked_at = now() WHERE token_hash = ${user.sid} AND revoked_at IS NULL`;
}
/* a session this young proves the person has just signed in (code, link, Google or passkey): needed to add a passkey */
export const FRESH_MINUTES = 10;
export const SEEN_MINUTES = 10;
export const isFresh = (user) => !!user && Date.now() - user.createdAt < FRESH_MINUTES * 60_000;
/* every session of the account except the one asking */
export async function revokeOthers(user) { const q = await db(); await q`UPDATE sessions SET revoked_at = now() WHERE user_id = ${user.id} AND token_hash <> ${user.sid} AND revoked_at IS NULL`; }
export async function revokeRaw(req) {
  const raw = rawSession(req); if (!raw) return;
  const q = await db(); await q`UPDATE sessions SET revoked_at = now() WHERE token_hash = ${sha(raw)} AND revoked_at IS NULL`;
}

/* ---- the Devices list (Account settings) ----
   A session is shown by the first 24 hex characters of its stored SHA-256 (96 bits: enough to tell sessions of one account apart, useless
   for anything else; the cookie value itself is never stored or shown). Every query is scoped to the signed-in user. */
const SID = /^[0-9a-f]{24}$/;
export async function listSessions(user) {
  const q = await db();
  return (await q`SELECT left(token_hash, 24) AS id, token_hash = ${user.sid} AS current, device, country, created_at, COALESCE(last_seen_at, created_at) AS last_seen_at
    FROM sessions WHERE user_id = ${user.id} AND revoked_at IS NULL AND expires_at > now() ORDER BY (token_hash = ${user.sid}) DESC, COALESCE(last_seen_at, created_at) DESC LIMIT 50`)
    .map((r) => ({ id: r.id, current: !!r.current, device: r.device || 'Unknown device', country: r.country || null, created: new Date(r.created_at).toISOString(), lastSeen: new Date(r.last_seen_at).toISOString() }));
}
/* sign one OTHER session of this account out. false when there is no such session of theirs (or it is the one asking). */
export async function revokeSessionById(user, id) {
  if (typeof id !== 'string' || !SID.test(id)) return false;
  const q = await db();
  return (await q`UPDATE sessions SET revoked_at = now() WHERE user_id = ${user.id} AND left(token_hash, 24) = ${id} AND token_hash <> ${user.sid} AND revoked_at IS NULL RETURNING 1`).length > 0;
}

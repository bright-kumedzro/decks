/* Stateless owner sign-in: signed magic-link tokens (single use, enforced with a marker blob) and signed session cookies.
   No database: the only storage is Vercel Blob. Sign-up fails closed: only ALLOWED_OWNERS (comma separated emails) may sign
   in, and an empty list means nobody, unless SIGNUP=open is set on purpose.
   Logout is real: it writes `auth/revoked/<ownerId>` (the time), and any session issued before that is refused. */
import { randomBytes } from 'node:crypto';
import { sign, verify, ownerId } from './http.js';
import { getStore } from './blob.js';

/* __Host- needs Secure + Path=/ + no Domain, so a sibling subdomain cannot plant a session (login CSRF). Chrome also accepts
   it on http://localhost, which is what the dev server and tests use. */
export const COOKIE = '__Host-decks_session';
export const SESSION_DAYS = 30;
export const TOKEN_MINUTES = 15;

export const normEmail = (e) => (typeof e === 'string' ? e.trim().toLowerCase() : '');
export const validEmail = (e) => e.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(e);
/* the per-email rate-limit key: a+1@x.com, a+2@x.com ... all count against a@x.com */
export const limitKey = (e) => { const [l, d] = normEmail(e).split('@'); return `${(l || '').split('+')[0]}@${d || ''}`; };

export const signupOpen = () => process.env.SIGNUP === 'open';
export const ownerList = () => (process.env.ALLOWED_OWNERS || '').split(',').map(normEmail).filter(Boolean);
export function allowed(email) {
  const e = normEmail(email);
  if (!e) return false;
  if (signupOpen()) return true;
  return ownerList().includes(e);
}

export const loginToken = (email) => {
  const nonce = randomBytes(12).toString('base64url');
  return { nonce, token: sign({ e: email, n: nonce, exp: Date.now() + TOKEN_MINUTES * 60_000 }, 'login') };
};
export const readLogin = (t) => verify(t, 'login');
const sessionValue = (email) => sign({ e: email, iat: Date.now(), exp: Date.now() + SESSION_DAYS * 86400_000 }, 'session');
export const sessionCookie = (email) => `${COOKIE}=${sessionValue(email)}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${SESSION_DAYS * 86400}`;
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`;

const session = (req) => {
  const m = new RegExp(`(?:^|;\s*)${COOKIE}=([A-Za-z0-9_.-]{20,600})`).exec(req.headers.cookie || '');
  const p = m && verify(m[1], 'session');
  return p && typeof p.e === 'string' && typeof p.iat === 'number' && allowed(p.e) ? p : null;
};

/* The signed-in owner ({ email, id, iat }) from the cookie alone, or null. Re-checks the allow list so removing someone ends
   their access at once. `id` is a keyed hash of the email (OWNER_KEY): it can be stored with a deck without exposing the address. */
export function getOwner(req) {
  const p = session(req);
  return p ? { email: p.e, id: ownerId(p.e), iat: p.iat } : null;
}

/* getOwner plus the logout check. Use this wherever the session lets someone read or change anything. */
export async function currentOwner(req) {
  const o = getOwner(req);
  if (!o) return null;
  const raw = await getStore().read(`auth/revoked/${o.id}`, { fresh: true });
  const after = raw ? Number(raw.toString('utf8')) : 0;
  return o.iat > after ? o : null;
}

export async function revokeSessions(owner) {
  await getStore().put(`auth/revoked/${owner.id}`, String(Date.now()), { contentType: 'text/plain', cache: 60 });
}

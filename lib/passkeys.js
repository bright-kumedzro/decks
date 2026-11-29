/* Passkeys: challenges and credentials in Postgres (tables auth_challenges and passkeys), the options the browser is given, and
   the checks around lib/webauthn.js. Challenges are 32 random bytes, stored only as their SHA-256, valid 5 minutes, and consumed by
   one DELETE ... RETURNING, so a challenge works once. A registration challenge is bound to the signed-in user; a sign-in
   challenge is bound to the browser that asked for it (__Host-decks_pk cookie, the hash of its nonce is stored with the row).
   Credentials belong to a user (ON DELETE CASCADE), at most MAX_PASSKEYS each. */
import { createHash, randomBytes } from 'node:crypto';
import { db } from './db.js';
import { b64u, rpId, rpName, ALG_ES256, ALG_RS256 } from './webauthn.js';

export const MAX_PASSKEYS = 10;
export const CHALLENGE_MINUTES = 5;
export const PK_COOKIE = '__Host-decks_pk';
const h = (s) => createHash('sha256').update(s).digest('base64url');

export const pkCookie = (nonce) => `${PK_COOKIE}=${nonce}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${CHALLENGE_MINUTES * 60}`;
export const readPk = (req) => new RegExp(`(?:^|;\\s*)${PK_COOKIE}=([A-Za-z0-9_-]{22})(?:;|$)`).exec(req.headers?.cookie || '')?.[1] || '';
export const newPkNonce = () => randomBytes(16).toString('base64url');
const nonceHash = (n) => (typeof n === 'string' && /^[A-Za-z0-9_-]{22}$/.test(n) ? h('pk|' + n) : null);

/* ---- challenges ---- */
export async function newChallenge(kind, { userId = null, nonce = null } = {}) {
  const q = await db(), challenge = randomBytes(32).toString('base64url');
  await q`INSERT INTO auth_challenges (id, kind, user_id, pre_hash, expires_at) VALUES (${h('c|' + challenge)}, ${kind}, ${userId}::uuid, ${nonceHash(nonce)}::text, now() + ${CHALLENGE_MINUTES + ' minutes'}::interval)`;
  return challenge;
}
/* true once, only for the user (registration) or browser (sign-in) it was issued to, and only before it expires */
export async function spendChallenge(challenge, kind, { userId = null, nonce = null } = {}) {
  if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return false;
  if (kind === 'auth' && !nonceHash(nonce)) return false;
  const q = await db();
  const rows = await q`DELETE FROM auth_challenges WHERE id = ${h('c|' + challenge)} AND kind = ${kind} AND expires_at > now()
    AND user_id IS NOT DISTINCT FROM ${userId}::uuid AND pre_hash IS NOT DISTINCT FROM ${nonceHash(nonce)}::text RETURNING id`;
  return rows.length === 1;
}

/* ---- credentials ---- */
export const userHandle = (userId) => b64u(Buffer.from(String(userId).replace(/-/g, ''), 'hex'));   // the account's uuid: no email, no name
export function cleanName(v, fallback = 'Passkey') {
  const s = typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]+/gu, ' ').replace(/\s+/g, ' ').trim() : '';
  return [...s].slice(0, 40).join('').trim() || fallback;
}
export async function listPasskeys(userId) {
  const q = await db();
  return (await q`SELECT id, name, created_at, last_used_at, flagged_at, transports FROM passkeys WHERE user_id = ${userId} ORDER BY created_at, id`)
    .map((r) => ({ id: r.id, name: r.name, created: new Date(r.created_at).toISOString(), lastUsed: r.last_used_at ? new Date(r.last_used_at).toISOString() : null, blocked: !!r.flagged_at }));
}
export async function countPasskeys(userId) { const q = await db(); const [r] = await q`SELECT count(*)::int AS n FROM passkeys WHERE user_id = ${userId}`; return r.n; }
export async function getPasskey(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{16,1400}$/.test(id)) return null;
  const q = await db();
  const [r] = await q`SELECT p.id, p.user_id, p.public_key, p.alg, p.sign_count, p.flagged_at, u.email FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.id = ${id}`;
  return r || null;
}
/* 'ok' | 'max' | 'exists' (the credential id is already registered, to this or any other account) */
export async function addPasskey(userId, rec, name) {
  const q = await db();
  let rows;
  try { rows = await q`INSERT INTO passkeys (id, user_id, public_key, alg, sign_count, transports, name)
    SELECT ${rec.id}, ${userId}::uuid, ${rec.spki}, ${rec.alg}, ${rec.signCount}, ${rec.transports.join(',')}, ${name}
    WHERE (SELECT count(*) FROM passkeys WHERE user_id = ${userId}::uuid) < ${MAX_PASSKEYS}
    ON CONFLICT (id) DO NOTHING RETURNING id`; }
  catch (e) { if (e?.code === '23514' || /passkey cap/.test(e?.message || '')) return 'max'; throw e; }   // the trigger in lib/db.js: the cap held even against parallel requests
  if (rows.length) return 'ok';
  return (await countPasskeys(userId)) >= MAX_PASSKEYS ? 'max' : 'exists';
}
export async function usedPasskey(id, signCount) { const q = await db(); await q`UPDATE passkeys SET sign_count = GREATEST(sign_count, ${signCount}), last_used_at = now() WHERE id = ${id}`; }
export async function flagPasskey(id) { const q = await db(); await q`UPDATE passkeys SET flagged_at = now() WHERE id = ${id}`; }
export async function renamePasskey(userId, id, name) { const q = await db(); return (await q`UPDATE passkeys SET name = ${name} WHERE id = ${id} AND user_id = ${userId} RETURNING id`).length === 1; }
export async function removePasskey(userId, id) { const q = await db(); return (await q`DELETE FROM passkeys WHERE id = ${id} AND user_id = ${userId} RETURNING id`).length === 1; }

/* ---- the options the browser is given ---- */
export async function registrationOptions(user) {
  const q = await db();
  const have = await q`SELECT id, transports FROM passkeys WHERE user_id = ${user.id}`;
  return {
    challenge: await newChallenge('reg', { userId: user.id }),
    rp: { id: rpId(), name: rpName },
    user: { id: userHandle(user.id), name: user.email, displayName: user.email },
    pubKeyCredParams: [{ type: 'public-key', alg: ALG_ES256 }, { type: 'public-key', alg: ALG_RS256 }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    attestation: 'none',
    excludeCredentials: have.map((r) => ({ type: 'public-key', id: r.id, ...(r.transports ? { transports: r.transports.split(',') } : {}) })),
    timeout: 120000,
  };
}
export async function authenticationOptions(nonce) {
  return { challenge: await newChallenge('auth', { nonce }), rpId: rpId(), allowCredentials: [], userVerification: 'required', timeout: 120000 };   // usernameless: the authenticator offers the account
}

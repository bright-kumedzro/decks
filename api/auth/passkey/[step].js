/* Passkey routes (lib/passkeys.js, lib/webauthn.js).
     list:             GET                    the signed-in user's passkeys [{ id, name, created, lastUsed, blocked }]
     register-options: POST (session)         challenge + options for navigator.credentials.create()
     register:         POST (session) {credential, name?}    verifies the attestation, stores the public key
     rename / remove:  POST (session) {id, name?}            only the user's own credentials
     login-options:    POST                   challenge + options for navigator.credentials.get() (usernameless); sets __Host-decks_pk
     login:            POST {credential}      verifies the assertion, then the same gate and session as the emailed code
   Every POST needs the Origin of this site and a JSON content type (sameOrigin). Answers never say whether an account exists. */
import { json, readBody, sameOrigin, clientIp } from '../../../lib/http.js';
import { limit } from '../../../lib/limits.js';
import { waitUntil } from '@vercel/functions';
import { currentUser, canSignIn, isSuspended, isFresh, revokeOthers } from '../../../lib/auth.js';
import { sendMail } from '../../../lib/mail.js';
import { passkeyAddedEmail } from '../../../lib/emails.js';
import { APP_URL } from '../../../lib/http.js';
import { beginSession } from '../../../lib/signin.js';
import { track } from '../../../lib/events.js';
import { audit, short } from '../../../lib/audit.js';
import { logError } from '../../../lib/errlog.js';
import { verifyRegistration, verifyAssertion, clientDataChallenge } from '../../../lib/webauthn.js';
import { missingConfig } from '../[action].js';
import { registrationOptions, authenticationOptions, spendChallenge, addPasskey, listPasskeys, getPasskey, usedPasskey, flagPasskey, renamePasskey, removePasskey, countPasskeys, userHandle, cleanName, readPk, newPkNonce, pkCookie, MAX_PASSKEYS } from '../../../lib/passkeys.js';

const H = 3600_000;
export default async function handler(req, res) {
  const step = req.query?.step || new URL(req.url, 'http://x').pathname.split('/').pop();
  try {
    if (missingConfig().length) return json(res, 503, { error: 'unavailable', configured: false });
    if (step === 'list') return await list(req, res);
    if (step === 'login-options') return await loginOptions(req, res);
    if (step === 'login') return await login(req, res);
    if (step === 'register-options') return await registerOptions(req, res);
    if (step === 'register') return await register(req, res);
    if (step === 'rename') return await rename(req, res);
    if (step === 'remove') return await remove(req, res);
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    logError('passkey', 502, e);
    console.error('passkey error', e?.code || e?.reason || e?.name || 'unknown');   // never a credential, challenge or address
    return json(res, ['NO_SECRET', 'NO_DB', 'NO_BLOB'].includes(e?.code) ? 503 : 502, { error: 'unavailable' });
  }
}

/* a POST that needs a signed-in user: method, CSRF, session, and a per-user budget */
async function mine(req, res, bucket, max) {
  if (req.method !== 'POST') { json(res, 405, { error: 'method' }); return null; }
  if (!sameOrigin(req)) { json(res, 403, { error: 'forbidden' }); return null; }
  const u = await currentUser(req);
  if (!u) { json(res, 401, { error: 'signin' }); return null; }
  if (!(await limit(`${bucket}:${u.id}`, max, H))) { audit(req, { action: 'auth.signin_limited', details: { kind: 'passkey' }, user: u }); json(res, 429, { error: 'slow down' }); return null; }
  return u;
}

async function list(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'method' });
  const u = await currentUser(req);
  if (!u) return json(res, 401, { error: 'signin' });
  return json(res, 200, { passkeys: await listPasskeys(u.id), max: MAX_PASSKEYS });
}

async function registerOptions(req, res) {
  const u = await mine(req, res, 'pr', 30); if (!u) return;
  if (!(await canSignIn(u.email))) return json(res, 403, { error: 'forbidden' });   // a passkey for an account that could not use it is pointless
  if (!isFresh(u)) return json(res, 403, { error: 'fresh' });   // a passkey outlives the session that adds it: only right after a sign-in
  if ((await countPasskeys(u.id)) >= MAX_PASSKEYS) return json(res, 409, { error: 'max' });
  return json(res, 200, { publicKey: await registrationOptions(u) });
}

async function register(req, res) {
  const u = await mine(req, res, 'pg', 20); if (!u) return;
  if (!(await canSignIn(u.email))) return json(res, 403, { error: 'forbidden' });
  if (!isFresh(u)) return json(res, 403, { error: 'fresh' });
  const b = readBody(req, 20_000);
  const cred = b?.credential;
  const challenge = clientDataChallenge(cred?.response?.clientDataJSON);
  if (!(await spendChallenge(challenge, 'reg', { userId: u.id }))) return json(res, 400, { error: 'passkey' });   // used, expired, or never issued to this user
  let rec;
  try { rec = verifyRegistration(cred, challenge); } catch (e) { console.error('passkey registration refused:', e?.reason || 'error'); return json(res, 400, { error: 'passkey' }); }
  const r = await addPasskey(u.id, rec, cleanName(b.name));
  if (r === 'max') return json(res, 409, { error: 'max' });
  if (r === 'exists') return json(res, 409, { error: 'exists' });
  track('passkey_added', u.id);
  audit(req, { action: 'passkey.added', targetKind: 'passkey', targetId: short(rec.id), user: u });
  // tell the account holder (never blocks or fails the registration)
  waitUntil((async () => { try { await sendMail({ to: u.email, kind: 'passkey', ...passkeyAddedEmail({ name: cleanName(b.name), when: Date.now(), link: APP_URL() + '/account#passkeys', person: u.name }) }); } catch (e) { console.error('mail error', e?.message); } })());
  return json(res, 200, { ok: true, passkeys: await listPasskeys(u.id) });
}

async function rename(req, res) {
  const u = await mine(req, res, 'pn', 60); if (!u) return;
  const b = readBody(req, 2000);
  if (typeof b?.id !== 'string' || !(await renamePasskey(u.id, b.id, cleanName(b.name)))) return json(res, 404, { error: 'not found' });
  audit(req, { action: 'passkey.renamed', targetKind: 'passkey', targetId: short(b.id), user: u });
  return json(res, 200, { ok: true, passkeys: await listPasskeys(u.id) });
}

async function remove(req, res) {
  const u = await mine(req, res, 'pd', 60); if (!u) return;
  const b = readBody(req, 2000);
  if (typeof b?.id !== 'string' || !(await removePasskey(u.id, b.id))) return json(res, 404, { error: 'not found' });
  audit(req, { action: 'passkey.removed', targetKind: 'passkey', targetId: short(b.id), user: u });
  audit(req, { action: 'auth.session_revoked', targetKind: 'user', targetId: u.id, user: u, details: { scope: 'others' } });
  await revokeOthers(u);   // removing a passkey is the cleanup after a suspected break-in: every other session of the account ends, this one stays
  return json(res, 200, { ok: true, passkeys: await listPasskeys(u.id) });
}

async function loginOptions(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  if (!(await limit('po:' + clientIp(req), 120, H))) { audit(req, { action: 'auth.signin_limited', details: { kind: 'passkey' }, user: null }); return json(res, 429, { error: 'slow down' }); }
  const nonce = readPk(req) || newPkNonce();   // reuse the browser's nonce so several outstanding challenges (autofill and the button) all stay valid
  res.setHeader('Set-Cookie', pkCookie(nonce));
  return json(res, 200, { publicKey: await authenticationOptions(nonce) });
}

async function login(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  if (!(await limit('pl:' + clientIp(req), 40, H))) return json(res, 429, { error: 'slow down' });
  const no = () => json(res, 400, { error: 'passkey' });   // one answer for every way this can fail
  const cred = readBody(req, 20_000)?.credential;
  const challenge = clientDataChallenge(cred?.response?.clientDataJSON);
  if (!(await spendChallenge(challenge, 'auth', { nonce: readPk(req) }))) return no();   // single use, this browser only, 5 minutes
  const pk = await getPasskey(cred?.id);
  if (!pk || pk.flagged_at) return no();
  try {
    const uh = cred.response?.userHandle;
    if (uh != null && uh !== '' && uh !== userHandle(pk.user_id)) return no();   // the authenticator says it belongs to somebody else
    const v = verifyAssertion(cred, challenge, pk);
    if (v.regression) { await flagPasskey(pk.id); console.error('passkey counter regression: credential blocked'); return no(); }
    // the same gate as the emailed code: allow-listed or invited. A passkey of an account that no longer passes stays stored, and works again if it is invited again.
    if (!(await canSignIn(pk.email))) return no();
    if (await isSuspended(pk.email)) return json(res, 403, { error: 'suspended' });   // the passkey is genuine: now it can be said
    await usedPasskey(pk.id, v.signCount);
  } catch (e) { console.error('passkey sign-in refused:', e?.reason || 'error'); return no(); }
  const s = await beginSession(req, pk.email, 'passkey');
  res.setHeader('Set-Cookie', s.cookie);
  return json(res, 200, { ok: true, email: pk.email });
}

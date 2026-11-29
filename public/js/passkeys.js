/* Passkeys in the browser (WebAuthn). All data from the server is decoded into binary and all results are encoded back; nothing is
   turned into markup here. Feature-detected: callers hide their passkey UI when passkeysSupported() is false.
   The server is the authority: it picks the challenge, the relying party and what is accepted (see lib/passkeys.js). */
const enc = (buf) => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const dec = (s) => { const t = String(s).replace(/-/g, '+').replace(/_/g, '/'); const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4)); return Uint8Array.from(bin, (c) => c.charCodeAt(0)); };

export const passkeysSupported = () => typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials?.create && !!navigator.credentials?.get;
export async function conditionalSupported() {
  try { return passkeysSupported() && !!(await PublicKeyCredential.isConditionalMediationAvailable?.()); } catch { return false; }
}

async function call(path, body) {
  const r = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'failed'), { status: r.status, code: j.error });
  return j;
}

/* "Chrome on Windows" and the like: a friendly default the person can rename */
export function guessName(ua = navigator.userAgent || '') {
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [br, os].filter(Boolean).join(' on ') || 'This device';
}

const cancelled = (e) => e && (e.name === 'NotAllowedError' || e.name === 'AbortError');

/* Add a passkey to the signed-in account. Resolves with the new list; rejects with { cancelled } | { exists } | { max } | an Error. */
export async function registerPasskey(name = guessName()) {
  const { publicKey: o } = await call('/api/auth/passkey/register-options', {});
  const publicKey = { ...o, challenge: dec(o.challenge), user: { ...o.user, id: dec(o.user.id) }, excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: dec(c.id) })) };
  let cred;
  try { cred = await navigator.credentials.create({ publicKey }); }
  catch (e) { if (e?.name === 'InvalidStateError') throw Object.assign(new Error('exists'), { exists: true }); if (cancelled(e)) throw Object.assign(new Error('cancelled'), { cancelled: true }); throw e; }
  if (!cred) throw Object.assign(new Error('cancelled'), { cancelled: true });
  const r = cred.response;
  const body = { id: cred.id, rawId: enc(cred.rawId), type: cred.type, response: { clientDataJSON: enc(r.clientDataJSON), attestationObject: enc(r.attestationObject), transports: r.getTransports?.() || [] } };
  try { return (await call('/api/auth/passkey/register', { credential: body, name })).passkeys; }
  catch (e) { if (e.code === 'max') throw Object.assign(e, { max: true }); if (e.code === 'exists') throw Object.assign(e, { exists: true }); throw e; }
}

/* Sign in. { conditional: true, signal } is the autofill form (stays pending until the person picks a passkey in the email field's
   suggestions, or the signal aborts). Resolves with the email; rejects with { cancelled } or an Error (status 400 = not accepted). */
export async function signInWithPasskey({ conditional = false, signal } = {}) {
  const { publicKey: o } = await call('/api/auth/passkey/login-options', {});
  if (signal?.aborted) throw Object.assign(new Error('cancelled'), { cancelled: true });
  const publicKey = { ...o, challenge: dec(o.challenge), allowCredentials: [] };
  let cred;
  try { cred = await navigator.credentials.get({ publicKey, ...(conditional ? { mediation: 'conditional' } : {}), signal }); }
  catch (e) { if (cancelled(e)) throw Object.assign(new Error('cancelled'), { cancelled: true }); throw e; }
  if (!cred) throw Object.assign(new Error('cancelled'), { cancelled: true });
  const r = cred.response;
  const body = { id: cred.id, rawId: enc(cred.rawId), type: cred.type, response: { clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.authenticatorData), signature: enc(r.signature), userHandle: r.userHandle ? enc(r.userHandle) : null } };
  return (await call('/api/auth/passkey/login', { credential: body })).email;
}

export const listPasskeys = async () => (await call('/api/auth/passkey/list')).passkeys;
export const renamePasskey = async (id, name) => (await call('/api/auth/passkey/rename', { id, name })).passkeys;
export const removePasskey = async (id) => (await call('/api/auth/passkey/remove', { id })).passkeys;

/* "Not now" is a preference of this browser, not a secret. It is a cookie, not localStorage: sign-out clears the site's storage
   (Clear-Site-Data), and the question should not come back every time someone signs out and in. */
const SEEN = '__Host-decks_pk_seen';
export const offerSeen = () => document.cookie.split('; ').some((c) => c.startsWith(SEEN + '='));
export const rememberOffer = () => { document.cookie = `${SEEN}=1; Path=/; Secure; SameSite=Lax; Max-Age=${400 * 86400}`; };

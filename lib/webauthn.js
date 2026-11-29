/* WebAuthn (passkeys) verification with node:crypto only: no dependency. Written for exactly what Decks asks of the browser:
   discoverable credentials, attestation "none", ES256 (-7) and RS256 (-257). Everything here is pure (no database, no request):
   lib/passkeys.js stores challenges and credentials, api/auth/passkey/[step].js is the HTTP layer.
   Why not @simplewebauthn/server: it pulls in ~10 transitive packages (cbor, asn1, peculiar x509 for attestation formats we refuse)
   for formats we do not accept; the part we need is about 150 lines and every line of it is covered by scripts/test-auth.mjs. */
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { APP_URL, safeEq } from './http.js';

export const ALG_ES256 = -7, ALG_RS256 = -257;
export const rpId = () => new URL(APP_URL()).hostname;
export const expectedOrigin = () => new URL(APP_URL()).origin;
export const rpName = 'Decks';
const sha256 = (b) => createHash('sha256').update(b).digest();
export const b64u = (b) => Buffer.from(b).toString('base64url');
const fromB64u = (s) => { if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Bad('encoding'); return Buffer.from(s, 'base64url'); };

export class Bad extends Error { constructor(reason) { super(reason); this.reason = reason; } }

/* ---- a minimal CBOR decoder: definite lengths, no tags, no floats; depth and size bounded. What an authenticator sends is covered. ---- */
export function cborDecode(buf, at = 0, depth = 0) {
  if (depth > 6) throw new Bad('cbor depth');
  if (at >= buf.length) throw new Bad('cbor end');
  const ib = buf[at++], major = ib >> 5, info = ib & 31;
  let n;
  if (info < 24) n = info;
  else if (info === 24) { n = buf[at]; at += 1; }
  else if (info === 25) { n = buf.readUInt16BE(at); at += 2; }
  else if (info === 26) { n = buf.readUInt32BE(at); at += 4; }
  else throw new Bad('cbor length');   // 64-bit lengths and indefinite lengths are never needed here
  if (n === undefined) throw new Bad('cbor end');
  switch (major) {
    case 0: return [n, at];
    case 1: return [-1 - n, at];
    case 2: { if (n > 4096 || at + n > buf.length) throw new Bad('cbor bytes'); return [buf.subarray(at, at + n), at + n]; }
    case 3: { if (n > 4096 || at + n > buf.length) throw new Bad('cbor text'); return [buf.toString('utf8', at, at + n), at + n]; }
    case 4: { if (n > 64) throw new Bad('cbor array'); const a = []; for (let i = 0; i < n; i++) { const [v, p] = cborDecode(buf, at, depth + 1); a.push(v); at = p; } return [a, at]; }
    case 5: {
      if (n > 32) throw new Bad('cbor map');
      const m = new Map();
      for (let i = 0; i < n; i++) { const [k, p1] = cborDecode(buf, at, depth + 1); const [v, p2] = cborDecode(buf, p1, depth + 1); if (m.has(k)) throw new Bad('cbor duplicate key'); m.set(k, v); at = p2; }
      return [m, at];
    }
    default: throw new Bad('cbor type');
  }
}

/* ---- client data: what the browser signed over ---- */
export function checkClientData(clientDataJSON, type, challengeB64u) {
  const raw = fromB64u(clientDataJSON);
  if (raw.length > 4096) throw new Bad('clientData size');
  let c; try { c = JSON.parse(raw.toString('utf8')); } catch { throw new Bad('clientData json'); }
  if (!c || c.type !== type) throw new Bad('type');
  if (typeof c.challenge !== 'string' || !safeEq(c.challenge, challengeB64u)) throw new Bad('challenge');
  if (c.origin !== expectedOrigin()) throw new Bad('origin');       // exact: scheme, host and port of APP_URL
  if (c.crossOrigin === true) throw new Bad('crossOrigin');          // never from inside another site's frame
  return { raw, hash: sha256(raw) };
}
export const clientDataChallenge = (clientDataJSON) => {
  try { const c = JSON.parse(fromB64u(clientDataJSON).subarray(0, 4096).toString('utf8')); return typeof c?.challenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(c.challenge) ? c.challenge : ''; } catch { return ''; }
};

/* ---- authenticator data ---- */
const UP = 1, UV = 4, BE = 8, BS = 16, AT = 64, ED = 128;
export function parseAuthData(ad, { needAttested = false } = {}) {
  if (!Buffer.isBuffer(ad) || ad.length < 37) throw new Bad('authData');
  const flags = ad[32], out = { rpIdHash: ad.subarray(0, 32), flags, up: !!(flags & UP), uv: !!(flags & UV), be: !!(flags & BE), bs: !!(flags & BS), signCount: ad.readUInt32BE(33) };
  if (out.bs && !out.be) throw new Bad('flags');   // "backed up" without "can be backed up" is impossible
  if (needAttested !== !!(flags & AT)) throw new Bad('attested');
  if (flags & AT) {
    if (ad.length < 55) throw new Bad('authData');
    const len = ad.readUInt16BE(53);
    if (len < 16 || len > 1023 || ad.length < 55 + len) throw new Bad('credential id');
    out.credentialId = ad.subarray(55, 55 + len);
    const [key, end] = cborDecode(ad, 55 + len);
    out.coseKey = key;
    if (!(flags & ED) && end !== ad.length) throw new Bad('trailing data');
  } else if (!(flags & ED) && ad.length !== 37) throw new Bad('trailing data');
  return out;
}
const checkRp = (a) => { if (!safeEq(a.rpIdHash.toString('hex'), sha256(Buffer.from(rpId())).toString('hex'))) throw new Bad('rpId'); if (!a.up) throw new Bad('user presence'); };

/* a COSE key to SPKI DER (what we store). Validates the curve point / modulus by importing it. */
export function coseToSpki(k) {
  if (!(k instanceof Map)) throw new Bad('cose');
  const kty = k.get(1), alg = k.get(3);
  let jwk;
  if (kty === 2 && alg === ALG_ES256 && k.get(-1) === 1 && Buffer.isBuffer(k.get(-2)) && Buffer.isBuffer(k.get(-3)) && k.get(-2).length === 32 && k.get(-3).length === 32) {
    jwk = { kty: 'EC', crv: 'P-256', x: b64u(k.get(-2)), y: b64u(k.get(-3)) };
  } else if (kty === 3 && alg === ALG_RS256 && Buffer.isBuffer(k.get(-1)) && Buffer.isBuffer(k.get(-2)) && k.get(-1).length >= 256 && k.get(-1).length <= 1024 && k.get(-2).length <= 8) {
    jwk = { kty: 'RSA', n: b64u(k.get(-1)), e: b64u(k.get(-2)) };
  } else throw new Bad('key type');
  try { return { alg, spki: createPublicKey({ key: jwk, format: 'jwk' }).export({ type: 'spki', format: 'der' }) }; } catch { throw new Bad('key'); }
}

/* Registration. `credential` is what the browser returned (base64url strings); `challenge` is the one we issued (base64url).
   Returns { id, spki, alg, signCount, transports, uv, be, bs }. */
export function verifyRegistration(credential, challenge) {
  const r = credential?.response;
  if (!credential || credential.type !== 'public-key' || !r || typeof credential.id !== 'string') throw new Bad('shape');
  checkClientData(r.clientDataJSON, 'webauthn.create', challenge);
  const [att] = cborDecode(fromB64u(r.attestationObject));
  if (!(att instanceof Map) || att.get('fmt') !== 'none' || !(att.get('attStmt') instanceof Map) || att.get('attStmt').size !== 0) throw new Bad('attestation');   // "none" was asked for; anything else is not verified, so not accepted
  const ad = parseAuthData(att.get('authData'), { needAttested: true });
  checkRp(ad);
  if (!ad.uv) throw new Bad('user verification');   // a passkey is the whole sign-in (no password, no code): the person must have unlocked it
  if (!ad.credentialId || b64u(ad.credentialId) !== credential.id || (credential.rawId && credential.rawId !== credential.id)) throw new Bad('credential id');
  const { alg, spki } = coseToSpki(ad.coseKey);
  const transports = (Array.isArray(r.transports) ? r.transports : []).filter((t) => ['usb', 'nfc', 'ble', 'internal', 'hybrid', 'smart-card'].includes(t)).slice(0, 6);
  return { id: credential.id, spki: b64u(spki), alg, signCount: ad.signCount, transports, uv: ad.uv, be: ad.be, bs: ad.bs };
}

/* Assertion. `stored` = { public_key (SPKI b64u), alg, sign_count }. Returns { signCount, regression, uv }.
   A signature counter that did not go up (stored > 0) is reported as `regression`, never accepted. */
export function verifyAssertion(credential, challenge, stored) {
  const r = credential?.response;
  if (!credential || credential.type !== 'public-key' || !r) throw new Bad('shape');
  const cd = checkClientData(r.clientDataJSON, 'webauthn.get', challenge);
  const ad = parseAuthData(fromB64u(r.authenticatorData));
  checkRp(ad);
  if (!ad.uv) throw new Bad('user verification');
  const key = createPublicKey({ key: fromB64u(stored.public_key), format: 'der', type: 'spki' });
  const sig = fromB64u(r.signature);
  if (sig.length > 1024) throw new Bad('signature');
  const data = Buffer.concat([fromB64u(r.authenticatorData), cd.hash]);
  let good = false;
  try { good = cryptoVerify('sha256', data, key, sig); } catch { good = false; }   // ES256 signatures are DER here, RS256 is PKCS#1 v1.5: both are node:crypto's defaults for these keys
  if (!good) throw new Bad('signature');
  const old = Number(stored.sign_count);
  const regression = (old > 0 || ad.signCount > 0) && ad.signCount <= old;
  return { signCount: ad.signCount, regression, uv: ad.uv };
}
export { fromB64u };

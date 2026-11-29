// A software WebAuthn authenticator for tests: makes attestation "none" registrations and assertions with node:crypto, the way a
// browser would hand them to the server (base64url strings). Nothing here is shared with lib/webauthn.js (it has its own CBOR
// encoder), so the tests check the server against an independent implementation.
import { createHash, generateKeyPairSync, randomBytes, sign as rawSign } from 'node:crypto';

const u = (b) => Buffer.from(b).toString('base64url');
const sha = (b) => createHash('sha256').update(b).digest();

export function cbor(v) {
  const head = (major, n) => (n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255]));
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error('cbor: ' + typeof v);
}

export function softAuthenticator({ alg = -7, origin, rpId, userHandle } = {}) {
  const pair = alg === -7 ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' }) : generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const cose = alg === -7
    ? new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]])
    : new Map([[1, 3], [3, -257], [-1, Buffer.from(jwk.n, 'base64url')], [-2, Buffer.from(jwk.e, 'base64url')]]);
  const credentialId = randomBytes(32);
  const me = { alg, credentialId, id: u(credentialId), counter: 0, origin, rpId, userHandle, pair, flags: 0x01 | 0x04 | 0x08 | 0x10 };
  const clientData = (type, challenge, o = {}) => Buffer.from(JSON.stringify({ type, challenge, origin: o.origin ?? me.origin, crossOrigin: o.crossOrigin ?? false }));
  me.create = (options, o = {}) => {
    const pk = options.publicKey || options;
    const rp = o.rpId ?? me.rpId;
    const authData = Buffer.concat([sha(rp), Buffer.from([o.flags ?? me.flags | 0x40]), Buffer.from([0, 0, 0, o.counter ?? 0]), Buffer.alloc(16), Buffer.from([credentialId.length >> 8, credentialId.length & 255]), credentialId, cbor(cose)]);
    const att = cbor(new Map([['fmt', o.fmt ?? 'none'], ['attStmt', new Map()], ['authData', authData]]));
    me.userHandle = pk.user?.id;
    return { id: me.id, rawId: me.id, type: 'public-key', response: { clientDataJSON: u(clientData('webauthn.create', o.challenge ?? pk.challenge, o)), attestationObject: u(att), transports: ['internal'] } };
  };
  me.get = (options, o = {}) => {
    const pk = options.publicKey || options;
    me.counter = o.counter ?? me.counter + 1;
    const authData = Buffer.concat([sha(o.rpId ?? me.rpId), Buffer.from([o.flags ?? me.flags]), Buffer.from([me.counter >>> 24, me.counter >>> 16 & 255, me.counter >>> 8 & 255, me.counter & 255])]);
    const cd = clientData('webauthn.get', o.challenge ?? pk.challenge, o);
    const data = Buffer.concat([authData, sha(cd)]);
    let sig = rawSign('sha256', data, pair.privateKey);
    if (o.badSignature) { sig = Buffer.from(sig); sig[sig.length - 1] ^= 1; }
    return { id: me.id, rawId: me.id, type: 'public-key', response: { clientDataJSON: u(cd), authenticatorData: u(authData), signature: u(sig), userHandle: o.userHandle ?? me.userHandle } };
  };
  return me;
}

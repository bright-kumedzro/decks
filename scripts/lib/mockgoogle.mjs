// A local stand-in for Google's OpenID endpoints (authorize, token, JWKS) for tests and the e2e run. It signs ID tokens with an RSA
// key it generates, and is wired in with __setGoogle() (lib/google.js), the only way to move the endpoints.
//   const g = await mockGoogle(); g.who = { email, ... };  __setGoogle(g.endpoints)
// /authorize remembers the nonce and PKCE challenge, then sends the browser back with a code; /token checks the verifier and
// returns an ID token built from g.claims (overrides) so a test can break one claim at a time.
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign as rsaSign } from 'node:crypto';

const u = (o) => Buffer.from(typeof o === 'string' || Buffer.isBuffer(o) ? o : JSON.stringify(o)).toString('base64url');

export async function mockGoogle({ clientId = 'test-client.apps.googleusercontent.com' } = {}) {
  const mk = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keys = { main: { kid: 'kid-1', pair: mk() }, other: { kid: 'kid-2', pair: mk() } };
  const codes = new Map();
  const g = { clientId, who: { email: 'owner@example.com' }, claims: {}, header: {}, signWith: 'main', jwks: ['main'], tokenHits: 0, jwksHits: 0, lastTokenBody: null, tokenStatus: 200, authQueries: [], jwksMaxAge: 3600 };
  g.idToken = (nonce, extra = {}) => {
    const now = Math.floor(Date.now() / 1000), k = keys[g.signWith];
    const claims = { iss: 'https://accounts.google.com', aud: clientId, sub: '1234567890', email: g.who.email, email_verified: true, hd: g.who.email.split('@')[1], iat: now, exp: now + 3600, nonce, ...g.claims, ...extra };
    for (const [key, v] of Object.entries(claims)) if (v === undefined) delete claims[key];
    const head = { alg: 'RS256', kid: k.kid, typ: 'JWT', ...g.header };
    const body = u(head) + '.' + u(claims);
    return body + '.' + rsaSign('sha256', Buffer.from(body), k.pair.privateKey).toString('base64url');
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/authorize') {
      g.authQueries.push(Object.fromEntries(url.searchParams));
      const code = randomBytes(12).toString('base64url');
      codes.set(code, { nonce: url.searchParams.get('nonce'), challenge: url.searchParams.get('code_challenge') });
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', code); back.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { Location: back.toString() }); return res.end();
    }
    if (url.pathname === '/certs') {
      g.jwksHits++;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${g.jwksMaxAge}` });
      return res.end(JSON.stringify({ keys: g.jwks.map((n) => ({ ...keys[n].pair.publicKey.export({ format: 'jwk' }), kid: keys[n].kid, alg: 'RS256', use: 'sig' })) }));
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const chunks = []; req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        g.tokenHits++;
        const p = new URLSearchParams(Buffer.concat(chunks).toString()); g.lastTokenBody = Object.fromEntries(p);
        const c = codes.get(p.get('code'));
        const pkceOk = c && createHash('sha256').update(p.get('code_verifier') || '').digest('base64url') === c.challenge;
        if (g.tokenStatus !== 200 || !c || !pkceOk || p.get('client_id') !== clientId || p.get('client_secret') !== 'test-secret' || p.get('grant_type') !== 'authorization_code') {
          res.writeHead(g.tokenStatus !== 200 ? g.tokenStatus : 400, { 'Content-Type': 'application/json' }); return res.end('{"error":"invalid_grant"}');
        }
        codes.delete(p.get('code'));   // a code works once, like Google's
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'never-read', token_type: 'Bearer', id_token: g.idToken(c.nonce) }));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  g.endpoints = { auth: base + '/authorize', token: base + '/token', jwks: base + '/certs' };
  g.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  return g;
}

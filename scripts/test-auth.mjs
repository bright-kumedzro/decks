// Continue with Google and passkeys (no browser): node scripts/test-auth.mjs
// The dev server runs in-process with PGlite. Google is a local stand-in (scripts/lib/mockgoogle.mjs, wired through the
// __setGoogle() seam) that signs ID tokens with a key generated here; the authenticator is software (scripts/lib/authenticator.mjs).
import { readFileSync } from 'node:fs';
import { startDev } from './dev.mjs';
import { db } from '../lib/db.js';
import { __setGoogle } from '../lib/google.js';
import { cborDecode } from '../lib/webauthn.js';
import { mockGoogle } from './lib/mockgoogle.mjs';
import { __setMailer } from '../lib/mail.js';
import { softAuthenticator } from './lib/authenticator.mjs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const PORT = 3114, URL0 = `http://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'owner@example.com,other@example.com,third@example.com,fourth@example.com', OWNER_KEY: 'owner-key-owner-key-owner-key-1234' } });
const sql = dev.sql; await db();
const J = { 'Content-Type': 'application/json', Origin: URL0 };
const reset = () => sql`DELETE FROM rate_limits`;
const env = async (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
};
const cookieOf = (r, name) => (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith(name + '='));
const setCookies = (r) => r.headers.getSetCookie?.() || [];
const raw = (path, opts = {}) => fetch(URL0 + path, { redirect: 'manual', ...opts });
const post = (path, body, cookie, extra = {}) => raw(path, { method: 'POST', headers: { ...J, ...(cookie ? { Cookie: cookie } : {}), ...extra }, body: JSON.stringify(body) });
const get = (path, cookie) => raw(path, { headers: cookie ? { Cookie: cookie } : {} });
const me = async (cookie) => (await (await get('/api/auth/me', cookie)).json());

/* sign in by the emailed code, as the existing flow does: the pre-auth cookie comes from /request */
async function codeLogin(email) {
  await reset();
  const r = await post('/api/auth/request', { email });
  const pre = cookieOf(r, '__Host-decks_pre'); await r.text();
  const m = [...dev.mails].reverse().find((x) => x.to === email);
  const code = m?.text.match(/Your code: (\d{6})/)?.[1];
  if (!code) return null;
  const c = await post('/api/auth/code', { email, code }, pre);
  return c.ok ? cookieOf(c, '__Host-decks_session') : null;
}

const g = await mockGoogle();
process.env.GOOGLE_CLIENT_ID = g.clientId; process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
__setGoogle(g.endpoints);

/* walk the whole round trip: start -> (Google) authorize -> callback. Returns the pieces so a test can break one of them. */
async function startGoogle(next, cookie) {
  const s = await get('/api/auth/google' + (next !== undefined ? '?next=' + encodeURIComponent(next) : ''), cookie);
  const jar = cookieOf(s, '__Host-decks_goog');
  const a = await fetch(s.headers.get('location'), { redirect: 'manual' });
  return { s, jar, back: new URL(a.headers.get('location')) };
}
const callback = (back, jar, cookie) => get(back.pathname + back.search, [jar, cookie].filter(Boolean).join('; '));
const text = (r) => r.text();
const html = (r) => r.headers.get('content-type')?.startsWith('text/html');
async function full(who, { claims = {}, header = {}, next } = {}) {
  Object.assign(g, { who, claims, header });
  await reset();
  const { back, jar } = await startGoogle(next);
  const r = await callback(back, jar);
  Object.assign(g, { claims: {}, header: {}, signWith: 'main', jwks: ['main'] });
  return r;
}
const signedIn = (r) => !!cookieOf(r, '__Host-decks_session') && r.status === 302;

try {
  console.log('Google: not configured');
  {
    const id = process.env.GOOGLE_CLIENT_ID, secret = process.env.GOOGLE_CLIENT_SECRET;
    for (const v of [{ GOOGLE_CLIENT_ID: undefined }, { GOOGLE_CLIENT_SECRET: undefined }]) await env(v, async () => {
      const a = await get('/api/auth/google'), c = await get('/api/auth/google/callback?code=x&state=y');
      const body = await a.text() + await c.text();
      ok(a.status === 404 && c.status === 404 && !/google|client|secret|env/i.test(body.replace(/not found/i, '')), 'with a setting missing both routes answer 404 and name nothing');
      ok((await me()).google === false, '/api/auth/me says google: false (the button stays hidden)');
    });
    ok(process.env.GOOGLE_CLIENT_ID === id && process.env.GOOGLE_CLIENT_SECRET === secret, '(settings restored)');
  }

  console.log('Google: start');
  {
    ok((await me()).google === true, 'configured: me says google: true');
    const { s, jar } = await startGoogle('/e/AAAAAAAAAAAAAAAA');
    const loc = new URL(s.headers.get('location')), p = Object.fromEntries(loc.searchParams);
    ok(s.status === 302 && loc.origin + loc.pathname === g.endpoints.auth, 'GET /api/auth/google redirects to Google');
    ok(p.response_type === 'code' && p.client_id === g.clientId && p.redirect_uri === `${URL0}/api/auth/google/callback` && p.scope === 'openid email profile', 'authorization code flow, our client id, the exact redirect URI, scopes openid email profile only');
    ok(p.code_challenge_method === 'S256' && /^[\w-]{43}$/.test(p.code_challenge) && /^[\w-]{32}$/.test(p.state) && /^[\w-]{32}$/.test(p.nonce), 'PKCE S256, random state and nonce');
    const sc = setCookies(s).find((c) => c.startsWith('__Host-decks_goog='));
    ok(/HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Lax/.test(sc) && /Path=\//.test(sc) && /Max-Age=600/.test(sc) && !/Domain/i.test(sc), 'the state cookie is __Host-, HttpOnly, Secure, SameSite=Lax, 10 minutes');
    const bodyCookie = Buffer.from(jar.split('=')[1].split('.')[0], 'base64url').toString();
    ok(bodyCookie.includes(p.state) && bodyCookie.includes(p.nonce), 'the cookie carries the state and nonce (signed, so it cannot be changed)');
    const tampered = jar.replace(/^(__Host-decks_goog=)(.)/, (m, a, c) => a + (c === 'e' ? 'f' : 'e'));
    const { back } = await startGoogle();
    ok((await callback(back, tampered)).status === 400, 'a tampered state cookie is refused');
    ok((await post('/api/auth/google', {})).status === 405, 'start is GET only');
  }

  console.log('Google: sign in');
  {
    __setGoogle(g.endpoints); g.jwksHits = 0;
    const r = await full({ email: 'Owner@Example.COM' });
    const sc = setCookies(r).find((c) => c.startsWith('__Host-decks_session='));
    ok(signedIn(r) && r.headers.get('location') === '/?signin=done', 'the happy path signs in and sends the browser back to the app');
    ok(/HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Lax/.test(sc) && !/Domain/i.test(sc), 'the session cookie is the same __Host- cookie as the email flow');
    ok(setCookies(r).some((c) => /^__Host-decks_goog=;/.test(c) && /Max-Age=0/.test(c)), 'the state cookie is cleared');
    const user = await me(cookieOf(r, '__Host-decks_session'));
    ok(user.email === 'owner@example.com' && user.owner === true, 'the email is lowercased like the email flow and the owner powers apply');
    ok(g.lastTokenBody.grant_type === 'authorization_code' && g.lastTokenBody.redirect_uri === `${URL0}/api/auth/google/callback` && /^[\w-]{43}$/.test(g.lastTokenBody.code_verifier) && g.lastTokenBody.client_secret === 'test-secret', 'the code is exchanged server to server with the PKCE verifier and the secret');
    const rows = await sql`SELECT * FROM users WHERE email = 'owner@example.com'`;
    ok(Object.keys(rows[0]).sort().join() === 'created_at,email,id,legacy_checked_at,name,name_set_at,notify_default,plan,plan_until,suspended_at,suspended_reason' && rows[0].name === null, 'the account holds nothing from Google beyond the email (and a name only when Google sent a usable one)');
    ok(!(await sql`SELECT column_name FROM information_schema.columns WHERE table_name IN ('users','sessions') AND column_name ~ '(picture|google|access|refresh|id_token)'`).length, 'no column for Google tokens or pictures');
    await full({ email: 'owner@example.com' }); await full({ email: 'owner@example.com' });
    ok(g.jwksHits === 1, "Google's signing keys are fetched once and cached by kid (" + g.jwksHits + ' fetch for three sign-ins)');
    const n = await full({ email: 'owner@example.com' }, { next: '/e/AAAAAAAAAAAAAAAA' });
    ok(n.headers.get('location') === '/?signin=done&next=%2Fe%2FAAAAAAAAAAAAAAAA', 'a deck link is carried through as the place to continue');
    const d = await full({ email: 'owner@example.com' }, { next: '/d/AAAAAAAAAAAAAAAA' });
    ok(d.headers.get('location') === '/?signin=done&next=%2Fd%2FAAAAAAAAAAAAAAAA', 'a viewer link too');
  }

  console.log('Google: the same gate as the email flow');
  {
    const r = await full({ email: 'stranger@example.com' });
    const body = await r.text();
    ok(r.status === 403 && html(r) && !cookieOf(r, '__Host-decks_session'), 'an address that is not allowed or invited gets no session');
    ok(!/stranger|invited you|not on the list/i.test(body) && /could not sign you in/i.test(body) && /Sign in by email instead/.test(body), 'the page is neutral: it does not say whether the address is on the list, and offers the email way');
    // invited: a deck member may sign in
    const owner = await codeLogin('owner@example.com');
    const deck = await (await post('/api/decks', {}, owner)).json();
    await post(`/api/decks/${deck.id}/members`, { emails: ['guest@example.com'], role: 'view' }, owner);
    const ig = await full({ email: 'guest@example.com' });
    ok(signedIn(ig) && (await me(cookieOf(ig, '__Host-decks_session'))).owner === false, 'an invitee signs in with Google (invites attach, no owner powers)');
    const [mem] = await sql`SELECT user_id FROM deck_members WHERE email = 'guest@example.com'`;
    ok(!!mem.user_id, 'the pending invite is attached to the account, as in the code flow');
    await env({ INVITEES_MAY_SIGN_IN: '0' }, async () => ok(!signedIn(await full({ email: 'guest@example.com' })), 'with INVITEES_MAY_SIGN_IN=0 an invitee is refused like the email flow'));
    // a session on this browser belongs to somebody else: it is ended
    const old = await codeLogin('other@example.com');
    const { back, jar } = await startGoogle(); g.who = { email: 'owner@example.com' };
    const r2 = await callback(back, jar, old);
    ok(signedIn(r2) && (await me(old)).email === null, 'signing in as another account ends the session that was on this browser');
  }

  console.log('Google: every way the ID token can be wrong');
  {
    const bad = async (label, opts, expect = (r) => r.status >= 400) => {
      const hits = g.tokenHits; const r = await full({ email: 'owner@example.com' }, opts); const body = await r.text();
      ok(!cookieOf(r, '__Host-decks_session') && html(r) && expect(r) && !/owner@example/.test(body), label);
    };
    const now = Math.floor(Date.now() / 1000);
    g.signWith = 'other'; g.header = { kid: 'kid-1' }; g.jwks = ['main', 'other'];
    await bad('a token signed with a different key (right kid, wrong signature) is refused', {});
    g.signWith = 'other'; g.jwks = ['main'];
    await bad('a token with a kid Google does not publish is refused', {});
    g.signWith = 'main'; g.jwks = ['main'];
    await bad('wrong audience (another client id)', { claims: { aud: 'someone-else.apps.googleusercontent.com' } });
    await bad('wrong issuer', { claims: { iss: 'https://evil.example.com' } });
    await bad('an issuer that only looks like Google', { claims: { iss: 'https://accounts.google.com.evil.com' } });
    await bad('expired (more than the skew ago)', { claims: { iat: now - 7200, exp: now - 3600 } });
    await bad('issued in the future', { claims: { iat: now + 3600, exp: now + 7200 } });
    await bad('issued long ago, even if not yet expired', { claims: { iat: now - 3000 } });
    await bad('nonce mismatch', { claims: { nonce: 'not-the-nonce' } });
    await bad('no nonce at all', { claims: { nonce: undefined } });
    await bad('email_verified false', { claims: { email_verified: false } }, (r) => r.status === 403);
    await bad('email_verified as the string "true"', { claims: { email_verified: 'true' } });
    await bad('email_verified missing', { claims: { email_verified: undefined } });
    await bad('alg none', { header: { alg: 'none' } });
    await bad('alg HS256', { header: { alg: 'HS256' } });
    await bad('no email', { claims: { email: undefined } });
    await bad('an email that is not an address', { claims: { email: 'not an address' } });
    await bad('aud as an array', { claims: { aud: [g.clientId] } });
    // a skew of a few seconds is fine
    const okSkew = await full({ email: 'owner@example.com' }, { claims: { iat: now + 20, exp: now + 3620 } });
    ok(signedIn(okSkew), 'a clock a few seconds off still signs in (a minute of skew)');
    // Google itself refusing the code
    g.tokenStatus = 500; const r5 = await full({ email: 'owner@example.com' }); g.tokenStatus = 200;
    ok(r5.status === 400 && html(r5) && !cookieOf(r5, '__Host-decks_session'), 'a failing token endpoint gives the friendly page, no session');
  }

  console.log('Google: state, replay, cancel');
  {
    const { back, jar } = await startGoogle();
    const hits = g.tokenHits;
    const wrong = new URL(back); wrong.searchParams.set('state', 'x'.repeat(32));
    const r1 = await callback(wrong, jar);
    ok(r1.status === 400 && html(r1) && g.tokenHits === hits && !cookieOf(r1, '__Host-decks_session'), 'a state that does not match the cookie is refused before anything is exchanged');
    const noState = new URL(back); noState.searchParams.delete('state');
    ok((await callback(noState, jar)).status === 400, 'no state: refused');
    ok((await get(back.pathname + back.search)).status === 400, 'no cookie (another browser, or expired): refused');
    const r2 = await callback(back, jar);
    ok(signedIn(r2), 'the genuine return signs in');
    const r3 = await callback(back, jar);
    ok(r3.status === 400 && !cookieOf(r3, '__Host-decks_session'), 'the same return again (replay, with the cookie kept by an attacker) is refused: the state is spent');
    ok((await sql`SELECT 1 FROM auth_challenges WHERE kind = 'goog'`).length >= 1, '(the spent state is recorded)');
    const c1 = await startGoogle();
    const cancelled = new URL(c1.back); cancelled.searchParams.delete('code'); cancelled.searchParams.set('error', 'access_denied');
    const rc = await callback(cancelled, c1.jar), bc = await rc.text();
    ok(rc.status === 400 && html(rc) && /cancelled/i.test(bc) && /href="\/\?signin=1"/.test(bc) && !cookieOf(rc, '__Host-decks_session'), 'Cancel gives a friendly page with a way back to email sign-in');
    ok(/<meta name="viewport"/.test(bc) && /theme\.js/.test(bc) && /data-theme-toggle/.test(bc) && !/<script>/.test(bc) && /script-src 'self'/.test(rc.headers.get('content-security-policy')), 'the page follows the app theme, has the theme switch, and no inline script (CSP)');
    ok(!/GOOGLE_|client_secret|stack/i.test(bc), 'the page names no settings');
    const reflect = new URL(back.origin + '/api/auth/google/callback'); reflect.searchParams.set('error', '<script>alert(1)</script>'); reflect.searchParams.set('state', 'x');
    const c2 = await startGoogle();
    ok(!(await (await callback(reflect, c2.jar)).text()).includes('<script>alert'), 'nothing from the query string is reflected into the page');
    ok(g.lastTokenBody.code !== undefined, '(token endpoint was exercised)');
  }

  console.log('Google: return-to cannot be an open redirect');
  {
    for (const next of ['https://evil.com', '//evil.com', '/\\evil.com', '/e/short', '/d/AAAAAAAAAAAAAAAA/../x', 'javascript:alert(1)', '/e/AAAAAAAAAAAAAAAA?x=//evil.com', '/api/auth/logout', '/e/AAAAAAAAAAAAAAA\n', 'http://localhost:' + PORT + '/e/AAAAAAAAAAAAAAAA']) {
      const r = await full({ email: 'owner@example.com' }, { next });
      ok(signedIn(r) && r.headers.get('location') === '/?signin=done', `ignored: ${JSON.stringify(next)}`);
    }
    // a doctored cookie cannot add one either (it is signed); and a refusal page only links to /?signin=1
    const e = await full({ email: 'stranger@example.com' }, { next: 'https://evil.com' }), be = await e.text();
    ok(!/evil/.test(be), 'a refusal page carries nothing from a bad return-to');
  }

  console.log('Google: limits, logs and the seam');
  {
    await reset();
    let last = 0; for (let i = 0; i < 31; i++) last = (await get('/api/auth/google')).status;
    ok(last === 429, 'starting is rate limited (30 an hour per address)');
    await reset();
    let cb = 0; for (let i = 0; i < 61; i++) cb = (await get('/api/auth/google/callback?error=x&state=y')).status;
    ok(cb === 429, 'the return is rate limited (60 an hour per address)');
    await reset();
    const src = readFileSync('lib/google.js', 'utf8');
    ok([...src.matchAll(/process\.env\.(\w+)/g)].every((m) => ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'].includes(m[1])), 'lib/google.js reads only GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET from the environment: the endpoints cannot be set from it');
    ok(/__setGoogle/.test(src) && !/console\.(log|info)/.test(src) && !/console\.error\([^)]*(email|token|code)\b[^)]*\)/.test(src.replace(/the verified email|never a token or an address/g, '')), 'no token or address is logged');
  }

  console.log('Passkeys: registration');
  const ES = () => softAuthenticator({ alg: -7, origin: URL0, rpId: 'localhost' });
  const pkOptions = async (cookie) => (await (await post('/api/auth/passkey/register-options', {}, cookie)).json()).publicKey;
  const reg = (cookie, cred, name) => post('/api/auth/passkey/register', { credential: cred, ...(name ? { name } : {}) }, cookie);
  const listOf = async (cookie) => (await (await get('/api/auth/passkey/list', cookie)).json()).passkeys;
  const A = await codeLogin('owner@example.com'), B = await codeLogin('other@example.com');
  {
    ok((await post('/api/auth/passkey/register-options', {})).status === 401, 'registration options need a session');
    ok((await raw('/api/auth/passkey/register-options', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: A }, body: '{}' })).status === 403, '... and the Origin header (CSRF)');
    ok((await raw('/api/auth/passkey/register-options', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: URL0, Cookie: A }, body: '{}' })).status === 403, '... and a JSON content type');
    ok((await post('/api/auth/passkey/register-options', {}, A, { Origin: 'https://evil.example' })).status === 403, '... and an Origin that is ours');
    ok((await get('/api/auth/passkey/list')).status === 401, 'the list needs a session');
    const o = await pkOptions(A), p = o;
    ok(p.rp.id === 'localhost' && p.rp.name === 'Decks' && /^[\w-]{43}$/.test(p.challenge) && p.attestation === 'none', 'rp id is the host, 32-byte challenge, attestation none');
    ok(p.authenticatorSelection.residentKey === 'required' && p.authenticatorSelection.userVerification === 'required' && p.pubKeyCredParams.map((x) => x.alg).join() === '-7,-257', 'resident key required, user verification preferred, ES256 and RS256');
    ok(!/owner@example\.com/.test(p.user.id) && Buffer.from(p.user.id, 'base64url').length === 16, 'the user handle is the account id, not the email');
    const au = ES(), cred = au.create(o);
    const r = await reg(A, cred, 'My laptop');
    const l = await r.json();
    ok(r.status === 200 && l.passkeys.length === 1 && l.passkeys[0].name === 'My laptop' && l.passkeys[0].id === au.id, 'ES256 registration (attestation none) is stored');
    const [row] = await sql`SELECT * FROM passkeys WHERE id = ${au.id}`;
    ok(row.alg === -7 && Number(row.sign_count) === 0 && row.transports === 'internal' && row.public_key.length > 60 && !!row.created_at, 'the row holds the public key, algorithm, counter, transports');
    const r2 = await reg(A, cred);
    ok(r2.status === 400, 'the same registration again (replayed challenge) is refused');
    const au2 = softAuthenticator({ alg: -257, origin: URL0, rpId: 'localhost' });
    ok((await reg(A, au2.create(await pkOptions(A)))).status === 200, 'RS256 registration works too');
    const o3 = await pkOptions(A);
    ok(o3.excludeCredentials.length === 2, 'existing credentials are listed in excludeCredentials');
    const bad = async (label, opts, who = A) => { const o = await pkOptions(who); const r = await reg(who, softAuthenticator({ origin: URL0, rpId: 'localhost' }).create(o, opts)); ok(r.status === 400, label); };
    await bad('wrong origin is refused', { origin: 'https://evil.example' });
    await bad('the right host on another port is refused', { origin: 'http://localhost:1' });
    await bad('another rpId (hash) is refused', { rpId: 'evil.example' });
    await bad('a wrong challenge is refused', { challenge: Buffer.alloc(32, 1).toString('base64url') });
    await bad('a non-"none" attestation format is refused', { fmt: 'packed' });
    await bad('missing user presence is refused', { flags: 0x40 });
    await bad('crossOrigin true is refused', { crossOrigin: true });
    // expired challenge
    const oe = await pkOptions(A); await sql`UPDATE auth_challenges SET expires_at = now() - interval '1 second' WHERE kind = 'reg'`;
    ok((await reg(A, softAuthenticator({ origin: URL0, rpId: 'localhost' }).create(oe))).status === 400, 'an expired challenge (5 minutes) is refused');
    // a challenge issued to somebody else
    const oa = await pkOptions(A);
    ok((await reg(B, softAuthenticator({ origin: URL0, rpId: 'localhost' }).create(oa))).status === 400, "another user cannot spend somebody else's registration challenge");
    // a credential id that already exists (here: on A) cannot be registered again by B
    const ob = await pkOptions(B), dup = au.create({ ...ob, challenge: ob.challenge });
    const rd = await reg(B, dup);
    ok(rd.status === 409 && (await listOf(B)).length === 0, "a credential id already on another account is refused and not moved");
    ok((await sql`SELECT user_id FROM passkeys WHERE id = ${au.id}`)[0].user_id === (await sql`SELECT id FROM users WHERE email = 'owner@example.com'`)[0].id, '(it is still A\'s)');
    // names
    const id = au.id;
    const rn = await (await post('/api/auth/passkey/rename', { id, name: '  <b>Phone</b>\u0000‮ ' + 'x'.repeat(60) }, A)).json();
    ok(rn.passkeys.find((p) => p.id === id).name.length <= 40 && !/[<>\u0000‮]/.test(rn.passkeys.find((p) => p.id === id).name), 'a name is cleaned and cut to 40 characters');
    ok((await post('/api/auth/passkey/rename', { id, name: 'hacked' }, B)).status === 404, "somebody else's passkey cannot be renamed (404)");
    ok((await post('/api/auth/passkey/remove', { id }, B)).status === 404 && (await listOf(A)).length === 2, "...or removed");
    ok((await post('/api/auth/passkey/remove', { id }, null)).status === 401, 'removal needs a session');
    ok((await raw('/api/auth/passkey/remove', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: A }, body: JSON.stringify({ id }) })).status === 403, 'removal needs the Origin header');
  }

  console.log('Passkeys: sign in');
  {
    const au = ES(); await reg(B, au.create(await pkOptions(B)), 'Test key');
    const options = async (extra = {}) => { const r = await post('/api/auth/passkey/login-options', {}, extra.cookie); const pk = cookieOf(r, '__Host-decks_pk'); return { o: (await r.json()).publicKey, pk: extra.cookie || pk, r }; };
    const { o, pk, r: ro } = await options();
    ok(ro.status === 200 && /HttpOnly/.test(setCookies(ro)[0]) && /Secure/.test(setCookies(ro)[0]) && /SameSite=Lax/.test(setCookies(ro)[0]) && /^__Host-/.test(setCookies(ro)[0]), 'sign-in options set a __Host- pre-auth cookie');
    ok(o.rpId === 'localhost' && o.allowCredentials.length === 0 && o.userVerification === 'required' && /^[\w-]{43}$/.test(o.challenge), 'usernameless options: no allowCredentials, 32-byte challenge');
    const lg = (cred, cookie) => post('/api/auth/passkey/login', { credential: cred }, cookie);
    const refuse = async (label, cred, cookie) => { const r = await lg(cred, cookie); ok(r.status === 400 && !cookieOf(r, '__Host-decks_session') && (await r.json()).error === 'passkey', label); };
    const good = au.get(o);
    const r1 = await lg(good, pk);
    ok(r1.status === 200 && (await me(cookieOf(r1, '__Host-decks_session'))).email === 'other@example.com', 'a passkey signs in (session cookie, same as the other methods)');
    ok(/HttpOnly/.test(setCookies(r1).find((c) => c.startsWith('__Host-decks_session'))), '(HttpOnly session)');
    await refuse('the same assertion again (replayed challenge) is refused', good, pk);
    const [row] = await sql`SELECT sign_count, last_used_at FROM passkeys WHERE id = ${au.id}`;
    ok(Number(row.sign_count) === 1 && !!row.last_used_at, 'the counter and last-used time are recorded');
    { const x = await options(); await refuse('from another browser (no pre-auth cookie) the challenge cannot be used', au.get(x.o)); }
    { const x = await options(); await refuse('...or with a different browser\'s cookie', au.get(x.o), '__Host-decks_pk=' + 'A'.repeat(22)); }
    { const x = await options(); await refuse('wrong origin', au.get(x.o, { origin: 'https://evil.example' }), x.pk); }
    { const x = await options(); await refuse('wrong rpId', au.get(x.o, { rpId: 'evil.example' }), x.pk); }
    { const x = await options(); await refuse('a bad signature', au.get(x.o, { badSignature: true }), x.pk); }
    { const x = await options(); await refuse('a wrong challenge', au.get(x.o, { challenge: Buffer.alloc(32, 7).toString('base64url') }), x.pk); }
    { const x = await options(); await refuse('no user presence', au.get(x.o, { flags: 0 }), x.pk); }
    { const x = await options(); await sql`UPDATE auth_challenges SET expires_at = now() - interval '1 second' WHERE kind = 'auth'`; await refuse('an expired challenge', au.get(x.o), x.pk); }
    { const x = await options(); await refuse('an unknown credential', softAuthenticator({ origin: URL0, rpId: 'localhost' }).get(x.o), x.pk); }
    { const x = await options(); const forged = softAuthenticator({ origin: URL0, rpId: 'localhost' }); forged.id = au.id; const c = forged.get(x.o); c.id = au.id; c.rawId = au.id; await refuse("another key's signature under this credential id", c, x.pk); }
    { const x = await options(); const ownerHandle = Buffer.from((await sql`SELECT id FROM users WHERE email = 'owner@example.com'`)[0].id.replace(/-/g, ''), 'hex').toString('base64url'); await refuse('a credential that names another user (user handle) is refused', au.get(x.o, { userHandle: ownerHandle }), x.pk); }
    // a credential of A cannot sign in as B and vice versa: sign-in always goes to the credential's own user
    { const x = await options(); const ra = await lg(au.get(x.o), x.pk); ok((await me(cookieOf(ra, '__Host-decks_session'))).email === 'other@example.com', 'a credential only ever signs in its own account'); }
    // the session it replaces on this browser
    { const x = await options(); const ra = await post('/api/auth/passkey/login', { credential: au.get(x.o) }, x.pk + '; ' + A); ok(ra.status === 200 && (await me(A)).email === null, 'signing in with a passkey ends the other session on this browser'); }
  }

  console.log('Passkeys: counters');
  {
    const login = async (au, opts = {}) => { const r = await post('/api/auth/passkey/login-options', {}); const pk = cookieOf(r, '__Host-decks_pk'); const o = (await r.json()).publicKey; return post('/api/auth/passkey/login', { credential: au.get(o, opts) }, pk); };
    const C = await codeLogin('third@example.com');
    const au = ES(); await reg(C, au.create(await pkOptions(C)));
    ok((await login(au, { counter: 5 })).status === 200, 'counter 5 is accepted');
    ok((await login(au, { counter: 9 })).status === 200, '9 is accepted');
    const bad = await login(au, { counter: 9 });
    ok(bad.status === 400 && !cookieOf(bad, '__Host-decks_session'), 'a counter that did not go up is refused');
    ok((await sql`SELECT flagged_at FROM passkeys WHERE id = ${au.id}`)[0].flagged_at !== null && (await listOf(C))[0].blocked === true, '...and the credential is flagged (shown as blocked)');
    ok((await login(au, { counter: 50 })).status === 400, 'a flagged credential stays refused until it is removed and added again');
    const lower = ES(); await reg(C, lower.create(await pkOptions(C)));
    await login(lower, { counter: 10 });
    ok((await login(lower, { counter: 4 })).status === 400, 'a counter that went down is refused');
    const sync = ES(); await reg(C, sync.create(await pkOptions(C)));
    ok((await login(sync, { counter: 0 })).status === 200 && (await login(sync, { counter: 0 })).status === 200, 'a synced passkey (counter always 0) keeps working');
    // the 10 credential cap
    for (const p of await listOf(C)) await post('/api/auth/passkey/remove', { id: p.id }, C);
    for (let i = 0; i < 10; i++) ok((await reg(C, ES().create(await pkOptions(C)))).status === 200 || i > 9, i === 0 ? 'ten passkeys can be added' : '(added)');
    ok((await post('/api/auth/passkey/register-options', {}, C)).status === 409, 'the eleventh is refused (options)');
    ok((await listOf(C)).length === 10, '(ten stored)');
  }

  console.log('Passkeys: who may sign in, removal, accounts');
  {
    const D = await codeLogin('other@example.com');
    const au = ES(); await reg(D, au.create(await pkOptions(D)));
    const login = async () => { const r = await post('/api/auth/passkey/login-options', {}); const pk = cookieOf(r, '__Host-decks_pk'); const o = (await r.json()).publicKey; return post('/api/auth/passkey/login', { credential: au.get(o) }, pk); };
    ok((await login()).status === 200, 'allowed account signs in with its passkey');
    await env({ ALLOWED_OWNERS: 'owner@example.com,third@example.com' }, async () => {
      ok((await login()).status === 400, 'a passkey of an address that is no longer allowed or invited is refused at sign-in, like the code (the credential is kept)');
      ok((await post('/api/auth/passkey/register-options', {}, D)).status === 403, 'such an account cannot add one either');
      ok((await me(D)).email === 'other@example.com', 'its existing session is not ended by the list (SECURITY.md: the list gates starting a sign-in)');
    });
    ok((await login()).status === 200, 'invited or listed again: the same passkey works again');
    ok((await post('/api/auth/passkey/remove', { id: au.id }, D)).status === 200 && (await login()).status === 400, 'removing the passkey (with a live session) ends it');
    const au2 = ES(); const rr = await reg(D, au2.create(await pkOptions(D))); if (rr.status !== 200) console.log('REG', rr.status, await rr.text());
    const uid = (await sql`SELECT id FROM users WHERE email = 'other@example.com'`)[0].id;
    await sql`DELETE FROM sessions WHERE user_id = ${uid}`; await sql`DELETE FROM deck_members WHERE user_id = ${uid}`;
    ok((await sql`SELECT 1 FROM passkeys WHERE user_id = ${uid}`).length >= 1, '(the account still has passkeys)');
    await sql`DELETE FROM decks WHERE owner_id = ${uid}`; await sql`DELETE FROM users WHERE id = ${uid}`;
    ok((await sql`SELECT 1 FROM passkeys WHERE user_id = ${uid}`).length === 0, 'deleting an account deletes its passkeys');
    ok((await sql`SELECT count(*)::int AS n FROM auth_challenges WHERE expires_at < now()`)[0].n >= 0, '(challenges table works)');
    await reset();
    let st = 0; for (let i = 0; i < 41; i++) st = (await post('/api/auth/passkey/login', { credential: {} })).status;
    ok(st === 429, 'passkey sign-in attempts are rate limited per address');
    await reset();
    const pp = JSON.parse(readFileSync('vercel.json', 'utf8')).headers[0].headers.find((h) => h.key === 'Permissions-Policy').value;
    ok(/publickey-credentials-get=\(self\)/.test(pp) && /publickey-credentials-create=\(self\)/.test(pp), 'Permissions-Policy lets this origin (only) use WebAuthn');
    ok(!/innerHTML|eval\(/.test(readFileSync('public/js/passkeys.js', 'utf8')), 'the browser helper builds no markup from data');
  }

  console.log('Review fixes: Google addresses Google does not host');
  {
    const gh = (who, claims) => env({ ALLOWED_OWNERS: 'owner@example.com,person@gmail.com,old@googlemail.com,worker@acme.io,pretend@corp.example' }, () => full({ email: who }, { claims }));
    ok(signedIn(await gh('person@gmail.com', { hd: undefined })), 'a gmail.com address is accepted without hd');
    ok(signedIn(await gh('old@googlemail.com', { hd: undefined })), 'a googlemail.com address is accepted without hd');
    ok(signedIn(await gh('worker@acme.io', { hd: 'acme.io' })), 'a Workspace account whose hd equals the address domain is accepted');
    ok(signedIn(await gh('worker@acme.io', { hd: 'ACME.io' })), '... the comparison ignores case');
    const r1 = await gh('pretend@corp.example', { hd: undefined });
    const t1 = await r1.text();
    ok(r1.status === 403 && !cookieOf(r1, '__Host-decks_session') && /Use an email code for this address/.test(t1) && /href="\/\?signin=1/.test(t1), 'a personal Google account with a non-Gmail address (no hd) is refused with a friendly "Use an email code" page and a way into email sign-in');
    ok(!/pretend@corp/.test(t1), '... the page does not echo the address');
    const r2 = await gh('pretend@corp.example', { hd: 'other.example' });
    ok(r2.status === 403 && !cookieOf(r2, '__Host-decks_session'), 'hd that is not the address domain is refused');
    const r3 = await gh('pretend@corp.example', { hd: 42 });
    ok(r3.status === 403 && !cookieOf(r3, '__Host-decks_session'), 'a non-string hd is refused');
    const r4 = await gh('x@gmail.com.evil.example', { hd: undefined });
    ok(r4.status === 403, 'a look-alike domain (gmail.com.evil.example) is not Gmail');
  }

  console.log('Review fixes: fresh sessions, alerts, cleanup, UV, cap');
  {
    const au = () => softAuthenticator({ alg: -7, origin: URL0, rpId: 'localhost' });
    const opts = async (cookie) => (await (await post('/api/auth/passkey/register-options', {}, cookie)).json()).publicKey;
    const regp = (cookie, cred) => post('/api/auth/passkey/register', { credential: cred }, cookie);
    const listOf2 = async (cookie) => (await (await get('/api/auth/passkey/list', cookie)).json()).passkeys;
    const age = (mins) => sql`UPDATE sessions SET created_at = now() - ${mins + ' minutes'}::interval WHERE user_id = (SELECT id FROM users WHERE email = 'fourth@example.com')`;
    const loginA = async (a, o = {}) => { const r = await post('/api/auth/passkey/login-options', {}); const pk = cookieOf(r, '__Host-decks_pk'); const oo = (await r.json()).publicKey; return post('/api/auth/passkey/login', { credential: a.get(oo, o) }, pk); };
    const F = await codeLogin('fourth@example.com');
    ok((await post('/api/auth/passkey/register-options', {}, F)).status === 200, 'a session that has just signed in may add a passkey');
    const pending = au().create(await opts(F));
    await age(11);
    const old = await post('/api/auth/passkey/register-options', {}, F);
    ok(old.status === 403 && (await old.json()).error === 'fresh', 'an older session (11 minutes) is refused with "fresh" (options)');
    const oldReg = await regp(F, pending);
    ok(oldReg.status === 403 && (await sql`SELECT 1 FROM passkeys WHERE user_id = ${(await sql`SELECT id FROM users WHERE email = 'fourth@example.com'`)[0].id}`).length === 0, '... and a registration finished after the session aged is refused too (nothing stored)');
    ok((await get('/api/auth/passkey/list', F)).status === 200 && (await post('/api/auth/passkey/rename', { id: 'x'.repeat(20), name: 'n' }, F)).status === 404, '(listing and renaming do not need a fresh session)');

    const F2 = await codeLogin('fourth@example.com');
    const a1 = au(); dev.mails.length = 0;
    ok((await regp(F2, a1.create(await opts(F2)))).status === 200, 'after signing in again, Add works');
    await new Promise((r) => setTimeout(r, 300));
    const mail = dev.mails.find((m) => m.to === 'fourth@example.com' && /passkey was added/i.test(m.subject));
    ok(!!mail && /Device:/.test(mail.text) && /Time:/.test(mail.text) && /remove it under Profile, Passkeys/i.test(mail.text), 'the account holder is emailed: device name, time, what to do if it was not them');
    await age(120);
    const pl = await loginA(a1); const PK = cookieOf(pl, '__Host-decks_session');
    ok(pl.status === 200 && (await post('/api/auth/passkey/register-options', {}, PK)).status === 200, 'a passkey sign-in counts as fresh');

    __setMailer(async () => { throw new Error('mail down'); });
    const a2 = au(); const r2 = await regp(PK, a2.create(await opts(PK)));
    __setMailer(async (m) => { dev.mails.push({ ...m, at: Date.now() }); });
    ok(r2.status === 200, 'a failing mail service does not fail the registration');

    const S1 = await codeLogin('fourth@example.com'); const S2 = await codeLogin('fourth@example.com');
    ok((await me(S1)).email === 'fourth@example.com' && (await me(S2)).email === 'fourth@example.com', '(two live sessions)');
    const rm = await post('/api/auth/passkey/remove', { id: a2.id }, S2);
    ok(rm.status === 200 && (await me(S2)).email === 'fourth@example.com' && !(await me(S1)).email && !(await me(PK)).email, 'removing a passkey revokes every OTHER session and keeps the current one');

    const S3 = await codeLogin('fourth@example.com');
    await post('/api/auth/logout', { everywhere: true }, S3);
    ok((await loginA(a1)).status === 200, 'signing out of all devices does not remove passkeys: they still sign in (the UI says so and offers to remove them)');

    const FU = await codeLogin('fourth@example.com');
    const noUv = au(); const ro = await opts(FU);
    ok((await regp(FU, noUv.create(ro, { flags: 0x01 | 0x40 }))).status === 400, 'registration without the UV flag is refused');
    ok((await sql`SELECT 1 FROM passkeys WHERE id = ${noUv.id}`).length === 0, '... and nothing is stored');
    const noUv2 = au(); await regp(FU, noUv2.create(await opts(FU)));
    const lo = await post('/api/auth/passkey/login-options', {}); const lpk = cookieOf(lo, '__Host-decks_pk'); const o = (await lo.json()).publicKey;
    ok(o.userVerification === 'required', 'sign-in options ask for required user verification');
    ok((await post('/api/auth/passkey/login', { credential: noUv2.get(o, { flags: 0x01 }) }, lpk)).status === 400, 'an assertion without the UV flag is refused');

    const CU = await codeLogin('fourth@example.com');
    for (const p of await listOf2(CU)) await post('/api/auth/passkey/remove', { id: p.id }, CU);
    const set = []; for (let i = 0; i < 14; i++) set.push(au().create(await opts(CU)));
    const results = await Promise.all(set.map((c) => regp(CU, c)));
    const uidF = (await sql`SELECT id FROM users WHERE email = 'fourth@example.com'`)[0].id;
    const n = (await sql`SELECT count(*)::int AS n FROM passkeys WHERE user_id = ${uidF}`)[0].n;
    ok(n === 10 && results.filter((x) => x.status === 200).length === 10 && results.filter((x) => x.status === 409).length === 4, 'fourteen parallel registrations store exactly ten (10 x 200, 4 x 409): ' + results.map((x) => x.status).join(' '));
    let blocked = false; try { await sql`INSERT INTO passkeys (id, user_id, public_key, alg, name) VALUES (${'z'.repeat(43)}, ${uidF}, 'k', -7, 'x')`; } catch (e) { blocked = /passkey cap/.test(e.message || ''); }
    ok(blocked, 'the database itself refuses an eleventh row (trigger): the cap is atomic, not only checked in the route');
  }

  console.log('CBOR decoder');
  {
    let crashes = 0; const { randomBytes } = await import('node:crypto');
    for (let i = 0; i < 3000; i++) { try { cborDecode(randomBytes(1 + (i % 60))); } catch (e) { if (!(e instanceof Error)) crashes++; } }
    ok(crashes === 0, 'random bytes decode or throw, never hang');
    let deep = false; try { cborDecode(Buffer.from('81'.repeat(50) + '00', 'hex')); } catch { deep = true; }
    ok(deep, 'nesting is bounded');
    let huge = false; try { cborDecode(Buffer.from('5a7fffffff', 'hex')); } catch { huge = true; }
    ok(huge, 'a huge declared length is refused');
  }
} finally {
  __setGoogle(null); await g.close(); await dev.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

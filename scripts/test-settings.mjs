// Profile, the viewer notice and the Pro list (no browser): node scripts/test-settings.mjs
// The notice's start answer per role, isAdmin and the Pro list, the account routes (profile, devices, notification default), session metadata
// (a coarse label and the country, never the IP or the user agent), the export (what is in it and what is not) and its limit, deleting an account
// (typed address, fresh sign-in, every cascade, the files, the audit trail) and the copy.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { startDev } from './dev.mjs';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';
import { db } from '../lib/db.js';
import { isAdmin, adminList } from '../lib/admin.js';
import { deviceLabel, sessionMeta } from '../lib/devices.js';
import { cleanDetails } from '../lib/audit.js';
import { ownerId } from '../lib/http.js';
import { EXPORT_LIMITS } from '../lib/export.js';
import { PRO_TIP, PRO_THANKS } from '../public/js/editor/pro.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = +process.env.TEST_PORT || 3118, URL0 = `http://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'owner@example.com,second@example.com,editor@example.com,viewer@example.com,leaver@example.com,keeper@example.com,fresh@example.com', OWNER_KEY: 'owner-key-owner-key-owner-key-1234' } });
process.env.ADMIN_EMAILS = 'owner@example.com';   // the admin list is ADMIN_EMAILS alone: there is no fallback
const sql = dev.sql; await db();
const J = { 'Content-Type': 'application/json', Origin: URL0 };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const sha = (b) => createHash('sha256').update(b).digest('hex');
const reset = () => sql`DELETE FROM rate_limits`;
const env = async (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};

/* a signed-in person without the email dance (a session row; `age` makes the sign-in older than the 10 minute fresh window) */
async function person(email, { name = null, age = '1 minute', device = null, country = null } = {}) {
  const [u] = await sql`INSERT INTO users (email, name, name_set_at) VALUES (${email}, ${name}, ${name ? new Date() : null}) ON CONFLICT (email) DO UPDATE SET name = COALESCE(EXCLUDED.name, users.name), name_set_at = COALESCE(EXCLUDED.name_set_at, users.name_set_at) RETURNING id`;
  await sql`UPDATE deck_members SET user_id = ${u.id} WHERE email = ${email} AND user_id IS NULL`;
  return { email, id: u.id, ...(await session(u.id, { age, device, country })) };
}
async function session(userId, { age = '1 minute', device = null, country = null } = {}) {
  const raw = randomBytes(32).toString('base64url');
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at, created_at, device, country) VALUES (${sha(raw)}, ${userId}, now() + interval '1 day', now() - ${age}::interval, ${device}, ${country})`;
  return { cookie: `__Host-decks_session=${raw}`, hash: sha(raw) };
}
const call = (who, method, path, body, extra = {}) => fetch(URL0 + path, { method, headers: { ...J, ...(who ? { Cookie: who.cookie } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
const get = (who, path, extra = {}) => fetch(URL0 + path, { headers: { ...(who ? { Cookie: who.cookie } : {}), ...extra } });
const me = async (who) => (await get(who, '/api/auth/me')).json();
const IMG = WEBP(40, 30), AID = sha(IMG).slice(0, 32);
const deckJson = (title = 'Settings deck') => ({ title, theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 40, h: 30, type: 'image/webp', size: IMG.length } },
  slides: [{ id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'fade', duration: 1000 }, steps: [], notes: 'my private speaker notes' }, { id: 's1', type: 'statement', lines: ['Second'], align: 'left', size: 'm', title: 'Two', hotspots: [], steps: [], transition: { effect: 'fade', duration: 800 }, notes: '' }] });
async function makeDeck(owner, { general = 'restricted', title } = {}) {
  const r = await call(owner, 'POST', '/api/decks', {}); const id = (await r.json()).id;
  await fetch(`${URL0}/api/decks/${id}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
  const doc = new Y.Doc(); applyJson(doc, deckJson(title));
  await fetch(`${URL0}/api/decks/${id}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
  if (general !== 'restricted') await call(owner, 'PATCH', `/api/decks/${id}`, { general });
  return id;
}
const share = (owner, id, emails, role) => call(owner, 'POST', `/api/decks/${id}/members`, { emails, role, notify: false });
const key = () => randomBytes(16).toString('base64url');
const start = (who, id, extra = {}, body = {}) => fetch(`${URL0}/api/v`, { method: 'POST', headers: { ...J, 'User-Agent': UA, ...(who ? { Cookie: who.cookie } : {}), ...extra }, body: JSON.stringify({ t: 'start', d: id, k: key(), ...body }) });
const auditOf = (action) => sql`SELECT * FROM audit_log WHERE action = ${action} ORDER BY id`;

try {
  const owner = await person('owner@example.com', { name: 'Olu Owner' });

  console.log('the notice: what /api/v answers, per role');
  {
    const open = await makeDeck(owner, { general: 'link_view' });
    const priv = await makeDeck(owner);
    const ed = await person('editor@example.com'), vw = await person('viewer@example.com'), stranger = await person('second@example.com');
    await share(owner, priv, ['editor@example.com'], 'edit'); await share(owner, priv, ['viewer@example.com'], 'view');
    await reset();
    const a = await (await start(null, open)).json();
    ok(a.track === true && !!a.tok && a.why === undefined && Object.keys(a).sort().join() === 'n,tok,track,ttl', 'an anonymous viewer of an open deck: tracked, the answer has exactly the fields it always had');
    const o = await (await start(owner, open)).json();
    ok(o.track === false && o.why === 'own', 'the owner opening their own deck: not tracked, and the answer says why (so the page can show the preview notice)');
    const e = await (await start(ed, priv)).json();
    ok(e.track === false && e.why === 'own', 'an editor: the same');
    const v = await (await start(vw, priv)).json();
    ok(v.track === true && v.why === undefined, 'an invited viewer is tracked like any viewer (they see the normal notice)');
    const s = await (await start(stranger, open)).json();
    ok(s.track === true && s.why === undefined, 'a signed-in stranger on an open deck is tracked: nothing says anything about members');
    // nothing an anonymous request can do produces "own": not a bot, not a closed deck, not a bad key
    const closed = await (await start(null, priv)).json();
    ok(closed.track === false && closed.why === 'none', 'an anonymous request for a private deck: the unchanged "none"');
    const bot = await (await start(owner, open, { 'User-Agent': 'curl/8.0' })).json();
    ok(bot.track === false && bot.why === 'bot', 'a bot stays silent: its reason is "bot", even with the owner\'s cookie');
    const dnt = await (await start(owner, open, { DNT: '1' })).json();
    ok(dnt.track === false && dnt.why === 'dnt', 'Do Not Track in the header: "dnt" (the browser says so itself), not "own"');
    const gate = await (await start(null, open, {}, { l: 'x'.repeat(28) })).json();
    ok(gate.why !== 'own', 'a made-up link is never "own"');
    ok((await sql`SELECT count(*)::int AS n FROM visits WHERE deck_id IN (${open}, ${priv}) AND user_id = ${owner.id}`)[0].n === 0, 'no visit row for the owner or the editor');
    const src = readFileSync('public/js/player/track.js', 'utf8');
    ok(/Your browser asked not to be tracked, so nothing is recorded/.test(src) && /Preview: viewers see a notice here\. Your own views aren't counted/.test(src), 'the client carries both new sentences');
    ok(/why === 'own'/.test(src) && !/fetch\('\/api\/v'[^)]*\)[^;]*dnt/.test(src), 'the preview comes from the server\'s answer; the Do Not Track notice sends nothing');
    const gz = (await import('node:zlib')).gzipSync(src).length;
    ok(gz <= 3072, `the analytics client is still within 3 KB gzipped (${gz} bytes)`);
  }

  console.log('admins and the Pro list');
  {
    ok(adminList().join() === 'owner@example.com' && isAdmin({ email: 'owner@example.com' }) && !isAdmin({ email: 'second@example.com' }) && !isAdmin(null) && !isAdmin({}), 'ADMIN_EMAILS lists the admin; nobody else is one');
    await env({ ADMIN_EMAILS: undefined }, async () => { ok(adminList().length === 0 && !isAdmin({ email: 'owner@example.com' }) && !isAdmin({ email: 'second@example.com' }), 'ADMIN_EMAILS unset: nobody is an admin, not even the first ALLOWED_OWNERS address (no fallback)'); });
    await env({ ADMIN_EMAILS: ' Second@Example.com , Owner@example.com ' }, async () => {
      ok(adminList().join() === 'second@example.com,owner@example.com' && isAdmin({ email: 'SECOND@example.com' }) && isAdmin({ email: 'owner@example.com' }), 'ADMIN_EMAILS: comma separated, trimmed and lowercased; it replaces the fallback entirely');
    });
    await env({ ADMIN_EMAILS: 'someone.else@example.com' }, async () => { ok(!isAdmin({ email: 'owner@example.com' }), 'once ADMIN_EMAILS is set the ALLOWED_OWNERS fallback no longer applies'); });
    await env({ ADMIN_EMAILS: '' }, async () => { ok(adminList().length === 0 && !isAdmin({ email: 'owner@example.com' }), 'ADMIN_EMAILS set to nothing: no admins at all'); });
    ok(!isAdmin({ email: ['owner@example.com'] }) && !isAdmin({ email: { toString: () => 'owner@example.com' } }), 'only a string address counts');
    const other = await person('keeper@example.com');
    ok((await me(owner)).admin === true && (await me(other)).admin === false && (await me(null)).admin === false, '/api/auth/me tells a person whether THEY are an admin (never anybody else; an anonymous caller gets false)');
    await reset();
    ok((await (await get(owner, '/api/decks/waitlist')).json()).admin === true && (await (await get(other, '/api/decks/waitlist')).json()).admin === false, 'the Pro list answer carries admin for the caller only');
    const aj = await (await call(owner, 'POST', '/api/decks/waitlist', {})).json();
    ok(aj.listed === false && aj.admin === true && (await sql`SELECT 1 FROM pro_waitlist WHERE user_id = ${owner.id}`).length === 0, 'an admin cannot join (the button is hidden, and a direct POST adds nothing)');
    const j1 = await (await call(other, 'POST', '/api/decks/waitlist', {})).json(), j2 = await (await call(other, 'POST', '/api/decks/waitlist', {})).json();
    ok(j1.listed && j2.listed && (await sql`SELECT count(*)::int AS n FROM pro_waitlist WHERE user_id = ${other.id}`)[0].n === 1, 'anybody else joins once (idempotent); the place on the list is stored, nothing is sent');
    ok(dev.mails.every((m) => !/Pro/i.test(m.subject)), 'joining sends no email: the promise is kept by storing it');
    const deck = await makeDeck(owner), deck2 = await makeDeck(other);
    ok((await (await get(owner, `/api/decks/${deck}/analytics`)).json()).pro.admin === true && (await (await get(other, `/api/decks/${deck2}/analytics`)).json()).pro.admin === false, 'the analytics answer carries pro.admin too');
    ok(PRO_THANKS === "Thanks! We'll email you when Pro launches. Analytics stays free during the beta." && PRO_TIP === "Pro is coming: custom branding, removing the Decks badge, named links with email gates and more. Analytics is free while we're in beta.", 'the Pro copy is exactly as written');
    const a = readFileSync('public/js/editor/analytics.js', 'utf8'), p = readFileSync('public/js/editor/pro.js', 'utf8'), t = readFileSync('public/js/ui/tip.js', 'utf8');
    ok(/proControls/.test(a) && !/You're on the list/.test(a + p) && /role', 'tooltip'/.test(t) && /aria-describedby/.test(t) && /aria-expanded/.test(t) && /Escape/.test(t) && /pointerType === 'mouse'/.test(t), 'the badge is a button with a tooltip role, aria-describedby, aria-expanded, Escape and tap (not title= only)');
  }

  console.log('sessions record a coarse device and the country, never the IP or the user agent');
  {
    ok(deviceLabel(UA) === 'Chrome on Windows' && deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1') === 'Safari on iOS'
      && deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0') === 'Edge on macOS' && deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36') === 'Chrome on Android'
      && deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0') === 'Firefox on Linux' && deviceLabel('') === 'Unknown device' && deviceLabel(undefined) === 'Unknown device' && deviceLabel('weird agent') === 'Unknown device', 'the label is "Browser on System", or "Unknown device"');
    ok(!/[<>"'&]/.test(deviceLabel('<script>alert(1)</script> Chrome/1 Windows')) && deviceLabel('<script>Chrome/1 Windows').length < 30, 'whatever a client sends, the label is built from fixed words only');
    ok(sessionMeta({ headers: { 'user-agent': UA, 'x-vercel-ip-country': 'gh' } }).country === 'GH' && sessionMeta({ headers: { 'x-vercel-ip-country': 'XX' } }).country === null && sessionMeta(undefined).device === null, 'the country is a two letter code (XX and T1 are nothing)');
    // a real sign-in
    await reset(); dev.mails.length = 0;
    const r = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: { ...J, 'User-Agent': UA, 'x-vercel-ip-country': 'GH', 'x-real-ip': '203.0.113.9' }, body: JSON.stringify({ email: 'fresh@example.com' }) });
    const pre = /__Host-decks_pre=([\w-]+)/.exec(r.headers.get('set-cookie'))[1];
    const code = dev.mails.find((m) => m.to === 'fresh@example.com').text.match(/Your code: (\d{6})/)[1];
    const c = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { ...J, 'User-Agent': UA, 'x-vercel-ip-country': 'GH', 'x-real-ip': '203.0.113.9', Cookie: `__Host-decks_pre=${pre}` }, body: JSON.stringify({ email: 'fresh@example.com', code }) });
    const who = { cookie: c.headers.get('set-cookie').split(';')[0] };
    const row = (await sql`SELECT * FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = 'fresh@example.com'`)[0];
    ok(c.status === 200 && row.device === 'Chrome on Windows' && row.country === 'GH' && row.last_seen_at !== null, 'a sign-in stores "Chrome on Windows", GH and when it was last used');
    const flat = JSON.stringify(row);
    ok(!/Mozilla|AppleWebKit|203\.0\.113/.test(flat) && !flat.includes(who.cookie.split('=')[1]), 'no user agent, no IP address and no cookie value is stored in the session row');
    ok(!/Mozilla|AppleWebKit|203\.0\.113/.test(JSON.stringify(await sql`SELECT * FROM audit_log`)), '...nor in the security log');
    // last_seen_at: at most one write per 10 minutes
    await sql`UPDATE sessions SET last_seen_at = now() - interval '3 minutes' WHERE token_hash = ${sha(who.cookie.split('=')[1])}`;
    const t3 = (await sql`SELECT last_seen_at FROM sessions WHERE token_hash = ${sha(who.cookie.split('=')[1])}`)[0].last_seen_at;
    await get(who, '/api/auth/me');
    ok(+(await sql`SELECT last_seen_at FROM sessions WHERE token_hash = ${sha(who.cookie.split('=')[1])}`)[0].last_seen_at === +t3, 'used again within 10 minutes: no write');
    await sql`UPDATE sessions SET last_seen_at = now() - interval '11 minutes' WHERE token_hash = ${sha(who.cookie.split('=')[1])}`;
    await get(who, '/api/auth/me');
    ok(Date.now() - +(await sql`SELECT last_seen_at FROM sessions WHERE token_hash = ${sha(who.cookie.split('=')[1])}`)[0].last_seen_at < 5000, 'after 10 minutes the next request records it');
    await sql`UPDATE sessions SET last_seen_at = NULL WHERE token_hash = ${sha(who.cookie.split('=')[1])}`;
    await get(who, '/api/auth/me');
    ok((await sql`SELECT last_seen_at FROM sessions WHERE token_hash = ${sha(who.cookie.split('=')[1])}`)[0].last_seen_at !== null, 'an older session with no last-used time gets one');
  }

  console.log('the account routes');
  {
    await sql`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email IN ('second@example.com', 'editor@example.com'))`;
    const a = await person('second@example.com', { name: 'Sam Second', device: 'Chrome on Windows', country: 'GH', age: '3 days' });
    const a2 = await session(a.id, { device: 'Safari on iOS', country: 'GB', age: '2 days' });
    const a3 = await session(a.id, { age: '1 day' });   // an older session: nothing recorded
    const b = await person('editor@example.com', { device: 'Firefox on Linux', country: 'US' });
    await reset();
    ok((await get(null, '/api/auth/account')).status === 401 && (await get(null, '/api/auth/sessions')).status === 401, 'signed out: 401');
    const acc = await (await get(a, '/api/auth/account')).json();
    ok(acc.email === 'second@example.com' && acc.name === 'Sam Second' && acc.nameSet === true && acc.notifyMode === 'links' && acc.google.used === false && acc.pro.listed === false && acc.pro.admin === false && acc.fresh === false, 'GET account: the profile, the default, Google not used, Pro not joined, an older sign-in');
    const list = await (await get(a, '/api/auth/sessions')).json();
    ok(list.sessions.length === 3 && list.sessions[0].current === true && list.sessions.filter((s) => s.current).length === 1, 'the list has this account\'s three sessions, this device first and marked');
    ok(list.sessions.some((s) => s.device === 'Unknown device' && s.country === null) && list.sessions.some((s) => s.device === 'Safari on iOS' && s.country === 'GB'), 'an older session shows as "Unknown device"');
    ok(!JSON.stringify(list).includes(a.hash) && list.sessions.every((s) => /^[0-9a-f]{24}$/.test(s.id) && !('token_hash' in s)), 'sessions are named by a 24 character id, never the stored hash or the cookie');
    ok(!JSON.stringify(list).includes('Firefox on Linux') && (await (await get(b, '/api/auth/sessions')).json()).sessions.length === 1, 'the list is scoped to the signed-in user: nobody else\'s device appears');
    ok((await call(a, 'POST', '/api/auth/sessions', { others: true }, { Origin: 'https://evil.example' })).status === 403 && (await fetch(URL0 + '/api/auth/sessions', { method: 'POST', headers: { Origin: URL0, Cookie: a.cookie, 'Content-Type': 'text/plain' }, body: '{"others":true}' })).status === 403, 'CSRF: a foreign Origin or a non-JSON content type is refused');
    const bSid = (await (await get(b, '/api/auth/sessions')).json()).sessions[0].id, cur = list.sessions[0].id;
    ok((await call(a, 'POST', '/api/auth/sessions', { id: bSid })).status === 404 && (await sql`SELECT revoked_at FROM sessions WHERE left(token_hash, 24) = ${bSid}`)[0].revoked_at === null, 'cannot sign out somebody else\'s session (404, nothing changes)');
    ok((await call(a, 'POST', '/api/auth/sessions', { id: cur })).status === 404 && (await me(a)).email === 'second@example.com', 'cannot "sign out" the session that is asking (use Sign out): 404');
    ok((await call(a, 'POST', '/api/auth/sessions', { id: 'zz' })).status === 404 && (await call(a, 'POST', '/api/auth/sessions', { id: 5 })).status === 400 && (await call(a, 'POST', '/api/auth/sessions', {})).status === 400, 'a malformed id is refused');
    const other = list.sessions.find((s) => s.device === 'Safari on iOS');
    const one = await call(a, 'POST', '/api/auth/sessions', { id: other.id });
    const oj = await one.json();
    ok(one.status === 200 && oj.sessions.length === 2 && (await me({ cookie: a2.cookie })).email === null && (await me(a)).email === 'second@example.com', 'signing one other device out ends exactly that session; this one stays');
    ok((await auditOf('auth.session_revoked')).some((r) => r.details.scope === 'one' && r.actor_user_id === a.id), 'the revoke is in the security log (scope: one)');
    const all = await call(a, 'POST', '/api/auth/sessions', { others: true });
    ok(all.status === 200 && (await all.json()).sessions.length === 1 && (await me({ cookie: a3.cookie })).email === null && (await me(a)).email === 'second@example.com' && (await me(b)).email === 'editor@example.com', 'sign out of all other devices: every other session of this account, not this one, not anybody else\'s');
    ok((await auditOf('auth.session_revoked')).some((r) => r.details.scope === 'others'), '...and it is logged (scope: others)');
    // the notification default
    ok((await call(a, 'POST', '/api/auth/prefs', { notifyMode: 'sometimes' })).status === 400 && (await call(a, 'POST', '/api/auth/prefs', {})).status === 400, 'the default must be one of the four modes');
    const q1 = await makeDeck(a), q2 = await makeDeck(a);
    ok((await sql`SELECT 1 FROM deck_settings WHERE deck_id = ${q1}`).length === 0, 'with the default on, a new deck has no settings row (on is the default)');
    const sv = await call(a, 'POST', '/api/auth/prefs', { notifyMode: 'off' });
    ok(sv.status === 200 && (await sv.json()).notifyMode === 'off' && (await (await get(a, '/api/auth/account')).json()).notifyMode === 'off', 'turning the default off is saved');
    const q3 = await makeDeck(a);
    ok((await sql`SELECT notify_mode FROM deck_settings WHERE deck_id = ${q3}`)[0]?.notify_mode === 'off' && (await (await get(a, `/api/decks/${q3}/settings`)).json()).mode === 'off', 'a deck made afterwards starts with "Email me when someone views" off');
    ok((await sql`SELECT 1 FROM deck_settings WHERE deck_id IN (${q1}, ${q2}) AND notify_mode = 'off'`).length === 0 && (await (await get(a, `/api/decks/${q1}/settings`)).json()).mode === 'links', 'existing decks are not changed');
    await call(a, 'PATCH', `/api/decks/${q3}/settings`, { mode: 'every' });
    ok((await (await get(a, `/api/decks/${q3}/settings`)).json()).mode === 'every', 'the per-deck mode in Share still works');
    await call(a, 'POST', '/api/auth/prefs', { notifyMode: 'links' });
    const q4 = await makeDeck(a);
    ok((await sql`SELECT 1 FROM deck_settings WHERE deck_id = ${q4}`).length === 0 && (await auditOf('settings.notify_default_changed')).length === 2, 'turning it back on: new decks start on again; each change is logged once');
    ok((await sql`SELECT count(*)::int AS n FROM deck_settings WHERE deck_id = ${q4}`)[0].n === 0 && JSON.stringify(cleanDetails('settings.notify_default_changed', { mode: 'daily', email: 'x@y.z' })) === '{"mode":"daily"}', 'the log carries the mode and nothing else');
    // names: the existing route, a new source
    const nm = await call(a, 'POST', '/api/auth/name', { name: 'Sam S Second', source: 'account' });
    ok(nm.status === 200 && (await nm.json()).name === 'Sam S Second' && (await sql`SELECT details FROM audit_log WHERE action = 'account.renamed' ORDER BY id DESC LIMIT 1`)[0].details.source === 'account', 'renaming from Profile uses the name route and its rules (source "account")');
    ok((await call(a, 'POST', '/api/auth/name', { name: 'http://evil.example', source: 'account' })).status === 400, 'with the same validation');
    // Google: from the log
    await sql`INSERT INTO audit_log (actor_user_id, actor_kind, action, details) VALUES (${a.id}, 'user', 'auth.signin', '{"method":"google"}')`;
    ok((await (await get(a, '/api/auth/account')).json()).google.used === true && (await (await get(b, '/api/auth/account')).json()).google.used === false, '"signed in with Google" comes from this account\'s own sign-in log');
    // rate limits
    await reset();
    let n429 = 0; for (let i = 0; i < 62; i++) if ((await call(a, 'POST', '/api/auth/prefs', { notifyMode: 'links' })).status === 429) n429++;
    ok(n429 === 2, 'writes are rate limited per account (60 an hour)');
  }

  console.log('the export');
  {
    await reset();
    const o = await person('owner@example.com'); const sh = await person('keeper@example.com'); const ed = await person('editor@example.com');
    const mine = await makeDeck(o, { general: 'link_view', title: 'Quarterly plan' });
    const theirs = await makeDeck(sh, { title: 'Keeper private deck' });
    await share(o, mine, ['editor@example.com'], 'edit'); await share(sh, theirs, ['owner@example.com'], 'view');
    await call(o, 'POST', `/api/decks/${mine}/links`, { name: 'For Acme', askEmail: true });
    const link = (await sql`SELECT * FROM deck_links WHERE deck_id = ${mine}`)[0];
    await sql`INSERT INTO passkeys (id, user_id, public_key, alg, name) VALUES ('pkid-export-0000000001', ${o.id}, 'PUBLICKEYMATERIAL', -7, 'My laptop')`;
    await sql`INSERT INTO visits (id, deck_id, visitor_key, viewer_email, country, device, n_slides, slide_ids, active_ms) VALUES ('vexport00000000a1', ${mine}, 'k1k1k1k1k1k1k1k1k1k1k1', 'typed@stranger.example', 'GH', 'phone', 2, 's0 s1', 9000), ('vexport00000000a2', ${mine}, 'k2k2k2k2k2k2k2k2k2k2k2', NULL, 'GB', 'desktop', 2, 's0 s1', 4000)`;
    const r = await call(o, 'POST', '/api/auth/export', {});
    const txt = await r.text(), j = JSON.parse(txt);
    ok(r.status === 200 && /attachment; filename="decks-data\.json"/.test(r.headers.get('content-disposition')) && /no-store/.test(r.headers.get('cache-control')), 'POST export: a JSON download that is never cached');
    const D = j.decks.find((x) => x.id === mine);
    ok(j.account.email === 'owner@example.com' && j.format === 'decks-export-1' && j.decks.every((x) => x.id !== theirs) && D?.title === 'Quarterly plan', 'the account and the decks the person owns (not the one shared with them)');
    ok(D.content?.slides?.length === 2 && JSON.stringify(D.content).includes('my private speaker notes'), 'the deck content with its speaker notes (it is theirs)');
    ok(D.members.length === 1 && D.members[0].email === 'editor@example.com' && D.members[0].role === 'edit', 'who each deck is shared with');
    ok(D.links.length === 1 && D.links[0].name === 'For Acme' && D.links[0].asksEmail === true, 'named links by name and state');
    ok(D.analytics.opens === 2 && D.analytics.uniqueViewers === 2 && D.analytics.countries.length === 2 && D.analytics.devices.length === 2 && D.analytics.totalViewingSeconds === 13, 'analytics as aggregates: counts, countries, device kinds');
    ok(j.passkeys.length === 1 && j.passkeys[0].name === 'My laptop' && j.sessions.length >= 1 && j.sessions.some((s) => s.thisDevice === true), 'passkey names and dates, and sessions');
    ok(!txt.includes('typed@stranger.example') && !txt.includes('k1k1k1k1k1k1k1k1k1k1k1'), 'no address a viewer typed at a gate, and no viewer key');
    ok(!txt.includes('PUBLICKEYMATERIAL') && !txt.includes('pkid-export-0000000001') && !txt.includes(link.id) && !/token_hash|code_hash|public_key|SESSION_SECRET/.test(txt) && !txt.includes(o.hash) && !txt.includes(o.cookie.split('=')[1]), 'no passkey key or id, no link id or secret, no session hash or cookie');
    ok(!txt.includes('keeper@example.com') && !txt.includes('Keeper private deck') && j.sharedWithYou.length === 1 && j.sharedWithYou[0].deckId === theirs && Object.keys(j.sharedWithYou[0]).sort().join() === 'deckId,role,since', 'decks shared with them: the id and role only, nothing of the other person\'s deck or address');
    ok(!/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(txt.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '')) && !/Mozilla/.test(txt), 'no IP address and no user agent');
    const ex = await auditOf('account.exported');
    ok(ex.length === 1 && ex[0].actor_user_id === o.id && Object.keys(ex[0].details).length === 0, 'the export is audited (who and when, not what)');
    ok(Array.isArray(j.securityLog) && j.securityLog.every((x) => !('actor' in x) && !('details' in x)), 'the security log part holds the person\'s own entries: when, what, country, device');
    await call(o, 'POST', '/api/auth/export', {}); await call(o, 'POST', '/api/auth/export', {});
    ok((await call(o, 'POST', '/api/auth/export', {})).status === 429 && (await call(ed, 'POST', '/api/auth/export', {})).status === 200, 'limited to 3 a day per account (the 4th is 429); another account is not affected');
    ok((await get(o, '/api/auth/export')).status === 405 && (await call(null, 'POST', '/api/auth/export', {})).status === 401 && (await call(o, 'POST', '/api/auth/export', {}, { Origin: 'https://evil.example' })).status === 403, 'GET is refused, signed out is 401, a foreign Origin is 403');
    // the size budget: a deck that does not fit is listed without content, never silently dropped
    const { EXPORT_BUDGET, EXPORT_LIMITS } = await import('../lib/export.js');
    ok(EXPORT_BUDGET < 4_500_000 && EXPORT_LIMITS.body < 4_500_000, 'the budgets stay under the 4.5 MB a function may answer with');
  }

  console.log('deleting an account');
  {
    await reset(); dev.mails.length = 0;
    const L = await person('leaver@example.com', { name: 'Lea Ver', device: 'Chrome on Windows' });
    const L2 = await session(L.id, { device: 'Safari on iOS' });
    const K = await person('keeper@example.com');
    const E = await person('editor@example.com');
    const d1 = await makeDeck(L, { general: 'link_view', title: 'Leaver one' }), d2 = await makeDeck(L, { title: 'Leaver two' });
    const kd = await makeDeck(K, { title: 'Keeper deck' });
    await share(L, d1, ['editor@example.com'], 'edit'); await share(K, kd, ['leaver@example.com'], 'edit');
    // the leaver edits the keeper's deck (an update with their user id) and opened it at an email gate once
    const doc = new Y.Doc(); applyJson(doc, deckJson('Keeper deck')); doc.getMap('deck')?.set?.('x', 1);
    await sql`INSERT INTO deck_updates (deck_id, n, update, user_id) VALUES (${kd}, 99, ${Buffer.from([0])}, ${L.id})`;
    await sql`INSERT INTO visits (id, deck_id, visitor_key, viewer_email, n_slides, slide_ids) VALUES ('vleaver0000000001', ${kd}, 'kLeaverLeaverLeaverLea', 'leaver@example.com', 1, 's0')`;
    await sql`INSERT INTO pro_waitlist (user_id) VALUES (${L.id})`;
    await sql`INSERT INTO passkeys (id, user_id, public_key, alg, name) VALUES ('pkid-leaver-00000000001', ${L.id}, 'PK', -7, 'Phone')`;
    await sql`INSERT INTO login_tokens (id, email, code_hash, expires_at) VALUES ('lt-leaver-0001', 'leaver@example.com', 'x', now() + interval '5 minutes')`;
    await sql`INSERT INTO product_events (user_id, name, props) VALUES (${L.id}, 'signed_in', '{"method":"email"}')`;
    await call(L, 'POST', '/api/auth/name', { name: 'Lea Ver', source: 'account' });
    await sleep(150);
    // legacy: a deck published before accounts, never moved
    const oid = ownerId('leaver@example.com'), lid = key().slice(0, 16).replace(/[^A-Za-z0-9_-]/g, 'a');
    await dev.store.put(`decks/${lid}/deck.json`, '{}'); await dev.store.put(`decks/${lid}/meta.json`, JSON.stringify({ owner: oid })); await dev.store.put(`owners/${oid}/${lid}`, '1');
    const blobsOf = (id) => [...dev.priv.files.keys()].filter((p) => p.startsWith(`decks/${id}/`));
    ok(blobsOf(d1).length === 1 && blobsOf(d2).length === 1 && blobsOf(kd).length === 1, '(setup: each deck has its image in the private store)');

    ok((await call(null, 'POST', '/api/auth/delete', { email: 'leaver@example.com' })).status === 401 && (await call(L, 'POST', '/api/auth/delete', { email: 'leaver@example.com' }, { Origin: 'https://evil.example' })).status === 403 && (await get(L, '/api/auth/delete')).status === 405, 'signed out 401, foreign Origin 403, GET 405');
    const bad = await call(L, 'POST', '/api/auth/delete', { email: 'someone.else@example.com' });
    ok(bad.status === 400 && (await bad.json()).error === 'email' && (await sql`SELECT 1 FROM users WHERE id = ${L.id}`).length === 1, 'the typed address must be this account\'s: otherwise nothing happens');
    ok((await call(L, 'POST', '/api/auth/delete', {})).status === 400 && (await call(L, 'POST', '/api/auth/delete', { email: ['leaver@example.com'] })).status === 400, '...and it must be there, as a string');
    // an older sign-in: confirm it is you first
    await sql`UPDATE sessions SET created_at = now() - interval '2 hours' WHERE token_hash = ${L.hash}`;
    const stale = await call(L, 'POST', '/api/auth/delete', { email: 'leaver@example.com' });
    ok(stale.status === 403 && (await stale.json()).error === 'fresh' && (await sql`SELECT 1 FROM users WHERE id = ${L.id}`).length === 1 && blobsOf(d1).length === 1, 'a sign-in older than 10 minutes is refused with "fresh", and nothing is deleted');
    await sql`UPDATE sessions SET created_at = now() - interval '1 minute' WHERE token_hash = ${L.hash}`;
    // a failing store must not keep an account from being deleted: the folder is left for the daily cleanup
    const realDel = dev.priv.del; let failed = 0;
    dev.priv.del = async (paths) => { if (paths.some((p) => p.startsWith(`decks/${d2}/`))) { failed++; throw new Error('blob down'); } return realDel.call(dev.priv, paths); };
    const keepAudit = (await sql`SELECT count(*)::int AS n FROM audit_log WHERE actor_user_id = ${L.id}`)[0].n;
    const r = await call(L, 'POST', '/api/auth/delete', { email: ' Leaver@Example.com ' });
    dev.priv.del = realDel;
    const rj = await r.json();
    ok(r.status === 200 && rj.ok === true && rj.decks === 2, 'the typed address matches in any case, with the sign-in fresh: deleted (2 decks)');
    ok(/Max-Age=0/.test(r.headers.get('set-cookie') || '') && /cache/.test(r.headers.get('clear-site-data') || ''), 'the cookie is cleared and the browser is told to forget its caches');
    ok((await sql`SELECT 1 FROM users WHERE id = ${L.id}`).length === 0 && (await me(L)).email === null && (await me({ cookie: L2.cookie })).email === null, 'the account is gone and every session with it');
    ok((await sql`SELECT 1 FROM decks WHERE owner_id = ${L.id} OR id IN (${d1}, ${d2})`).length === 0 && (await sql`SELECT 1 FROM deck_members WHERE deck_id IN (${d1}, ${d2})`).length === 0 && (await sql`SELECT 1 FROM deck_updates WHERE deck_id IN (${d1}, ${d2})`).length === 0, 'their decks, members and update logs are gone');
    ok(blobsOf(d1).length === 0, 'the files of a deck are removed from the private store');
    ok(failed === 1 && blobsOf(d2).length === 1 && (await sql`SELECT 1 FROM decks WHERE id = ${d2}`).length === 0, 'a store that fails does not block the deletion: the row is gone and the files are left for the daily image cleanup');
    const { cleanupImages } = await import('../lib/cleanup.js');
    for (const [k, f] of dev.priv.files) if (k.startsWith(`decks/${d2}/`)) f.at = Date.now() - 2 * 86400_000;
    await cleanupImages();
    ok(blobsOf(d2).length === 0 && blobsOf(kd).length === 1, '...and that cleanup removes them once they are a day old (and leaves other people\'s decks alone)');
    ok([...dev.store.files.keys()].filter((p) => p.includes(lid) || p.includes(oid)).length === 0, 'a deck published before accounts, and the owner index, are removed from the public store (a new sign-in would bring them back)');
    ok((await sql`SELECT 1 FROM passkeys WHERE id = 'pkid-leaver-00000000001'`).length === 0 && (await sql`SELECT 1 FROM pro_waitlist`).filter((x) => x.user_id === L.id).length === 0 && (await sql`SELECT 1 FROM login_tokens WHERE email = 'leaver@example.com'`).length === 0, 'passkeys, the Pro list entry and unused sign-in codes are gone');
    ok((await sql`SELECT 1 FROM deck_members WHERE email = 'leaver@example.com'`).length === 0 && (await sql`SELECT 1 FROM decks WHERE id = ${kd}`).length === 1 && (await (await get(K, `/api/decks/${kd}`)).json()).members.length === 0, 'on decks other people own: they stay with their owners, and the address is no longer in the member list');
    ok((await sql`SELECT viewer_email, user_id FROM visits WHERE id = 'vleaver0000000001'`)[0].viewer_email === null && (await sql`SELECT user_id FROM deck_updates WHERE deck_id = ${kd} AND n = 99`).every((x) => x.user_id === null) && (await sql`SELECT 1 FROM deck_updates WHERE deck_id = ${kd} AND n = 99`).length === 1, 'the address they typed at an email gate and their authorship of edits are removed; the edits stay');
    ok((await sql`SELECT user_id FROM product_events WHERE name = 'signed_in' ORDER BY id DESC LIMIT 1`)[0].user_id === null, 'usage counts stay, anonymous');
    const rows = await sql`SELECT * FROM audit_log`, all = JSON.stringify(rows);
    ok(!all.includes(L.id) && !all.includes('leaver@example.com'), 'the security log holds neither the id nor the address of the deleted account');
    const started = rows.filter((x) => x.action === 'account.deletion_started'), gone = rows.filter((x) => x.action === 'account.deleted');
    ok(started.length === 1 && started[0].actor_user_id === null && /^deleted user #/.test(started[0].actor_label) && gone.length === 1 && gone[0].actor_kind === 'system' && gone[0].target_id === started[0].actor_label, 'audited: "deletion started" by "deleted user #…" (the trigger anonymised the actor) and the system\'s "account deleted"');
    ok((await sql`SELECT count(*)::int AS n FROM audit_log WHERE actor_label = ${started[0].actor_label}`)[0].n === keepAudit + 1, 'the account\'s earlier log rows carry the same anonymous label');
    await sleep(200);
    const mail = dev.mails.find((m) => m.to === 'leaver@example.com' && /deleted/i.test(m.subject));
    ok(!!mail && /Hi Lea,/.test(mail.text), 'a confirmation goes to the address (the alarm if it was not them)');
    ok((await me(K)).email === 'keeper@example.com' && (await me(E)).email === 'editor@example.com' && (await sql`SELECT 1 FROM decks WHERE id = ${kd}`).length === 1 && (await (await get(E, `/api/decks/${d1}`)).status) === 404, 'other people are untouched; the deck that was shared with them is gone with its owner');
    // an account with nothing is deleted too, and can sign up again from scratch
    const N = await person('fresh@example.com');
    ok((await call(N, 'POST', '/api/auth/delete', { email: 'fresh@example.com' })).status === 200 && (await sql`SELECT 1 FROM users WHERE email = 'fresh@example.com'`).length === 0, 'an account with no decks deletes too');
    const dr = await call(await person('second@example.com'), 'POST', '/api/auth/delete', { email: 'second@example.com' });
    ok(dr.status === 200, 'and so does one that was only ever a viewer');
  }

  console.log('review fixes: deletion order, export size, quota');
  {
    const { cleanupImages } = await import('../lib/cleanup.js');
    const blobsOf = (id) => [...dev.priv.files.keys()].filter((p) => p.startsWith(`decks/${id}/`));
    // M1: a deck created while the deletion runs (after the list of decks was read) is deleted with the rest; the account is gone, no foreign key error
    await reset();
    const R = await person('leaver@example.com'); const r1 = await makeDeck(R, { title: 'Race one' });
    let late = null; const realList = dev.store.list;
    dev.store.list = async (p) => { if (!late) { late = 'lateDeckId000001'; await sql`INSERT INTO decks (id, owner_id, title) VALUES (${late}, ${R.id}, 'Created in another tab')`; await dev.priv.put(`decks/${late}/a/${AID}.webp`, IMG, { contentType: 'image/webp' }); } return realList.call(dev.store, p); };
    const rr = await call(R, 'POST', '/api/auth/delete', { email: 'leaver@example.com' });
    dev.store.list = realList;
    ok(rr.status === 200 && (await sql`SELECT 1 FROM users WHERE id = ${R.id}`).length === 0 && (await sql`SELECT 1 FROM decks WHERE id IN (${r1}, ${late})`).length === 0, 'M1: a deck created during the deletion is deleted with the account (the user row is locked first); no foreign key failure');
    ok(blobsOf(r1).length === 0 && blobsOf(late).length === 1, 'M1: the files of the decks it knew are removed after the commit; the late deck\'s folder is left for the image cleanup');
    for (const [k, f] of dev.priv.files) if (k.startsWith(`decks/${late}/`)) f.at = Date.now() - 2 * 86400_000;
    await cleanupImages();
    ok(blobsOf(late).length === 0, 'M1: ...which removes it once it is a day old');
    // M1: a failing transaction leaves the account whole, its files in place, and answers honestly
    await reset();
    const F = await person('leaver@example.com'); const f1 = await makeDeck(F, { title: 'Keep me' });
    const realTx = sql.transaction; sql.transaction = async () => { throw new Error('neon down'); };
    const ft = await call(F, 'POST', '/api/auth/delete', { email: 'leaver@example.com' });
    sql.transaction = realTx;
    ok(ft.status === 502 && (await ft.json()).error === 'unavailable' && (await sql`SELECT 1 FROM users WHERE id = ${F.id}`).length === 1 && (await sql`SELECT 1 FROM decks WHERE id = ${f1}`).length === 1 && blobsOf(f1).length === 1, 'M1: when the transaction fails the account, its decks and their files are all still there (the answer is an error, not "deleted")');
    ok(/Nothing was deleted/.test(readFileSync('public/js/editor/accountpage.js', 'utf8')), 'M1: the page tells the person nothing was deleted and to try again');
    // L1: the public copies must go first, or the deletion is refused (retryable) and nothing is touched
    const oid = ownerId('leaver@example.com'), lid = 'legacyDeckId0001';
    await dev.store.put(`decks/${lid}/deck.json`, '{}'); await dev.store.put(`decks/${lid}/meta.json`, JSON.stringify({ owner: oid })); await dev.store.put(`owners/${oid}/${lid}`, '1');
    const started0 = (await auditOf('account.deletion_started')).length;
    const realDel = dev.store.del; dev.store.del = async () => { throw new Error('public store down'); };
    const nd = await call(F, 'POST', '/api/auth/delete', { email: 'leaver@example.com' });
    dev.store.del = realDel;
    ok(nd.status === 503 && (await nd.json()).error === 'retry' && (await sql`SELECT 1 FROM users WHERE id = ${F.id}`).length === 1 && blobsOf(f1).length === 1 && (await auditOf('account.deletion_started')).length === started0, 'L1: a public store that fails refuses the deletion with a retryable answer; nothing else is touched, not even the audit row');
    const ok2 = await call(F, 'POST', '/api/auth/delete', { email: 'leaver@example.com' });
    ok(ok2.status === 200 && [...dev.store.files.keys()].filter((p) => p.includes(lid) || p.includes(oid)).length === 0 && (await sql`SELECT 1 FROM users WHERE email = 'leaver@example.com'`).length === 0, 'L1: the retry succeeds and no pre-accounts copy is left to be re-imported by a new sign-in');
    // L3: the export is measured in BYTES, trimmed to fit, and a failed export does not spend the daily allowance
    await reset();
    const X = await person('keeper@example.com'); const x1 = await makeDeck(X, { title: 'Non-Latin' });
    const doc2 = new Y.Doc(); const dj = deckJson('Non-Latin'); dj.slides[0].notes = '日本語のノート'.repeat(180); applyJson(doc2, dj);
    await fetch(`${URL0}/api/decks/${x1}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: X.cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc2)) }).catch(() => {});
    for (let i = 0; i < 300; i++) await sql`INSERT INTO audit_log (actor_user_id, actor_kind, action, target_kind, country, device) VALUES (${X.id}, 'user', 'auth.signin', 'user', 'GH', 'desktop')`;
    const old = { ...EXPORT_LIMITS }; EXPORT_LIMITS.content = 6000; EXPORT_LIMITS.body = 12000;
    const big = await call(X, 'POST', '/api/auth/export', {}); const raw = Buffer.from(await big.arrayBuffer());
    Object.assign(EXPORT_LIMITS, old);
    const bj = JSON.parse(raw.toString('utf8'));
    ok(big.status === 200 && raw.length <= 12000 && bj.securityLog.length < 300 && /security-log entries are left out/.test(bj.note || ''), `L3: the whole body is held to its byte limit (${raw.length} of 12000 bytes) by dropping the oldest security-log rows, with a note`);
    EXPORT_LIMITS.content = 3000; EXPORT_LIMITS.body = 3000;
    const tiny = await call(X, 'POST', '/api/auth/export', {}); const tr = Buffer.from(await tiny.arrayBuffer()); Object.assign(EXPORT_LIMITS, old);
    const tj = JSON.parse(tr.toString('utf8'));
    ok(tiny.status === 200 && tj.decks.every((d) => !d.content) && tj.decks.some((d) => d.contentOmitted) && /without content/.test(tj.note || ''), 'L3: when that is not enough, the content of the last decks is left out and the file says so');
    ok(Buffer.byteLength('日本語') === 9 && '日本語'.length === 3, '(a character of Japanese text is three bytes: the budget counts bytes)');
    await reset();
    await sql`ALTER TABLE passkeys RENAME TO passkeys_gone`;
    const bad1 = await call(X, 'POST', '/api/auth/export', {}), bad2 = await call(X, 'POST', '/api/auth/export', {}), bad3 = await call(X, 'POST', '/api/auth/export', {}), bad4 = await call(X, 'POST', '/api/auth/export', {});
    await sql`ALTER TABLE passkeys_gone RENAME TO passkeys`;
    ok([bad1, bad2, bad3, bad4].every((r) => r.status === 502), 'L3: an export that fails answers an error');
    const g1 = await call(X, 'POST', '/api/auth/export', {}), g2 = await call(X, 'POST', '/api/auth/export', {}), g3 = await call(X, 'POST', '/api/auth/export', {}), g4 = await call(X, 'POST', '/api/auth/export', {});
    ok([g1, g2, g3].every((r) => r.status === 200) && g4.status === 429, 'L3: four failures spent none of the three daily exports: three succeed, the fourth is refused');
  }

  console.log('static checks');
  {
    const read = (f) => readFileSync(f, 'utf8');
    const priv = read('public/privacy.html'), sec = read('SECURITY.md'), readme = read('README.md');
    ok(/Profile/.test(priv) && /device/i.test(priv) && /last active/i.test(priv) && /Download my data/.test(priv) && /Delete my account/.test(priv), 'the privacy page covers the device list, last active, the download and the deletion');
    ok(/\/api\/auth\/export/.test(sec) && /\/api\/auth\/delete/.test(sec) && /last_seen_at/.test(sec) && /ADMIN_EMAILS/.test(sec + readme), 'SECURITY.md and the README describe the new routes, the session metadata and ADMIN_EMAILS');
    const page = read('public/js/editor/accountpage.js');
    ok(!/<select|alert\(|confirm\(|prompt\(/.test(page.replace(/confirmDialog/g, '')) && !/innerHTML\s*=\s*[^{]/.test(page.replace(/\{ innerHTML: LAPTOP \}/g, '')), 'the page has no native select, no alert/confirm/prompt, and puts no server text into innerHTML');
    ok((await fetch(URL0 + '/account')).status === 200 && /id="account"/.test(await (await fetch(URL0 + '/account')).text()), '/account serves the app');
    ok(/"\/account"/.test(read('vercel.json')), 'vercel.json rewrites /account to the app');
  }
} catch (e) { console.error('TEST CRASHED', e); fail++; } finally { await dev.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

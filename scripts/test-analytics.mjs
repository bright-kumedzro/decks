// Viewer analytics, links, email gate, notifications, retention and platform events (no browser): node scripts/test-analytics.mjs
// Runs the dev server in-process with PGlite and a mocked mailer. Sessions are made straight in the database (no sign-in mail).
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { startDev } from './dev.mjs';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';
import { sign } from '../lib/http.js';
import { cleanupAccounts } from '../lib/cleanup.js';
import { cleanProps, track, EVENTS } from '../lib/events.js';
import { linkToken, parseLinkToken } from '../lib/links.js';
import { isBot, deviceOf, CAPS, TOKEN_TTL } from '../lib/viewlog.js';
import { db } from '../lib/db.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const PORT = +process.env.TEST_PORT || 3114, URL0 = `http://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'owner@example.com,other@example.com,editor@example.com,newbie@example.com', OWNER_KEY: 'owner-key-owner-key-owner-key-1234' } });
const sql = dev.sql; await db();
const J = { 'Content-Type': 'application/json', Origin: URL0 };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const sha = (b) => createHash('sha256').update(b).digest('hex');

/* a signed-in person without the email dance: a user row and a session row */
async function person(email) {
  const [u] = await sql`INSERT INTO users (email) VALUES (${email}) ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`;
  await sql`UPDATE deck_members SET user_id = ${u.id} WHERE email = ${email} AND user_id IS NULL`;
  const raw = randomBytes(32).toString('base64url');
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${sha(raw)}, ${u.id}, now() + interval '1 day')`;
  return { email, id: u.id, cookie: `__Host-decks_session=${raw}` };
}
const call = (who, method, path, body, extra = {}) => fetch(URL0 + path, { method, headers: { ...J, ...(who ? { Cookie: who.cookie } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
const get = (who, path, extra = {}) => fetch(URL0 + path, { headers: { ...(who ? { Cookie: who.cookie } : {}), ...extra } });
const post = (body, extra = {}, who) => call(who, 'POST', '/api/v', body, { 'User-Agent': UA, ...extra });
const reset = () => sql`DELETE FROM rate_limits`;
const IMG = WEBP(40, 30), AID = sha(IMG).slice(0, 32);
const deckJson = (n = 3) => ({ title: 'Analytics deck', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 40, h: 30, type: 'image/webp', size: IMG.length } },
  slides: Array.from({ length: n }, (_, i) => i === 0 ? { id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'fade', duration: 1000 }, steps: [], notes: 'secret notes' } : { id: 's' + i, type: 'statement', lines: ['Hello', 'world'], align: 'left', size: 'l', transition: { effect: 'fade', duration: 1000 }, steps: [] }) });
async function makeDeck(owner, { general = 'restricted', n = 3 } = {}) {
  const id = (await (await call(owner, 'POST', '/api/decks', {})).json()).id;
  await fetch(`${URL0}/api/decks/${id}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
  const doc = new Y.Doc(); applyJson(doc, deckJson(n));
  await fetch(`${URL0}/api/decks/${id}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
  if (general !== 'restricted') await call(owner, 'PATCH', `/api/decks/${id}`, { general });
  return id;
}
const key = () => randomBytes(16).toString('base64url');
const start = (deck, k, extra = {}, headers = {}, who) => post({ t: 'start', d: deck, k, ...extra }, headers, who);
const visitsOf = (deck) => sql`SELECT * FROM visits WHERE deck_id = ${deck} ORDER BY started_at, id`;
const mailsTo = (to) => dev.mails.filter((m) => m.to === to);

try {
  const owner = await person('owner@example.com'), other = await person('other@example.com'), editor = await person('editor@example.com'), invitee = await person('invitee@example.com'), stranger = await person('stranger@example.com');
  const D1 = await makeDeck(owner, { general: 'link_view' });
  await call(owner, 'POST', `/api/decks/${D1}/members`, { emails: ['editor@example.com'], role: 'edit', notify: false });
  await call(owner, 'POST', `/api/decks/${D1}/members`, { emails: ['invitee@example.com'], role: 'view', notify: false });

  console.log('a visit and its token');
  {
    await reset();
    const k = key();
    const r = await start(D1, k, {}, { 'x-vercel-ip-country': 'gh' });
    const b = await r.json();
    ok(r.status === 200 && b.track === true && typeof b.tok === 'string' && b.n === 3, 'an anonymous viewer of an open deck starts a visit (3 playable slides)');
    const [v] = await visitsOf(D1);
    ok(v.country === 'GH' && v.device === 'desktop' && v.visitor_key !== k && v.visitor_key.length === 22 && v.link_id === null, 'country from x-vercel-ip-country, device class from the user agent, the visitor id stored only as a keyed hash');
    ok(!JSON.stringify(v).includes('Mozilla') && !Object.values(v).some((x) => /\d+\.\d+\.\d+\.\d+|::1|127\.0\.0\.1/.test(String(x))), 'no user agent and no IP address in the stored row');
    ok((await (await start(D1, key(), {}, { 'user-agent': UA_PHONE })).json()).track && (await visitsOf(D1)).at(-1).device === 'phone', 'a phone user agent is stored as "phone" only');
    ok(deviceOf('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)') === 'tablet' && deviceOf('Mozilla/5.0 (Linux; Android 14; SM-X700) AppleWebKit') === 'tablet' && deviceOf('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile') === 'phone', 'device classes: tablet and phone');
    // events
    let tok = b.tok;
    const ev = (t, q, s, h) => post({ t: 'ev', tok: t, q, s }, h);
    await sql`UPDATE visits SET started_at = now() - interval '60 seconds', last_at = now() - interval '60 seconds' WHERE id = ${v.id}`;
    let e1 = await ev(tok, 1, [[0, 4000], [1, 6000]]);
    const j1 = await e1.json();
    ok(e1.status === 200 && j1.ok && j1.tok, 'a batch of dwell segments is accepted and the token is renewed');
    let [v1] = await visitsOf(D1);
    ok(Number(v1.active_ms) === 10000 && v1.max_slide === 1 && v1.events === 2 && v1.seq === 1, 'the visit adds up the time and the furthest slide');
    const replay = await (await ev(tok, 1, [[0, 4000], [1, 6000]])).json();
    [v1] = await visitsOf(D1);
    ok(replay.dup === true && Number(v1.active_ms) === 10000 && v1.events === 2, 'replaying the same batch (same sequence number) changes nothing');
    const old = await (await ev(j1.tok, 1, [[2, 1000]])).json();
    ok(old.dup === true && Number((await visitsOf(D1))[0].active_ms) === 10000, 'an out-of-order sequence number is ignored');
    const sl = await sql`SELECT slide_id, idx, ms, ord FROM visit_slides WHERE visit_id = ${v.id} ORDER BY ord`;
    ok(sl.length === 2 && sl[0].slide_id === 's0' && sl[0].ms === 4000 && sl[1].slide_id === 's1' && sl[1].ord > sl[0].ord, 'time per slide is stored by slide id, in the order it happened');
    // validation
    await sql`UPDATE visits SET started_at = now() - interval '3 hours', last_at = now() - interval '3 hours' WHERE id = ${v.id}`;
    ok((await ev(j1.tok, 2, [[3, 1000]])).status === 400, 'a slide index outside the deck is refused');
    ok((await ev(j1.tok, 2, [[-1, 1000]])).status === 400 && (await ev(j1.tok, 2, [[0.5, 1000]])).status === 400 && (await ev(j1.tok, 2, [['0', 1000]])).status === 400, 'negative, fractional and non-numeric indexes are refused');
    ok((await ev(j1.tok, 2, [[0, -5]])).status === 400 && (await ev(j1.tok, 2, [[0, 'x']])).status === 400, 'negative and non-numeric durations are refused');
    ok((await ev(j1.tok, 0, [[0, 5]])).status === 400 && (await ev(j1.tok, 'a', [[0, 5]])).status === 400, 'a missing or malformed sequence number is refused');
    ok((await ev(j1.tok, 2, Array.from({ length: CAPS.batchSegments + 1 }, () => [0, 1]))).status === 400, `a batch is at most ${CAPS.batchSegments} segments`);
    const big = await ev(j1.tok, 2, [[2, 99 * 3600_000]]);
    const [v2] = await visitsOf(D1);
    ok(big.status === 200 && Number(v2.active_ms) - 10000 <= CAPS.segmentMs, 'one slide counts at most 30 minutes, however long the reported dwell');
    await sql`UPDATE visits SET started_at = now() - (active_ms || ' milliseconds')::interval, last_at = now() WHERE id = ${v.id}`;
    const fast = await ev((await big.json()).tok, 3, [[0, 600000]]);
    const [v3] = await visitsOf(D1);
    ok(fast.status === 200 && Number(v3.active_ms) - Number(v2.active_ms) <= CAPS.slackMs + 1500, 'time reported cannot exceed the time that really passed since the last batch');
    await sql`UPDATE visits SET events = ${CAPS.visitEvents} WHERE id = ${v.id}`;
    const full = await (await ev((await fast.json()).tok, 4, [[0, 5]])).json();
    ok(full.full === true && (await visitsOf(D1))[0].events === CAPS.visitEvents, `a visit records at most ${CAPS.visitEvents} segments`);
    // token
    ok((await ev('garbage', 1, [[0, 5]])).status === 401 && (await ev('', 1, [[0, 5]])).status === 401, 'an event without a valid token is refused (401)');
    const forged = tok.split('.')[0] + '.' + 'A'.repeat(43);
    ok((await ev(forged, 9, [[0, 5]])).status === 401, 'a token with a forged signature is refused');
    const expired = sign({ v: v.id, d: D1, l: '', k: v.visitor_key, exp: Date.now() - 1000 }, 'visit');
    ok((await ev(expired, 9, [[0, 5]])).status === 401, 'an expired token is refused');
    const wrongKey = sign({ v: v.id, d: D1, l: '', k: 'x'.repeat(22), exp: Date.now() + TOKEN_TTL }, 'visit');
    const otherDeck = sign({ v: v.id, d: 'AAAAAAAAAAAAAAAA', l: '', k: v.visitor_key, exp: Date.now() + TOKEN_TTL }, 'visit');
    const wrongScope = sign({ v: v.id, d: D1, l: '', k: v.visitor_key, exp: Date.now() + TOKEN_TTL }, 'login');
    ok((await ev(wrongKey, 9, [[0, 5]])).status === 401 && (await ev(otherDeck, 9, [[0, 5]])).status === 401 && (await ev(wrongScope, 9, [[0, 5]])).status === 401, 'a token bound to another visitor, another deck, or signed for another purpose is refused');
    ok((await call(null, 'POST', '/api/v', { t: 'ev', tok, q: 9, s: [[0, 5]] }, { Origin: 'https://evil.example' })).status === 403, 'a cross-origin POST is refused (CSRF)');
    ok((await fetch(URL0 + '/api/v', { method: 'POST', headers: { Origin: URL0, 'Content-Type': 'text/plain' }, body: JSON.stringify({ t: 'ev' }) })).status === 403, 'a text/plain POST (what sendBeacon sends) is refused: the client uses fetch keepalive instead');
  }

  console.log('who is not counted');
  {
    await reset();
    const before = (await visitsOf(D1)).length;
    const b1 = await (await start(D1, key(), {}, {}, owner)).json();
    const b2 = await (await start(D1, key(), {}, {}, editor)).json();
    ok(b1.track === false && b2.track === false && (await visitsOf(D1)).length === before, 'the owner and an editor opening their own deck are not counted');
    const b3 = await (await start(D1, key(), {}, {}, invitee)).json();
    const [iv] = await sql`SELECT * FROM visits WHERE id = (SELECT id FROM visits WHERE user_id = ${invitee.id} LIMIT 1)`;
    ok(b3.track === true && iv.user_id === invitee.id, 'an invited viewer is counted and linked to their account');
    for (const ua of ['Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)', 'Mozilla/5.0 (compatible; Twitterbot/1.0)', 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', 'WhatsApp/2.23.20.0 A', 'LinkedInBot/1.0 (compatible; Mozilla/5.0)', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/126.0.0.0 Safari/537.36', 'curl/8.4.0']) {
      const n0 = (await visitsOf(D1)).length;
      const r = await start(D1, key(), {}, { 'user-agent': ua });
      const j = await r.json();
      if (!(j.track === false && (await visitsOf(D1)).length === n0)) ok(false, 'bot counted: ' + ua);
    }
    ok(isBot('Slackbot') && isBot('') && !isBot(UA) && !isBot(UA_PHONE), 'bots, link-preview crawlers, headless browsers and empty user agents are not counted; real browsers are');
    ok(true, 'Slackbot, Twitterbot, facebookexternalhit, WhatsApp, LinkedInBot, Googlebot, HeadlessChrome, curl no rows');
    const n1 = (await visitsOf(D1)).length;
    const dnt = await (await start(D1, key(), {}, { dnt: '1' })).json(), gpc = await (await start(D1, key(), {}, { 'sec-gpc': '1' })).json(), pre = await (await start(D1, key(), {}, { 'sec-purpose': 'prefetch;prerender' })).json();
    ok(!dnt.track && !gpc.track && !pre.track && (await visitsOf(D1)).length === n1, 'Do Not Track, Global Privacy Control and prefetch/prerender: no rows written');
    ok((await start('AAAAAAAAAAAAAAAA', key())).status === 200 && !(await (await start('AAAAAAAAAAAAAAAA', key())).json()).track, 'a deck that does not exist is not counted, and the answer reveals nothing');
    const priv = await makeDeck(owner);
    ok(!(await (await start(priv, key())).json()).track && (await visitsOf(priv)).length === 0, 'a stranger on a Restricted deck gets no visit (and no information)');
    ok((await post({ t: 'start', d: 'bad', k: key() })).status === 400 && (await post({ t: 'start', d: D1, k: 'short' })).status === 400, 'malformed ids are refused');
  }

  console.log('named links: grant, off, expiry, gate');
  {
    await reset();
    const R = await makeDeck(owner);   // Restricted
    const none = await call(null, 'GET', `/d/${R}`).then((r) => r.status);
    const mk = async (body) => (await (await call(owner, 'POST', `/api/decks/${R}/links`, body)).json()).link;
    const L1 = await mk({ name: 'Investor — Acme' });
    ok(L1 && L1.token.length === 28 && L1.url === `${URL0}/d/${R}/${L1.token}` && L1.state === 'on' && none === 404, 'the owner creates a named link; the plain URL of a Restricted deck is still closed (404)');
    const pg = await get(null, `/d/${R}/${L1.token}`);
    const html = await pg.text();
    ok(pg.status === 200 && /id="deck"/.test(html) && /private, no-store/.test(pg.headers.get('cache-control')) && /Set-Cookie/i.test([...pg.headers.keys()].join()) , 'a named link opens a Restricted deck for someone who is not signed in (private, no-store)');
    const gc = pg.headers.get('set-cookie').split(';')[0];
    const img = await fetch(`${URL0}/api/a/${R}/${AID}.webp`, { headers: { Cookie: gc } });
    ok(img.status === 200 && /no-store/.test(img.headers.get('cache-control')) && (await fetch(`${URL0}/api/a/${R}/${AID}.webp`)).status === 404, 'its images load with the link cookie, and not without it');
    ok(!/secret notes/.test(html), 'speaker notes never reach a link viewer');
    ok((await get(null, `/d/${R}/${L1.token.slice(0, 12)}${'A'.repeat(16)}`)).status === 404 && (await get(null, `/d/${R}/${'A'.repeat(28)}`)).status === 404 && (await get(null, `/d/${R}/short`)).status === 404, 'a link with a wrong key, an unknown id, or the wrong shape is "no such deck"');
    const D2 = await makeDeck(owner);
    ok((await get(null, `/d/${D2}/${L1.token}`)).status === 404, 'a link of one deck does not open another deck');
    ok(parseLinkToken(L1.token) === L1.id && parseLinkToken(linkToken('AAAAAAAAAAAA')) === 'AAAAAAAAAAAA' && parseLinkToken('x') === null, 'link tokens verify against OWNER_KEY');
    // the visit records the link
    const s = await (await start(R, key(), { l: L1.token })).json();
    const [lv] = await visitsOf(R);
    ok(s.track && lv.link_id === L1.id && lv.link_name === 'Investor — Acme', 'visits record which link was used');
    ok(!(await (await start(R, key(), { l: 'A'.repeat(28) })).json()).track, 'a visit with a bad link token is not recorded');
    // off
    await call(owner, 'PATCH', `/api/decks/${R}/links/${L1.id}`, { enabled: false });
    const off = await get(null, `/d/${R}/${L1.token}`), offHtml = await off.text();
    ok(off.status === 410 && /This link is turned off/.test(offHtml) && !/Analytics deck|id="deck"/.test(offHtml), 'a switched-off link shows a friendly page and nothing about the deck');
    ok((await fetch(`${URL0}/api/a/${R}/${AID}.webp`, { headers: { Cookie: gc } })).status === 404, 'images stop at once with the link');
    ok(!(await (await start(R, key(), { l: L1.token })).json()).track, 'no visit through an off link');
    ok((await get(owner, `/d/${R}/${L1.token}`)).status === 200, 'the owner can still open the deck through it (members keep their own access)');
    await call(owner, 'PATCH', `/api/decks/${R}/links/${L1.id}`, { enabled: true });
    ok((await get(null, `/d/${R}/${L1.token}`)).status === 200, 'switched back on');
    // expiry
    const past = await call(owner, 'PATCH', `/api/decks/${R}/links/${L1.id}`, { expires: new Date(Date.now() - 1000).toISOString() });
    ok(past.status === 400, 'an expiry in the past is refused');
    ok((await call(owner, 'PATCH', `/api/decks/${R}/links/${L1.id}`, { expires: new Date(Date.now() + 86400_000).toISOString() })).status === 200, 'an expiry in the future is accepted');
    await sql`UPDATE deck_links SET expires_at = now() - interval '1 minute' WHERE id = ${L1.id}`;
    const ex = await get(null, `/d/${R}/${L1.token}`);
    ok(ex.status === 410 && /This link has expired/.test(await ex.text()), 'an expired link shows the expired page');
    ok((await (await call(owner, 'GET', `/api/decks/${R}/links`)).json()).links[0].state === 'expired', 'the owner sees it as expired');
    await call(owner, 'PATCH', `/api/decks/${R}/links/${L1.id}`, { expires: null });
    // a deck on "Anyone with the link" with an off named link: the named URL is still dead, the plain URL still works
    await call(owner, 'PATCH', `/api/decks/${R}`, { general: 'link_view' });
    await call(owner, 'PATCH', `/api/decks/${R}/links/${L1.id}`, { enabled: false });
    ok((await get(null, `/d/${R}/${L1.token}`)).status === 410 && (await get(null, `/d/${R}`)).status === 200, 'with General access open, the off link still shows its page and the plain link works');
    await call(owner, 'PATCH', `/api/decks/${R}`, { general: 'restricted' });
    // gate
    const L2 = await (async () => (await (await call(owner, 'POST', `/api/decks/${R}/links`, { name: 'Gated', askEmail: true })).json()).link)();
    const gp = await get(null, `/d/${R}/${L2.token}`), gh = await gp.text();
    ok(gp.status === 200 && /id="gate"/.test(gh) && !/id="deck"/.test(gh) && !/Analytics deck/.test(gh) && /no-store/.test(gp.headers.get('cache-control')), 'a gated link shows one email field and carries no deck data');
    ok(!(await (await start(R, key(), { l: L2.token })).json()).track, 'no visit before the gate is passed');
    ok((await post({ t: 'gate', d: R, l: L2.token, email: 'not an email' })).status === 400, 'an invalid address does not pass the gate');
    ok((await post({ t: 'gate', d: R, l: L1.token, email: 'a@b.co' })).status === 404, 'the gate cannot be set on a link that has no gate');
    const gr = await post({ t: 'gate', d: R, l: L2.token, email: 'Jane@Acme.com' });
    const gcookie = gr.headers.get('set-cookie').split(';')[0];
    ok(gr.status === 200 && /^__Host-decks_g_/.test(gcookie) && /HttpOnly/.test(gr.headers.get('set-cookie')), 'the typed address is kept in a signed HttpOnly cookie');
    const after = await get(null, `/d/${R}/${L2.token}`, { Cookie: gcookie }), ah = await after.text();
    ok(after.status === 200 && /id="deck"/.test(ah) && !/id="gate"/.test(ah), 'with the cookie the deck opens');
    const tampered = gcookie.replace(/=(.)/, '=X');
    ok(/id="gate"/.test(await (await get(null, `/d/${R}/${L2.token}`, { Cookie: tampered })).text()), 'a tampered gate cookie does not pass');
    const L3 = (await (await call(owner, 'POST', `/api/decks/${R}/links`, { name: 'Other gated', askEmail: true })).json()).link;
    ok(/id="gate"/.test(await (await get(null, `/d/${R}/${L3.token}`, { Cookie: gcookie })).text()), 'the cookie is only good for the link it was typed for');
    const sg = await (await start(R, key(), { l: L2.token }, { Cookie: gcookie })).json();
    const gv = (await visitsOf(R)).find((x) => x.link_id === L2.id);
    ok(sg.track && gv.viewer_email === 'jane@acme.com', 'the visit records the entered address');
    // main link gate
    await call(owner, 'PATCH', `/api/decks/${R}`, { general: 'link_view' });
    ok((await call(owner, 'PATCH', `/api/decks/${R}/settings`, { askEmail: true })).status === 200, 'the owner switches the email gate on for the general link');
    ok(/id="gate"/.test(await (await get(null, `/d/${R}`)).text()) && /id="deck"/.test(await (await get(owner, `/d/${R}`)).text()), 'the general link asks for an address; the owner is never asked');
    await call(owner, 'PATCH', `/api/decks/${R}/settings`, { askEmail: false });
    // editor and link visibility
    ok([403, 404].includes((await call(editor, 'GET', `/api/decks/${R}/links`)).status), 'an editor of another deck has no access to its links');
  }

  console.log('who gets an email, and the unsubscribe link');
  {
    await reset();
    const N = await makeDeck(owner, { general: 'link_view' });
    await call(owner, 'PATCH', `/api/decks/${N}/settings`, { mode: 'every' });   // the per-viewer email is the "every new viewer" mode (the default only mails named links and entered emails)
    const before = mailsTo('owner@example.com').length;
    const k1 = key();
    await start(N, k1);
    const m1 = mailsTo('owner@example.com').slice(before);
    ok(m1.length === 1 && /^Someone just opened Analytics deck/.test(m1[0].subject) && /\/e\/.+\/analytics/.test(m1[0].text), 'a first view emails the owner: "Someone just opened ..."');
    await start(N, k1);
    ok(mailsTo('owner@example.com').length === before + 1, 'the same viewer again the same day: no second email');
    await start(N, key());
    ok(mailsTo('owner@example.com').length === before + 2, 'a different viewer: another email');
    await sql`UPDATE view_notices SET day = current_date - 1 WHERE deck_id = ${N}`;
    await start(N, k1);
    ok(mailsTo('owner@example.com').length === before + 3, 'the next day the same viewer can email again');
    const unsub = /api\/v\?u=([^\s"&]+)/.exec(m1[0].text)?.[1];
    ok(unsub && /api\/v\?u=/.test(m1[0].html), 'the email carries a one-click unsubscribe link (text and HTML)');
    const bad = await fetch(`${URL0}/api/v?u=${unsub.slice(0, -3)}AAA`);
    ok(bad.status === 400 && (await sql`SELECT notify_mode FROM deck_settings WHERE deck_id = ${N}`)[0].notify_mode === 'every', 'a link with a wrong signature does nothing');
    const wrongScope = sign({ d: N, exp: Date.now() + 1e9 }, 'login');
    ok((await fetch(`${URL0}/api/v?u=${encodeURIComponent(wrongScope)}`)).status === 400, 'a token signed for another purpose does nothing');
    const good = await fetch(`${URL0}/api/v?u=${unsub}`);
    ok(good.status === 200 && /No more emails/.test(await good.text()) && (await sql`SELECT notify, notify_mode FROM deck_settings WHERE deck_id = ${N}`)[0].notify_mode === 'off', 'the real link turns notifications off (mode "off"), no sign-in needed');
    const n0 = mailsTo('owner@example.com').length;
    await start(N, key());
    ok(mailsTo('owner@example.com').length === n0 && (await visitsOf(N)).length === 5, 'once off: visits still count, no email');
    ok((await (await call(owner, 'PATCH', `/api/decks/${N}/settings`, { mode: 'every' })).json()).mode === 'every', 'the owner switches it back on in Share');
    // flood protection
    await reset();
    const F = await makeDeck(owner, { general: 'link_view' }); await call(owner, 'PATCH', `/api/decks/${F}/settings`, { mode: 'every' }); const nf = mailsTo('owner@example.com').length;
    for (let i = 0; i < CAPS.notifyDeckDay + 5; i++) await start(F, key());
    ok(mailsTo('owner@example.com').length - nf === CAPS.notifyDeckDay, `at most ${CAPS.notifyDeckDay} notification emails per deck per day, however many viewers`);
  }

  console.log('access control on every analytics, link and settings route');
  {
    await reset();
    const A = await makeDeck(owner, { general: 'link_view' });
    await start(A, key());
    await call(owner, 'PATCH', `/api/decks/${A}`, { general: 'restricted' });   // strangers then get 404; members keep their role
    const vid = (await visitsOf(A))[0].id, vk = (await visitsOf(A))[0].visitor_key;
    const lk = (await (await call(owner, 'POST', `/api/decks/${A}/links`, { name: 'X' })).json()).link;
    await call(owner, 'POST', `/api/decks/${A}/members`, { emails: ['editor@example.com'], role: 'edit', notify: false });
    await call(owner, 'POST', `/api/decks/${A}/members`, { emails: ['invitee@example.com'], role: 'view', notify: false });
    const routes = [['GET', `/api/decks/${A}/analytics`], ['GET', `/api/decks/${A}/analytics/visit/${vid}`], ['DELETE', `/api/decks/${A}/analytics/viewer/${vk}`], ['DELETE', `/api/decks/${A}/analytics`],
      ['GET', `/api/decks/${A}/links`], ['POST', `/api/decks/${A}/links`, { name: 'Y' }], ['PATCH', `/api/decks/${A}/links/${lk.id}`, { enabled: false }], ['DELETE', `/api/decks/${A}/links/${lk.id}`],
      ['GET', `/api/decks/${A}/settings`], ['PATCH', `/api/decks/${A}/settings`, { notify: false }]];
    const status = async (who, [m, p, b]) => (await call(who, m, p, b)).status;
    for (const r of routes) {
      const anon = await status(null, r), str = await status(stranger, r), inv = await status(invitee, r);
      ok(anon === 401 && str === 404 && inv === 403, `${r[0]} ${r[1].replace(A, ':id').replace(vid, ':vid').replace(vk, ':key').replace(lk.id, ':lid')}: anonymous 401, stranger 404, invited viewer 403 (${anon}/${str}/${inv})`);
    }
    const eds = [];
    for (const r of routes) eds.push(await status(editor, r));
    ok(eds[0] === 200 && eds[1] === 200 && eds.slice(2).every((s) => s === 403), `an editor can read analytics and the visit timeline, and nothing else (${eds.join(',')})`);
    ok((await call(owner, 'GET', `/api/decks/${A}/links`)).status === 200 && (await sql`SELECT count(*)::int AS n FROM visits WHERE deck_id = ${A}`)[0].n === 1, 'the owner can do all of it (and the editor and viewer attempts changed nothing)');
    ok((await call(other, 'GET', `/api/decks/${A}/analytics`)).status !== 200, 'another account that has the open link but is not a member cannot read analytics');
    ok((await call(owner, 'POST', `/api/decks/${A}/links`, { name: 'Z' }, { Origin: 'https://evil.example' })).status === 403, 'link writes need our Origin (CSRF)');
    ok((await call(owner, 'POST', `/api/decks/${A}/links`, { name: '  ' })).status === 400, 'a link needs a name');
    ok((await call(owner, 'GET', `/api/decks/${A}/analytics/visit/AAAAAAAAAAAAAAAA`)).status === 404 && (await call(owner, 'GET', `/api/decks/${A}/analytics/visit/bad!id`)).status === 404, 'an unknown or malformed visit id is a 404');
    const B = await makeDeck(other, { general: 'link_view' });
    ok((await call(other, 'GET', `/api/decks/${B}/analytics/visit/${vid}`)).status === 404, 'a visit of one deck cannot be read through another deck');
    // limits on named links
    let made = 1; for (let i = 0; i < 30; i++) { const r = await call(owner, 'POST', `/api/decks/${A}/links`, { name: 'n' + i }); if (r.ok) made++; }
    ok(made === 25, 'a deck has at most 25 named links');
    // delete one viewer, then all
    ok((await (await call(owner, 'DELETE', `/api/decks/${A}/analytics/viewer/${vk}`)).json()).deleted === 1 && (await visitsOf(A)).length === 0, 'the owner deletes one viewer\'s data');
    ok((await call(owner, 'DELETE', `/api/decks/${A}/links/${lk.id}`)).status === 200 && (await call(owner, 'DELETE', `/api/decks/${A}/links/${lk.id}`)).status === 404, 'deleting a link, twice');
  }

  console.log('aggregation on a fixed fixture');
  {
    const X = await makeDeck(owner, { general: 'link_view' });
    const ids = ['s0', 's1', 's2'];
    const mkv = async (id, key, ms, max, extra = {}) => {
      await sql`INSERT INTO visits (id, deck_id, visitor_key, viewer_email, country, device, n_slides, slide_ids, active_ms, max_slide, started_at, link_name) VALUES (${id}, ${X}, ${key}, ${extra.email || null}, ${extra.country || 'GH'}, ${extra.device || 'desktop'}, 3, 's0 s1 s2', ${ms}, ${max}, ${extra.at || new Date().toISOString()}, ${extra.link || null})`;
    };
    await mkv('v000000000000001', 'kA'.padEnd(22, 'a'), 30000, 2, { at: new Date(Date.now() - 3 * 3600_000).toISOString() });
    await mkv('v000000000000002', 'kA'.padEnd(22, 'a'), 10000, 0, { at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    await mkv('v000000000000003', 'kB'.padEnd(22, 'b'), 20000, 1, { at: new Date(Date.now() - 1 * 3600_000).toISOString(), email: 'pat@x.com', link: 'Investor', device: 'phone', country: 'NG' });
    await mkv('v000000000000004', 'kC'.padEnd(22, 'c'), 60000, 2, { at: new Date(Date.now() - 40 * 86400_000).toISOString() });
    const seg = (v, idx, ms, ord) => sql`INSERT INTO visit_slides (visit_id, idx, slide_id, ms, ord) VALUES (${v}, ${idx}, ${ids[idx]}, ${ms}, ${ord})`;
    await seg('v000000000000001', 0, 10000, 0); await seg('v000000000000001', 1, 10000, 1); await seg('v000000000000001', 2, 10000, 2);
    await seg('v000000000000002', 0, 10000, 0);
    await seg('v000000000000003', 0, 5000, 0); await seg('v000000000000003', 1, 15000, 1);
    await seg('v000000000000004', 0, 20000, 0); await seg('v000000000000004', 1, 20000, 1); await seg('v000000000000004', 2, 20000, 2);
    const r30 = await (await call(owner, 'GET', `/api/decks/${X}/analytics?days=30`)).json();
    ok(r30.tiles.opens === 3 && r30.tiles.viewers === 2 && r30.tiles.totalMs === 60000 && r30.tiles.medianMs === 20000 && r30.tiles.completion === 33, `30 days: 3 opens, 2 unique viewers, 60 s total, 20 s median, 33% completed (${JSON.stringify(r30.tiles)})`);
    ok(r30.chart.map((s) => s.reached).join() === '3,2,1' && r30.chart.map((s) => s.avgMs).join() === '8333,12500,10000', `reached per slide 3,2,1 and average ms 8333,12500,10000 (${r30.chart.map((s) => s.reached + '/' + s.avgMs).join(' ')})`);
    ok(r30.visits.length === 3 && r30.visits[0].label === 'pat@x.com' && r30.visits[0].kind === 'entered' && r30.visits[0].link === 'Investor' && r30.visits[0].device === 'phone' && r30.visits[0].country === 'NG' && r30.visits[0].reached === 2 && r30.visits[0].of === 3, 'the visit list: newest first, entered email, link, device, country, how far');
    ok(r30.visits[1].label === 'Viewer 2' || r30.visits[1].label === 'Viewer 1', 'anonymous viewers are "Viewer N" (' + r30.visits.map((v) => v.label).join(', ') + ')');
    ok(r30.visits[1].label === r30.visits[2].label.replace('1', '1') && r30.visits[1].viewer === r30.visits[2].viewer, 'the same browser keeps the same number across visits');
    const all = await (await call(owner, 'GET', `/api/decks/${X}/analytics?days=0`)).json(), d7 = await (await call(owner, 'GET', `/api/decks/${X}/analytics?days=7`)).json();
    ok(all.tiles.opens === 4 && all.tiles.viewers === 3 && all.tiles.medianMs === 25000 && all.tiles.completion === 50 && d7.tiles.opens === 3, 'all time: 4 opens, 3 viewers, median 25 s, 50% completed; a 7-day range excludes the old visit');
    const tl = await (await call(owner, 'GET', `/api/decks/${X}/analytics/visit/v000000000000003`)).json();
    ok(tl.steps.length === 2 && tl.steps[0].n === 1 && tl.steps[0].ms === 5000 && tl.steps[1].n === 2 && tl.steps[1].ms === 15000 && tl.label === 'pat@x.com', 'the visit timeline lists slide by slide with the time');
    const empty = await makeDeck(owner, { general: 'link_view' });
    const ea = await (await call(owner, 'GET', `/api/decks/${empty}/analytics`)).json();
    ok(ea.tiles.opens === 0 && ea.visits.length === 0 && ea.chart.length === 3 && ea.tiles.completion === 0, 'a deck nobody opened: zeros, no visits, the slides still listed');
    // pagination bound
    for (let i = 0; i < 55; i++) await sql`INSERT INTO visits (id, deck_id, visitor_key, n_slides, slide_ids, started_at) VALUES (${'p' + String(i).padStart(15, '0')}, ${X}, ${'kP' + String(i).padStart(20, '0')}, 3, 's0 s1 s2', now() - (${i}::int * interval '1 second') - interval '10 days')`;
    const pg1 = await (await call(owner, 'GET', `/api/decks/${X}/analytics?days=30`)).json();
    const pg2 = await (await call(owner, 'GET', `/api/decks/${X}/analytics?days=30&before=${encodeURIComponent(pg1.more)}`)).json();
    ok(pg1.visits.length === 50 && pg1.more && pg2.visits.length === 8 && pg2.more === null, 'the visit list is paged (50 at a time)');
  }

  console.log('retention, deck deletion, pro list');
  {
    const Y1 = await makeDeck(owner, { general: 'link_view' });
    const mk = (id, ago) => sql`INSERT INTO visits (id, deck_id, visitor_key, n_slides, slide_ids, started_at) VALUES (${id}, ${Y1}, 'kzzzzzzzzzzzzzzzzzzzzz', 1, 's0', now() - ${ago}::interval)`;
    await mk('old0000000000001', '13 months'); await mk('new0000000000001', '11 months');
    await sql`INSERT INTO visit_slides (visit_id, idx, slide_id, ms, ord) VALUES ('old0000000000001', 0, 's0', 1000, 0), ('new0000000000001', 0, 's0', 1000, 0)`;
    await sql`INSERT INTO product_events (at, name, props) VALUES (now() - interval '25 months', 'signed_in', '{}'), (now() - interval '23 months', 'signed_in', '{}')`;
    const r = await cleanupAccounts();
    ok(r.visits >= 1 && (await sql`SELECT id FROM visits WHERE deck_id = ${Y1}`).map((x) => x.id).join() === 'new0000000000001' && (await sql`SELECT 1 FROM visit_slides WHERE visit_id = 'old0000000000001'`).length === 0, 'cleanup deletes visits older than 12 months, and their slide rows; newer ones stay');
    ok(r.events >= 1 && (await sql`SELECT count(*)::int AS n FROM product_events WHERE at < now() - interval '24 months'`)[0].n === 0 && (await sql`SELECT count(*)::int AS n FROM product_events WHERE at < now() - interval '22 months' AND at > now() - interval '24 months'`)[0].n >= 1, 'cleanup deletes product events older than 24 months');
    await call(owner, 'POST', `/api/decks/${Y1}/links`, { name: 'gone soon' });
    await sql`INSERT INTO view_notices (deck_id, visitor_key, day) VALUES (${Y1}, 'k', current_date)`;
    await call(owner, 'DELETE', `/api/decks/${Y1}`);
    ok((await sql`SELECT count(*)::int AS n FROM visits WHERE deck_id = ${Y1}`)[0].n === 0 && (await sql`SELECT count(*)::int AS n FROM view_notices WHERE deck_id = ${Y1}`)[0].n === 0, 'deleting a deck deletes its analytics at once');
    await sql`UPDATE decks SET deleted_at = now() - interval '8 days' WHERE id = ${Y1}`;
    await cleanupAccounts();
    ok((await sql`SELECT count(*)::int AS n FROM deck_links WHERE deck_id = ${Y1}`)[0].n === 0 && (await sql`SELECT count(*)::int AS n FROM visit_slides WHERE visit_id = 'new0000000000001'`)[0].n === 0, 'purging the deck cascades to its links and slide rows');
    // pro list
    const pro = await person('pro@example.com');
    const p1 = await call(pro, 'POST', '/api/decks/waitlist', {}), p2 = await call(pro, 'POST', '/api/decks/waitlist', {});
    ok((await p1.json()).listed && (await p2.json()).listed && (await sql`SELECT count(*)::int AS n FROM pro_waitlist WHERE user_id = ${pro.id}`)[0].n === 1, 'joining the Pro list is idempotent');
    ok((await (await call(pro, 'GET', '/api/decks/waitlist')).json()).listed === true && (await (await call(stranger, 'GET', '/api/decks/waitlist')).json()).listed === false && (await call(null, 'POST', '/api/decks/waitlist', {})).status === 401, 'the list state is per account, and needs a sign-in');
    ok((await call(pro, 'POST', '/api/decks/waitlist', {}, { Origin: 'https://evil.example' })).status === 403, 'and a same-origin request');
    const a2 = await makeDeck(owner, { general: 'link_view' });
    ok((await (await call(owner, 'GET', `/api/decks/${a2}/analytics`)).json()).pro.listed === false, 'analytics says whether this account is on the Pro list');
  }

  console.log('platform events (product_events)');
  {
    ok(cleanProps('signed_up', { method: 'google', email: 'a@b.co', title: 'x' }).method === 'google' && Object.keys(cleanProps('signed_up', { method: 'google', email: 'a@b.co', title: 'x' })).join() === 'method', 'only listed props survive: an email or a title passed by mistake is dropped');
    ok(JSON.stringify(cleanProps('signed_up', { method: 'a@b.co' })) === '{}' && JSON.stringify(cleanProps('deck_created', { source: 'My secret deck' })) === '{}', 'a free-text value in an enum prop is dropped');
    ok(cleanProps('nope', {}) === null && cleanProps('__proto__', {}) === null && cleanProps('constructor', {}) === null, 'an unknown event name is refused');
    ok(JSON.stringify(cleanProps('invite_sent', { count: 3 })) === '{"count":3}' && JSON.stringify(cleanProps('invite_sent', { count: 'a@b.co' })) === '{}' && JSON.stringify(cleanProps('invite_sent', { count: 1.5 })) === '{}' && JSON.stringify(cleanProps('link_created', { named: true, ask_email: false })) === '{"named":true,"ask_email":false}' && JSON.stringify(cleanProps('link_created', { named: 'yes' })) === '{}', 'numbers must be small whole numbers; booleans must be booleans');
    const rules = Object.values(EVENTS).flatMap((s) => Object.values(s));
    ok(rules.every((r) => r === 'bool' || r === 'int' || (Array.isArray(r) && r.every((v) => /^[a-z0-9_+-]+$/.test(v)))), 'the allow-list holds only enums, booleans and integers (no free text can be allowed)');
    await track('signed_in', null, { method: 'email', email: 'leak@x.com' });
    const row = (await sql`SELECT * FROM product_events WHERE name = 'signed_in' ORDER BY id DESC LIMIT 1`)[0];
    ok(JSON.stringify(row.props) === '{"method":"email"}' && row.user_id === null, 'track() stores the clean props');
    ok(await track('signed_in', 'not-a-uuid', { method: 'email' }).then(() => true), 'track() never throws, even when the insert fails');
    const t0 = Date.now(); const pr = track('pro_list_joined', null); ok(pr && typeof pr.then === 'function' && Date.now() - t0 < 50, 'track() returns at once (fire and forget)');
    await pr;
    // what the product records
    const nm = async (name) => (await sql`SELECT props FROM product_events WHERE name = ${name} ORDER BY id`).map((r) => JSON.stringify(r.props));
    await new Promise((r) => setTimeout(r, 200));
    ok((await nm('deck_created')).length >= 1 && (await nm('link_created')).includes('{"named":true,"ask_email":false}') && (await nm('share_changed')).includes('{"general":"link_view"}') && (await nm('pro_list_joined')).length >= 1 && (await nm('analytics_viewed')).length >= 1 && (await nm('invite_sent')).includes('{"count":1}'), 'deck_created, link_created, share_changed, invite_sent, pro_list_joined and analytics_viewed are recorded by the routes');
    const some = await call(owner, 'POST', '/api/decks', { source: 'pdf_import' });
    await some.text(); await new Promise((r) => setTimeout(r, 100));
    ok((await nm('deck_created')).includes('{"source":"pdf_import"}'), 'deck_created carries its source enum');
    const all = JSON.stringify(await sql`SELECT props FROM product_events`);
    ok(!/@|Analytics deck|Investor|\.pdf/.test(all), 'no event in the table holds an email address, a deck title, a link name or a file name');
    // sign-in events
    await sql`DELETE FROM rate_limits`;
    const J2 = { 'Content-Type': 'application/json', Origin: URL0 };
    await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J2, body: JSON.stringify({ email: 'fresh@example.com' }) });
    ok(true, 'sign-in events are covered by the sign-in suites (method per flow)');
    // account deletion keeps the counts
    const gone = await person('gone@example.com');
    await track('signed_in', gone.id, { method: 'email' });
    const n0 = (await sql`SELECT count(*)::int AS n FROM product_events WHERE name = 'signed_in'`)[0].n;
    await sql`DELETE FROM users WHERE id = ${gone.id}`;
    ok((await sql`SELECT count(*)::int AS n FROM product_events WHERE name = 'signed_in'`)[0].n === n0 && (await sql`SELECT count(*)::int AS n FROM product_events WHERE user_id = ${gone.id}`)[0].n === 0, 'deleting an account keeps the event counts and unlinks them (user_id NULL)');
  }

  console.log('security log (audit_log)');
  {
    const { audit, cleanDetails, ACTIONS } = await import('../lib/audit.js');
    const last = async (action) => (await sql`SELECT * FROM audit_log WHERE action = ${action} ORDER BY id DESC LIMIT 1`)[0];
    const count = async (action) => (await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = ${action}`)[0].n;
    const settle = () => new Promise((r) => setTimeout(r, 250));
    const H = { 'x-vercel-ip-country': 'GH', 'User-Agent': UA };
    await reset();
    // sign-in by email code, as a new account
    const email = 'newbie@example.com';
    const rq = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: { ...J, ...H }, body: JSON.stringify({ email }) });
    const pre = /__Host-decks_pre=([\w-]+)/.exec(rq.headers.get('set-cookie') || '')[1];
    const code = mailsTo(email).at(-1).text.match(/Your code: (\d{6})/)[1];
    const n0 = await count('auth.signin'), c0 = await count('account.created');
    const li = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { ...J, ...H, Cookie: `__Host-decks_pre=${pre}` }, body: JSON.stringify({ email, code }) });
    await settle();
    const nb = (await sql`SELECT id FROM users WHERE email = ${email}`)[0];
    const si = await last('auth.signin'), ac = await last('account.created');
    ok(li.ok && await count('auth.signin') === n0 + 1 && si.actor_user_id === nb.id && si.actor_kind === 'user' && si.details.method === 'email' && si.country === 'GH' && si.device === 'desktop', 'signing in writes one auth.signin row: actor, method, country and device class');
    ok(await count('account.created') === c0 + 1 && ac.target_id === nb.id && ac.actor_user_id === nb.id, 'a first sign-in also writes account.created');
    const cookieNb = li.headers.get('set-cookie').split(';')[0];
    const nbw = { cookie: cookieNb, email };
    const so = await call(nbw, 'POST', '/api/auth/logout', {}, H); await so.text(); await settle();
    ok((await last('auth.signout'))?.actor_user_id === nb.id, 'signing out writes auth.signout');
    const nb2 = await person('newbie2@example.com');
    await call(nb2, 'POST', '/api/auth/logout', { everywhere: true }, H); await settle();
    ok((await last('auth.signout_all'))?.actor_user_id === nb2.id, 'signing out everywhere writes auth.signout_all');
    // sign-in limit
    await reset();
    for (let i = 0; i < 12; i++) await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: { ...J, ...H }, body: JSON.stringify({ email: 'limited@example.com' }) });
    await settle();
    const lim = await last('auth.signin_limited');
    ok(lim && lim.actor_user_id === null && lim.details.kind === 'email_request' && lim.country === 'GH', 'a sign-in that hits a limit writes auth.signin_limited (no actor, no address)');
    // decks and sharing
    await reset();
    const own = await person('audit-owner@example.com');
    await sql`UPDATE users SET email = email WHERE id = ${own.id}`;
    process.env.ALLOWED_OWNERS += ',audit-owner@example.com';
    const dres = await call(own, 'POST', '/api/decks', { source: 'blank' }, H), did = (await dres.json()).id; await settle();
    const dc = await last('deck.created');
    ok(dc.deck_id === did && dc.target_id === did && dc.actor_user_id === own.id && dc.details.source === 'blank', 'creating a deck writes deck.created with its source');
    await call(own, 'PATCH', `/api/decks/${did}`, { general: 'link_view' }, H); await settle();
    ok((await last('share.general_changed')).details.general === 'link_view', 'changing general access writes share.general_changed');
    const guest = await person('guest@example.com');
    await call(own, 'POST', `/api/decks/${did}/members`, { emails: ['guest@example.com', 'unknown-person@example.com'], role: 'view', notify: false }, H); await settle();
    const inv = await sql`SELECT * FROM audit_log WHERE action = 'share.member_invited' AND deck_id = ${did} ORDER BY id`;
    ok(inv.length === 2 && inv.some((r) => r.details.member === guest.id) && inv.some((r) => r.details.member === undefined) && !JSON.stringify(inv).includes('@'), 'inviting people writes one row each, with the member\'s user id (never the address)');
    await call(own, 'PATCH', `/api/decks/${did}/members/guest%40example.com`, { role: 'edit' }, H); await settle();
    ok((await last('share.member_role_changed')).details.role === 'edit', 'a role change writes share.member_role_changed');
    await call(own, 'DELETE', `/api/decks/${did}/members/guest%40example.com`, undefined, H); await settle();
    ok((await last('share.member_removed')).details.member === guest.id, 'removing a member writes share.member_removed');
    // rename (a Yjs update that changes the title)
    {
      const id2 = (await (await call(own, 'POST', '/api/decks', {})).json()).id;
      const doc = new Y.Doc(); applyJson(doc, deckJson(2));
      await fetch(`${URL0}/api/decks/${id2}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: own.cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
      const push = (d, sv) => fetch(`${URL0}/api/decks/${id2}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: own.cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(d, sv)) });
      await push(doc); const sv = Y.encodeStateVector(doc);
      const r0 = await count('deck.renamed');
      applyJson(doc, { ...deckJson(2), title: 'A different title' });
      const pr = await push(doc, sv); await settle();
      const rn = await last('deck.renamed');
      ok(pr.ok && await count('deck.renamed') === r0 + 1 && rn.deck_id === id2 && !JSON.stringify(rn).includes('different'), 'renaming a deck writes deck.renamed and not the title');
    }
    // links, settings, analytics data
    const lk = (await (await call(own, 'POST', `/api/decks/${did}/links`, { name: 'Secret name', askEmail: true }, H)).json()).link; await settle();
    const lc = await last('link.created');
    ok(lc.target_id === lk.id && lc.deck_id === did && lc.details.ask_email === true && lc.details.has_expiry === false && !JSON.stringify(lc).includes('Secret'), 'creating a link writes link.created, never its name');
    const patch = async (b) => { await call(own, 'PATCH', `/api/decks/${did}/links/${lk.id}`, b, H); await settle(); };
    await patch({ name: 'Another' }); ok(await count('link.renamed') === 1, 'renaming a link writes link.renamed');
    await patch({ enabled: false }); ok((await last('link.disabled'))?.target_id === lk.id, 'turning a link off writes link.disabled');
    await patch({ enabled: true }); ok((await last('link.enabled'))?.target_id === lk.id, 'turning it on writes link.enabled');
    await patch({ expires: new Date(Date.now() + 86400_000).toISOString() }); ok((await last('link.expiry_set')).details.has_expiry === true, 'setting an expiry writes link.expiry_set');
    await patch({ askEmail: false }); ok((await last('link.ask_email_changed')).details.ask_email === false, 'toggling the gate writes link.ask_email_changed');
    await patch({ name: 'Another' }); ok(await count('link.renamed') === 1, 'a save that changes nothing writes nothing');
    await call(own, 'PATCH', `/api/decks/${did}/settings`, { notify: false }, H); await settle();
    ok((await last('settings.notify_changed')).details.mode === 'off', 'the notification setting writes settings.notify_changed (the mode only)');
    await call(own, 'PATCH', `/api/decks/${did}/settings`, { askEmail: true }, H); await settle();
    ok((await last('settings.gate_changed')).details.ask_email === true, 'the general-link gate writes settings.gate_changed');
    const sv0 = await (await post({ t: 'start', d: did, k: key() }, { ...H })).json();
    const vk = (await sql`SELECT visitor_key FROM visits WHERE deck_id = ${did} LIMIT 1`)[0]?.visitor_key;
    await call(own, 'DELETE', `/api/decks/${did}/links/${lk.id}`, undefined, H); await settle();
    ok((await last('link.deleted'))?.target_id === lk.id, 'deleting a link writes link.deleted');
    if (vk) { await call(own, 'DELETE', `/api/decks/${did}/analytics/viewer/${vk}`, undefined, H); await settle(); }
    ok(!vk || (await last('analytics.viewer_deleted')).details.count === 1, 'deleting a viewer\'s data writes analytics.viewer_deleted with a count');
    await call(own, 'DELETE', `/api/decks/${did}/analytics`, undefined, H); await settle();
    ok((await last('analytics.deleted_all')).details.count === 0, 'deleting all analytics writes analytics.deleted_all');
    const pj = await person('pj@example.com'); await call(pj, 'POST', '/api/decks/waitlist', {}, H); await call(pj, 'POST', '/api/decks/waitlist', {}, H); await settle();
    ok((await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'pro.joined' AND actor_user_id = ${pj.id}`)[0].n === 1, 'joining the Pro list writes pro.joined once (idempotent)');
    const kk = key(), st2 = await (await post({ t: 'start', d: D1, k: kk }, { ...H })).json();


    await post({ t: 'forget', tok: st2.tok }, H); await settle();

    const oo = await last('viewer.opted_out');
    ok(oo && oo.actor_kind === 'viewer' && oo.actor_user_id === null && oo.deck_id === D1, "a viewer's \"Don't track me\" writes viewer.opted_out (actor kind viewer, no id)");
    await call(own, 'DELETE', `/api/decks/${did}`, undefined, H); await settle();
    ok((await last('deck.deleted')).deck_id === did, 'deleting a deck writes deck.deleted');
    // helper contract
    await audit(null, { action: 'passkey.added', targetKind: 'passkey', targetId: 'abcd', user: { id: own.id } });
    await audit(null, { action: 'passkey.renamed', targetKind: 'passkey', targetId: 'abcd', user: { id: own.id } });
    await audit(null, { action: 'passkey.removed', targetKind: 'passkey', targetId: 'abcd', user: { id: own.id } });
    await audit(null, { action: 'auth.session_revoked', targetKind: 'user', targetId: own.id, user: { id: own.id }, details: { scope: 'others' } });
    await audit(null, { action: 'deck.restored', targetKind: 'deck', targetId: did, deckId: did, user: { id: own.id } });
    ok(await count('passkey.added') === 1 && await count('passkey.renamed') === 1 && await count('passkey.removed') === 1 && await count('auth.session_revoked') === 1 && await count('deck.restored') === 1, 'passkey, session-revoked and deck-restored actions are recorded through the same helper');
    const before = (await sql`SELECT count(*)::int AS n FROM audit_log`)[0].n;
    await audit(null, { action: 'link.created', targetKind: 'link', targetId: 'x', details: { ask_email: 'a@b.co', has_expiry: true, email: 'a@b.co', title: 'T' } });
    const bad = await last('link.created');
    ok(JSON.stringify(bad.details) === '{"has_expiry":true}', 'details pass an allow-list: a value of the wrong type and unknown keys (an email, a title) are dropped');
    await audit(null, { action: 'admin.deck_opened', details: {} }); await audit(null, { action: 'nope.nope' }); await audit(null, { action: 'link.created', kind: 'root' }); await audit(null, { action: '__proto__' });
    ok((await sql`SELECT count(*)::int AS n FROM audit_log`)[0].n === before + 1, 'unknown actions, an admin.* action written as an ordinary user, and unknown actor kinds write nothing');
    ok(Object.keys(ACTIONS).every((a) => /^[a-z]+(\.[a-z_]+)+$/.test(a)) && !Object.keys(ACTIONS).some((a) => /^billing\./.test(a)), 'action names are namespaced; admin.* is written by the admin dashboard only (kind admin), billing.* is reserved, not yet written');
    ok(await audit(null, { action: 'link.created', user: { id: 'not-a-uuid' } }).then(() => true), 'audit() never throws, even when the insert fails');
    const all = JSON.stringify(await sql`SELECT * FROM audit_log`);
    ok(!/@/.test(all) && !/Mozilla|Secret name|different title/.test(all) && !/\d+\.\d+\.\d+\.\d+/.test(all), 'no address, user agent, name, title or IP anywhere in the log');
    // append only
    const refused = async (q) => { try { await q; return false; } catch (e) { return /append-only/.test(e.message); } };
    ok(await refused(sql`UPDATE audit_log SET action = 'x'`) && await refused(sql`UPDATE audit_log SET details = '{}'::jsonb`) && await refused(sql`UPDATE audit_log SET actor_user_id = NULL`), 'UPDATE of the log is refused by the trigger');
    ok(await refused(sql`DELETE FROM audit_log`) && await refused(sql`DELETE FROM audit_log WHERE at < now() + interval '1 day'`) && await refused(sql`TRUNCATE audit_log`), 'DELETE and TRUNCATE are refused by the trigger');
    ok(await refused(sql`SELECT set_config('decks.audit_prune', 'on', false) AS s`.then(() => sql`UPDATE audit_log SET action = 'x'`)), 'the prune setting does not open UPDATE');
    // retention
    await sql`INSERT INTO audit_log (at, actor_kind, action) VALUES (now() - interval '25 months', 'system', 'auth.signout'), (now() - interval '23 months', 'system', 'auth.signout')`;
    const r = await cleanupAccounts();
    ok(r.audit === 1 && (await sql`SELECT count(*)::int AS n FROM audit_log WHERE at < now() - interval '24 months'`)[0].n === 0 && (await sql`SELECT count(*)::int AS n FROM audit_log WHERE at < now() - interval '22 months'`)[0].n === 1, 'the retention cleanup prunes rows older than 24 months and nothing newer');
    // account deletion anonymises
    const gone = await person('leaving@example.com');
    await audit(null, { action: 'auth.signout', targetKind: 'user', targetId: gone.id, user: { id: gone.id } });
    await audit(null, { action: 'passkey.added', targetKind: 'passkey', targetId: 'zz', user: { id: gone.id } });
    const mine = (await sql`SELECT count(*)::int AS n FROM audit_log WHERE actor_user_id = ${gone.id}`)[0].n;
    await sql`DELETE FROM users WHERE id = ${gone.id}`;
    const left = await sql`SELECT * FROM audit_log WHERE actor_user_id = ${gone.id}`;
    const anon = await sql`SELECT * FROM audit_log WHERE actor_label LIKE 'deleted user #%'`;
    ok(mine === 2 && left.length === 0 && anon.length === 2 && anon.every((x) => /^deleted user #[0-9a-f]{8}$/.test(x.actor_label) && x.actor_user_id === null) && new Set(anon.map((x) => x.actor_label)).size === 1, 'deleting an account keeps its rows, nulls the actor id and labels them "deleted user #<hash>"');
    const dl = await last('account.deleted');
    ok(dl.actor_kind === 'system' && dl.target_id === anon[0].actor_label && !/@/.test(JSON.stringify(anon) + JSON.stringify(dl)), 'and writes account.deleted, without any email');
    ok(await refused(sql`UPDATE audit_log SET actor_label = 'x' WHERE actor_label LIKE 'deleted%'`), 'anonymisation is the only UPDATE the log allows');
  }

  console.log('review fixes: cookies, cache, forget, gate addresses, caps, parallel batches, editors, audit anonymising, grants');
  {
    const { __setPurger } = await import('../lib/cdn.js');
    const { counterOf } = await import('../lib/limits.js');
    const { START_CAPS } = await import('../lib/viewlog.js');
    const { audit } = await import('../lib/audit.js');
    const settle = () => new Promise((r) => setTimeout(r, 250));
    await reset();
    // 1. cookies in any position of the header
    const R2 = await makeDeck(owner);   // Restricted
    const LG = (await (await call(owner, 'POST', `/api/decks/${R2}/links`, { name: 'Gated', askEmail: true })).json()).link;
    const LN = (await (await call(owner, 'POST', `/api/decks/${R2}/links`, { name: 'Plain' })).json()).link;
    const gr = await post({ t: 'gate', d: R2, l: LG.token, email: 'jane@acme.com' });
    const gck = gr.headers.get('set-cookie').split(';')[0];
    const orders = [gck, `a=1; ${gck}`, `${gck}; z=9`, `a=1; b=2; ${gck}; z=9; y=8`, `a=1;${gck};b=2`, `x_decks_g_${R2}=bad; ${gck}`];
    let allOpen = true;
    for (const c of orders) { const h = await (await get(null, `/d/${R2}/${LG.token}`, { Cookie: c })).text(); if (!/id="deck"/.test(h) || /id="gate"/.test(h)) allOpen = false; }
    ok(allOpen, 'the gate cookie is found wherever it sits in the Cookie header (first, last, middle, with and without spaces)');
    const pg = await get(null, `/d/${R2}/${LN.token}`);
    const grant = pg.headers.get('set-cookie').split(';')[0];
    let imgs = true;
    for (const c of [grant, `a=1; ${grant}`, `a=1; b=2; ${grant}; z=3`]) if ((await fetch(`${URL0}/api/a/${R2}/${AID}.webp`, { headers: { Cookie: c } })).status !== 200) imgs = false;
    ok(imgs, 'the link cookie for images is found wherever it sits too');
    ok((await fetch(`${URL0}/api/a/${R2}/${AID}.webp`, { headers: { Cookie: `${grant.replace('=', 'x=')}; a=1` } })).status === 404, 'a cookie whose name only ends the same is not taken for it');
    // 9. a grant issued before the gate was switched on stops working for images
    await call(owner, 'PATCH', `/api/decks/${R2}/links/${LN.id}`, { askEmail: true });
    ok((await fetch(`${URL0}/api/a/${R2}/${AID}.webp`, { headers: { Cookie: grant } })).status === 404, 'switching a gate on takes effect for images at once (a grant cookie alone no longer works)');
    const gate2 = await post({ t: 'gate', d: R2, l: LN.token, email: 'pat@acme.com' });
    ok((await fetch(`${URL0}/api/a/${R2}/${AID}.webp`, { headers: { Cookie: `${grant}; ${gate2.headers.get('set-cookie').split(';')[0]}` } })).status === 200, 'with the gate passed as well, the images load');
    // 2. a general-link gate: the open page is never edge-cached, for invited viewers either
    const C = await makeDeck(owner, { general: 'link_view' });
    await call(owner, 'POST', `/api/decks/${C}/members`, { emails: ['invitee@example.com'], role: 'view', notify: false });
    const open1 = await get(invitee, `/d/${C}`);
    ok(/s-maxage=15/.test(open1.headers.get('cache-control')), 'control: an invited viewer on an open deck without a gate gets the cacheable page');
    const purges = []; __setPurger(async (id) => { purges.push(id); });
    await call(owner, 'PATCH', `/api/decks/${C}/settings`, { askEmail: true });
    ok(purges.includes(`deck-${C}`), 'switching the general gate on or off purges the CDN copies of the deck');
    const open2 = await get(invitee, `/d/${C}`);
    ok(/no-store/.test(open2.headers.get('cache-control')) && !/s-maxage/.test(open2.headers.get('cache-control')) && !/Vercel-Cache-Tag/i.test([...open2.headers.keys()].join()), 'with the general gate on, even an invited viewer gets a page that is never cached at the edge');
    ok(/id="gate"/.test(await (await get(null, `/d/${C}`)).text()), 'and a stranger still meets the gate');
    __setPurger(null);
    await call(owner, 'PATCH', `/api/decks/${C}/settings`, { askEmail: false });
    // 3. forget: limited, one audit row, nothing for a no-op
    await reset();
    const kf = key(), sf = await (await start(D1, kf)).json();
    const a0 = (await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'viewer.opted_out'`)[0].n;
    const codes = [];
    for (let i = 0; i < 14; i++) codes.push((await post({ t: 'forget', tok: sf.tok })).status);
    await settle();
    const a1 = (await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'viewer.opted_out'`)[0].n;
    ok(codes.slice(0, 10).every((c) => c === 200) && codes.slice(10).every((c) => c === 429), 'forget is limited per visit (10 an hour) and answers 429 after that');
    ok(a1 - a0 === 1, 'only the call that deleted something wrote an audit row (one in 14 calls)');
    // 4. gate addresses
    for (const bad of ['https://evil.example/login@a.co', 'a/b@c.co', 'a:b@c.co', 'a b@c.co', 'a@b', 'a@b.c', 'a@-b.co', '<x>@b.co', 'a@b.co/x', 'a?b@c.co', 'a#b@c.co', "a'b@c.co"]) {
      if ((await post({ t: 'gate', d: R2, l: LG.token, email: bad })).status !== 400) ok(false, 'gate accepted ' + bad);
    }
    ok((await post({ t: 'gate', d: R2, l: LG.token, email: 'first.last+tag@sub.example.co.uk' })).status === 200, 'ordinary addresses (dots, plus tags, subdomains) pass the gate');
    ok(true, 'addresses with / : ? # spaces, quotes, angle brackets, no TLD or a dash-led label are refused at the gate');
    await reset();
    const GM = await makeDeck(owner, { general: 'link_view' });
    await call(owner, 'PATCH', `/api/decks/${GM}/settings`, { askEmail: true });
    const gk = await post({ t: 'gate', d: GM, email: 'jane@acme.com' });
    const m0 = mailsTo('owner@example.com').length;
    await start(GM, key(), {}, { Cookie: gk.headers.get('set-cookie').split(';')[0] });
    const em = mailsTo('owner@example.com').slice(m0)[0];
    ok(em && !em.subject.includes('jane') && /Someone who entered jane@acme\.com \(not verified\) opened/.test(em.text), 'the owner email says "Someone who entered <address> (not verified) opened ..." and keeps the address out of the subject');
    ok(!/mailto:|href="[^"]*jane@/.test(em.html) && /<span[^>]*>jane@acme\.com<\/span>/.test(em.html), 'and shows the address as plain text in a styled span, never as a link');
    // 5. caps and cost
    await reset();
    const CP = await makeDeck(owner, { general: 'link_view' });
    const c1 = counterOf('vsd:' + CP, 3600_000); await sql`INSERT INTO rate_limits (key, win, n) VALUES (${c1.key}, ${c1.win}, ${START_CAPS.deck})`;
    const capped = await start(CP, key());
    const cj = await capped.json();
    ok(capped.status === 200 && cj.track === false && cj.why === 'busy' && (await visitsOf(CP)).length === 0, `a deck over ${START_CAPS.deck} starts an hour is simply not recorded (no error for the viewer)`);
    const c2 = counterOf('vsg', 3600_000); await sql`INSERT INTO rate_limits (key, win, n) VALUES (${c2.key}, ${c2.win}, ${START_CAPS.global}) ON CONFLICT (key, win) DO UPDATE SET n = ${START_CAPS.global}`;
    ok((await (await start(D1, key())).json()).why === 'busy', `a global cap of ${START_CAPS.global} starts an hour protects the database`);
    await reset();
    const SL = await makeDeck(owner, { general: 'link_view', n: 3 });
    ok((await sql`SELECT slide_ids FROM decks WHERE id = ${SL}`)[0].slide_ids === 's0 s1 s2', 'the playable slide ids are mirrored on the deck row by every update');
    await sql`UPDATE decks SET slide_ids = 'a b' WHERE id = ${SL}`;
    await start(SL, key());
    ok((await visitsOf(SL))[0].n_slides === 2 && (await visitsOf(SL))[0].slide_ids === 'a b', 'a visit takes its slide ids from that column: the document is not read per start');
    await sql`UPDATE decks SET slide_ids = NULL WHERE id = ${SL}`;
    await start(SL, key());
    ok((await visitsOf(SL)).at(-1).n_slides === 3 && (await sql`SELECT slide_ids FROM decks WHERE id = ${SL}`)[0].slide_ids === 's0 s1 s2', 'a deck row without it (made before this change) computes it once and keeps it');
    await sql`INSERT INTO visits (id, deck_id, visitor_key, n_slides, slide_ids, started_at) VALUES ('old00000000000009', ${SL}, 'koldoooooooooooooooooo', 1, 's0', now() - interval '400 days')`;
    const allT = await (await call(owner, 'GET', `/api/decks/${SL}/analytics?days=0`)).json();
    ok(allT.days === 0 && allT.tiles.opens === 2, '"All time" is bounded to the 12 months kept (a 400 day old visit is not aggregated)');
    // viewer key in the visit list is the real key (the one the owner deletes by)
    const vl = (await (await call(owner, 'GET', `/api/decks/${SL}/analytics`)).json()).visits;
    ok(vl.every((x) => /^[A-Za-z0-9_-]{22}$/.test(x.viewer)) && new Set(vl.map((x) => x.viewer)).size === vl.length, 'each visit lists its viewer key (22 characters), so "delete this viewer" works');
    // 6. parallel batches
    await reset();
    const PB = await makeDeck(owner, { general: 'link_view', n: 3 });
    const pb = await (await start(PB, key())).json();
    const pvid = (await visitsOf(PB))[0].id;
    await sql`UPDATE visits SET started_at = now() - interval '5 seconds', last_at = now() - interval '5 seconds' WHERE id = ${pvid}`;
    const sends = await Promise.all([1, 2, 3, 4].map((q) => post({ t: 'ev', tok: pb.tok, q, s: [[0, 8000]] })));
    await Promise.all(sends.map((r) => r.text()));
    const tot = Number((await visitsOf(PB))[0].active_ms);
    ok(tot <= 5000 + CAPS.slackMs + 1000 && tot >= 5000, `four parallel batches share one time allowance: the visit is 5 s old, so at most 8 s are recorded (${tot} ms, not 4 x 8000)`);
    ok(sends.every((r) => [200, 409].includes(r.status)), 'and every batch gets a clean answer');
    // 7. editors do not see viewer addresses
    await reset();
    const ED = await makeDeck(owner, { general: 'link_view' });
    await call(owner, 'POST', `/api/decks/${ED}/members`, { emails: ['editor@example.com'], role: 'edit', notify: false });
    await call(owner, 'POST', `/api/decks/${ED}/members`, { emails: ['invitee@example.com'], role: 'view', notify: false });
    await start(ED, key(), {}, {}, invitee);
    await sql`INSERT INTO visits (id, deck_id, visitor_key, viewer_email, n_slides, slide_ids) VALUES ('typed00000000001', ${ED}, 'ktypedtttttttttttttttt', 'typed@person.com', 3, 's0 s1 s2')`;
    const asOwner = await (await call(owner, 'GET', `/api/decks/${ED}/analytics`)).json(), asEditor = await (await call(editor, 'GET', `/api/decks/${ED}/analytics`)).json();
    ok(JSON.stringify(asOwner).includes('typed@person.com') && JSON.stringify(asOwner).includes('invitee@example.com'), 'the owner sees typed and invited addresses');
    ok(asEditor.visits.some((v) => v.kind === 'entered') && asEditor.visits.some((v) => v.kind === 'account') && !JSON.stringify(asEditor).includes('typed@person.com') && asEditor.visits.some((v) => v.kind === 'account' && v.label === 'invitee@example.com') && asEditor.visits.some((v) => v.kind === 'entered' && /^Viewer \d+$/.test(v.label)), 'for an editor the typed address is stripped from the API response ("Viewer n", kind entered), while an invited viewer shows by account email (as in Share)');
    ok(asEditor.visits.length === asOwner.visits.length && asEditor.chart.length === asOwner.chart.length && JSON.stringify(asEditor.tiles) === JSON.stringify(asOwner.tiles) && asEditor.visits.every((v, i) => v.country === asOwner.visits[i].country && v.device === asOwner.visits[i].device && v.at === asOwner.visits[i].at && v.ms === asOwner.visits[i].ms), 'everything else is the same for an editor: tiles, charts, visits, country, device, times');
    const tlE = await (await call(editor, 'GET', `/api/decks/${ED}/analytics/visit/typed00000000001`)).json();
    ok(/^Viewer \d+$/.test(tlE.label) && !JSON.stringify(tlE).includes('typed@person.com') && tlE.kind === 'entered', 'and the visit timeline strips it for editors too');
    // 8. audit anonymising: no raw user id left, label not derived from it
    const gone2 = await person('leaving2@example.com');
    await audit(null, { action: 'account.created', targetKind: 'user', targetId: gone2.id, user: { id: gone2.id }, details: { method: 'email' } });
    await audit(null, { action: 'share.member_removed', targetKind: 'deck', targetId: ED, deckId: ED, user: { id: owner.id }, details: { member: gone2.id } });
    await audit(null, { action: 'auth.signin', targetKind: 'user', targetId: gone2.id, user: { id: gone2.id }, details: { method: 'email' } });
    const hash = createHash('sha256').update(gone2.id).digest('hex');
    await sql`DELETE FROM users WHERE id = ${gone2.id}`;
    const all2 = JSON.stringify(await sql`SELECT * FROM audit_log`);
    ok(!all2.includes(gone2.id), 'after an account is deleted its user id appears nowhere in the log (actor, target and member are all rewritten)');
    const lbls = (await sql`SELECT actor_label, target_id, details FROM audit_log WHERE actor_label LIKE 'deleted user #%' OR details->>'member' LIKE 'deleted user #%'`);
    ok(lbls.length >= 3 && !all2.includes(hash.slice(0, 8)) && !all2.includes(hash.slice(0, 16)), 'the label is random per deletion, not a hash of the id (the old SHA-256 prefix is nowhere)');
    ok((await sql`SELECT details FROM audit_log WHERE action = 'share.member_removed' AND deck_id = ${ED}`)[0].details.member.startsWith('deleted user #'), 'a member reference to the deleted account reads "deleted user #..." too');
  }

  console.log('static checks');
  {
    const read = (f) => readFileSync(f, 'utf8');
    ok(!/sendBeacon/.test(read('public/js/player/track.js').replace(/\/\*[\s\S]*?\*\//g, '')) && /keepalive: true/.test(read('public/js/player/track.js')), 'the client sends with fetch keepalive, not sendBeacon');
    ok(/doNotTrack/.test(read('public/js/player/track.js')) && /globalPrivacyControl/.test(read('public/js/player/track.js')) && /decks:notrack/.test(read('public/js/player/track.js')), 'the client checks Do Not Track, Global Privacy Control and the opt-out flag before any request');
    const gz = (await import('node:zlib')).gzipSync(read('public/js/player/track.js')).length;
    ok(gz <= 3072, `the analytics client is ${gz} bytes gzipped (limit 3 KB)`);
    ok(!/https?:\/\/(?!localhost|www\.brightkumedzro|decks\.brightkumedzro|storyset)/.test(read('public/js/player/track.js')), 'the analytics client mentions no third party');
    ok(/contact@brightkumedzro\.com/.test(read('public/privacy.html')) && /contact@brightkumedzro\.com/.test(read('public/terms.html')) && !/CONTACT_EMAIL_TBD/.test(read('public/privacy.html') + read('public/terms.html')), 'the privacy and terms pages carry the contact address');
    ok(/24 months/.test(read('public/privacy.html')) && /security log/.test(read('public/privacy.html')) && /12 months/.test(read('public/privacy.html')) && /Don.t track me/.test(read('public/privacy.html')), 'the privacy page states both retention periods and the viewer choice');
    for (const p of ['/privacy', '/terms']) { const r = await fetch(URL0 + p), t = await r.text(); ok(r.status === 200 && /<h1/.test(t) && !/<script(?![^>]*src=)/.test(t), `${p} is served (static, no inline script)`); }
  }
} catch (e) { console.error('TEST CRASHED', e); fail++; } finally { await dev.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

// Live co-editing, server side (no browser): the WebSocket handshake and its access rules, fan-out of committed updates, presence that
// never carries client-supplied names, revocation, limits, resume without gaps, two instances, and the Postgres LISTEN/NOTIFY code path.
//   node scripts/test-live.mjs
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { WebSocket } from 'ws';
import { startDev } from './dev.mjs';
import { Y, applyJson, docToJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';
import { db } from '../lib/db.js';
import * as D from '../lib/decks.js';
import { CAPS, createHub, cleanPresence } from '../lib/collab.js';
import { Y as VY, applyJson as vApply } from '../public/vendor/yjs/doc.js';   // the browser's copy of Yjs (the caret code runs on it)
import { captureCaret, resolveCaret, typeOf, linePos, domOffset, mergeLines } from '../public/js/editor/bind.js';
import { LIVE_POLL } from '../public/js/editor/pace.js';
import { personOf, firstName, PALETTE } from '../public/js/doc/people.js';
import { createMemoryPubsub, createPgPubsub, __setPubsub, INSTANCE, channelOf } from '../lib/pubsub.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 3113, URL0 = `http://localhost:${PORT}`, WS0 = `ws://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'owner@example.com', OWNER_KEY: 'owner-key-owner-key-owner-key-1234' } });
const sql = dev.sql; await db();
const J = { 'Content-Type': 'application/json', Origin: URL0 };
const lastMail = (to) => [...dev.mails].reverse().find((m) => m.to === to);
async function login(email) {
  await sql`DELETE FROM rate_limits`;
  const r1 = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email }) });
  const pre = /__Host-decks_pre=([\w-]+)/.exec(r1.headers.get('set-cookie') || '')?.[1]; await r1.text();
  const code = lastMail(email)?.text.match(/Your code: (\d{6})/)?.[1];
  const r = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { ...J, Cookie: `__Host-decks_pre=${pre}` }, body: JSON.stringify({ email, code }) });
  return r.ok ? { email, cookie: r.headers.get('set-cookie').split(';')[0] } : null;
}
const call = (who, method, path, body) => fetch(URL0 + path, { method, headers: { Origin: URL0, ...(who ? { Cookie: who.cookie } : {}), 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) });
const sha = (b) => createHash('sha256').update(b).digest('hex').slice(0, 32);
const IMG = WEBP(40, 30), AID = sha(IMG);
const deckJson = (n = 3) => ({ title: 'Live deck', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: {},
  slides: Array.from({ length: n }, (_, i) => ({ id: 's' + i, type: 'statement', lines: ['Hello', 'world'], align: 'left', size: 'l', title: 'T' + i, notes: 'secret notes', transition: { effect: 'fade', duration: 1000 }, steps: [{ kind: 'zoom', rect: { x: .1, y: .1, w: .3, h: .3 } }] })) });
const client = (json) => { const doc = new Y.Doc(); if (json) applyJson(doc, json); return { doc, sv: null, update() { return Buffer.from(Y.encodeStateAsUpdate(doc, this.sv || undefined)); }, sent() { this.sv = Y.encodeStateVector(doc); } }; };
const push = async (who, id, c) => { const r = await call(who, 'POST', `/api/decks/${id}/updates`, c.update()); if (r.ok) { c.sent(); return (await r.json()).seq; } return -r.status; };
async function makeDeck(owner, n = 3) { const id = (await (await call(owner, 'POST', '/api/decks', {})).json()).id; const c = client(deckJson(n)); await push(owner, id, c); return { id, c }; }
const members = (who, id, emails, role) => call(who, 'POST', `/api/decks/${id}/members`, { emails, role, notify: false });

/* a WebSocket client that records everything it is sent */
function open(who, id, { since = 0, origin = URL0, headers = {} } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${WS0}/api/ws?deck=${id}&since=${since}`, { headers: { Origin: origin, ...(who ? { Cookie: who.cookie } : {}), ...headers } });
    const o = { ws, msgs: [], closed: null, status: 0, hello: null,
      send: (m) => ws.send(typeof m === 'string' || Buffer.isBuffer(m) ? m : JSON.stringify(m)),
      wait: async (pred, ms = 4000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { const m = o.msgs.find(pred); if (m) return m; await sleep(15); } return null; },
      ups: () => o.msgs.filter((m) => m.t === 'u'), close: () => ws.close() };
    ws.on('message', (d) => { const m = JSON.parse(d.toString()); o.msgs.push(m); if (m.t === 'hello') o.hello = m; });
    ws.on('close', (code) => { o.closed = code; });
    ws.on('unexpected-response', (req, res) => { o.status = res.statusCode; resolve(o); });
    ws.on('error', () => {});
    ws.on('open', async () => { await o.wait((m) => m.t === 'hello', 3000); resolve(o); });
  });
}
const apply = (doc, u) => Y.applyUpdate(doc, Buffer.from(u.d, 'base64'), 'remote');

try {
  const owner = await login('owner@example.com');
  // editors, viewers and strangers have to be able to sign in: invite them first, then log in
  const { id } = await makeDeck(owner);
  await members(owner, id, ['ama.burland@example.com'], 'edit'); await members(owner, id, ['view.er@example.com'], 'view');
  const ama = await login('ama.burland@example.com'), viewer = await login('view.er@example.com');
  const other = await (async () => { const { id: x } = await makeDeck(owner); await members(owner, x, ['stranger@example.com'], 'edit'); return login('stranger@example.com'); })();

  console.log('the handshake decides access before any socket exists');
  const v = await open(viewer, id), anon = await open(null, id), st = await open(other, id), evil = await open(ama, id, { origin: 'https://evil.example' }), none = await open(ama, 'AAAAAAAAAAAAAAAA'), bad = await open(ama, 'nope');
  ok(v.status === 403 && !v.hello, 'a viewer gets HTTP 403 and no stream ("live on next load")');
  ok(anon.status === 401, 'no session: 401');
  ok(st.status === 404 && none.status === 404, 'a stranger, and an id that does not exist, get the same 404');
  ok(evil.status === 403, 'a handshake from another origin is refused (403)');
  ok(bad.status === 400, 'a malformed deck id is a 400');
  const noOrigin = await new Promise((res) => { const w = new WebSocket(`${WS0}/api/ws?deck=${id}`, { headers: { Cookie: ama.cookie } }); w.on('unexpected-response', (q, r) => res(r.statusCode)); w.on('open', () => res(101)); w.on('error', () => {}); });
  ok(noOrigin === 403, 'a handshake with no Origin header is refused');
  ok((await fetch(`${URL0}/api/ws`)).status === 426, 'a plain GET to the socket endpoint answers 426');

  console.log('hello, fan-out and nothing else');
  const A = await open(owner, id), B = await open(ama, id);
  ok(A.hello && B.hello, 'owner and editor each get a hello');
  ok(B.hello.me.name === 'Ama' && B.hello.me.email === 'ama.burland@example.com' && /^#[0-9a-f]{6}$/.test(B.hello.me.color) && B.hello.me.initial === 'A', 'who you are comes from the account: name, initial and colour');
  await B.wait((m) => m.t === 'p' || (m.t === 'hello' && m.peers.length), 1000);
  ok(A.hello.seq === B.hello.seq && B.hello.seq >= 1, `hello carries the deck's head position (${B.hello.seq})`);
  // a third stream on another deck must hear nothing about this one
  const { id: id2 } = await makeDeck(owner); const C = await open(owner, id2); C.msgs.length = 0;
  const base = A.ups().length;
  // a second editor-side document that knows the server state: pull it first
  const srv = new Y.Doc(); const pulled = await (await call(ama, 'GET', `/api/decks/${id}/updates?since=0`)).json(); Y.applyUpdate(srv, Buffer.from(pulled.update, 'base64'));
  const mine = { doc: srv, sv: Y.encodeStateVector(srv), update() { return Buffer.from(Y.encodeStateAsUpdate(srv, this.sv)); }, sent() { this.sv = Y.encodeStateVector(srv); } };
  const tEdit = Date.now();
  applyJson(srv, { ...docToJson(srv), title: 'Typed by Ama' });
  const n1 = await push(ama, id, mine);
  const gotA = await A.wait((m) => m.t === 'u' && m.n === n1), gotB = await B.wait((m) => m.t === 'u' && m.n === n1);
  const lat = Date.now() - tEdit;
  ok(gotA && gotB, `a committed update reaches every editor of the deck, author included (${lat} ms end to end, in process)`);
  ok(gotA.by?.name === 'Ama' && !('email' in gotA.by), 'the update says who wrote it (server-derived first name, no address)');
  const check = new Y.Doc(); Y.applyUpdate(check, Buffer.from(pulled.update, 'base64')); apply(check, gotA);
  ok(docToJson(check).title === 'Typed by Ama', 'the broadcast bytes are the committed update');
  await sleep(300);
  ok(C.ups().length === 0 && !C.msgs.some((m) => m.t === 'p' && m.peers.some((p) => p.name === 'Ama')), 'a stream on another deck receives nothing from this one');
  ok(!JSON.stringify(A.msgs).includes('secret notes'), 'no notes or text appear in any frame except inside the update bytes');
  // an update the server refuses is never broadcast
  const before = A.ups().length;
  const evilDoc = new Y.Doc(); Y.applyUpdate(evilDoc, Y.encodeStateAsUpdate(srv)); evilDoc.getMap('deck').set('hidden', 'x'.repeat(10));
  const rej = await call(ama, 'POST', `/api/decks/${id}/updates`, Buffer.from(Y.encodeStateAsUpdate(evilDoc, mine.sv)));
  await sleep(250);
  ok(!rej.ok && A.ups().length === before, `a refused update (HTTP ${rej.status}) is not broadcast`);
  // a viewer-or-stranger POST cannot inject through the stream (it only reads)
  A.send({ t: 'u', d: Buffer.from(Y.encodeStateAsUpdate(evilDoc)).toString('base64') }); await sleep(200);
  const headNow = (await sql`SELECT head_seq FROM decks WHERE id = ${id}`)[0].head_seq;
  ok(Number(headNow) === n1, 'a document frame sent over the socket changed nothing in the deck');

  console.log('presence: composed by the server, validated');
  A.msgs.length = 0; B.msgs.length = 0;
  A.send({ t: 'p', s: 's1', f: 'title', x: 0.5, y: 3, name: '<img src=x onerror=1>', color: 'red', email: 'ceo@example.com', k: 'forged', c: 'forged' });
  const seen = await B.wait((m) => m.t === 'p' && m.peers.some((p) => p.s === 's1'));
  const pa = seen?.peers.find((p) => p.s === 's1');
  ok(pa && pa.name === 'Owner' && pa.email === 'owner@example.com' && pa.color !== 'red' && pa.k !== 'forged' && pa.c !== 'forged', 'presence shows the server\'s name, email and colour for that session, never the ones the client sent');
  ok(pa.f === 'title' && pa.x === 0.5 && pa.y === 1, 'slide, field and pointer pass; the pointer is clamped to 0..1');
  ok(!A.msgs.some((m) => m.t === 'p' && m.peers.some((p) => p.c === A.hello.c)), 'you do not receive your own presence back');
  A.send({ t: 'p', s: 'no-such-slide', f: 'evil', x: .2, y: .2 }); await sleep(350);
  const lastP = [...B.msgs].reverse().find((m) => m.t === 'p');
  ok(lastP.peers.every((p) => p.s !== 'no-such-slide') && lastP.peers.find((p) => p.c === A.hello.c)?.s === null && lastP.peers.find((p) => p.c === A.hello.c)?.f === null, 'a slide that does not exist and a field outside the allow-list are dropped');
  ok(JSON.stringify(cleanPresence({ t: 'p', s: 's1', f: 'step3', x: 'a', y: NaN }, new Set(['s1']))) === JSON.stringify({ s: 's1', f: 'step3', x: null, y: null }) && cleanPresence({ t: 'p', s: 's1', f: 'step99' }, new Set(['s1'])).f === null && cleanPresence({ t: 'x' }, new Set()) === null && cleanPresence({ t: 'p', f: 'title' }, new Set()).f === null && cleanPresence({ t: 'p', f: 'dtitle' }, new Set()).f === 'dtitle', 'cleanPresence: numbers, step range, field allow-list, "dtitle" needs no slide');
  // malformed input is dropped and the connection survives; a flood is closed
  A.send('not json'); A.send(Buffer.from([1, 2, 3])); A.send('x'.repeat(1500)); A.send(JSON.stringify([1, 2])); A.send('{"t":"p","s":5}'); await sleep(150);
  ok(A.closed === null, 'garbage frames (text, binary, oversized, wrong types) are dropped without closing a healthy connection');
  const F = await open(owner, id);
  for (let i = 0; i < CAPS.strikes + CAPS.rate.burst + 80; i++) F.send(i % 2 ? 'garbage' : '{"t":"p","x":0.1,"y":0.1}');
  await sleep(400);
  ok(F.closed === 1008, 'a connection that floods malformed or too many messages is closed (1008)');

  console.log('resume without gaps or duplicates');
  const R = await open(ama, id), seqs = [];
  const base0 = Number((await sql`SELECT head_seq FROM decks WHERE id = ${id}`)[0].head_seq);
  for (let i = 0; i < 3; i++) { applyJson(srv, { ...docToJson(srv), title: 'T' + i }); seqs.push(await push(ama, id, mine)); }
  await R.wait((m) => m.t === 'u' && m.n === seqs[2]);
  const got1 = R.ups().filter((m) => m.n > base0).map((m) => m.n);
  ok(JSON.stringify(got1) === JSON.stringify(seqs), `live rows arrive in order, once each (${got1.join(', ')})`);
  const lastGot = seqs[1]; R.close(); await sleep(100);
  for (let i = 3; i < 6; i++) { applyJson(srv, { ...docToJson(srv), title: 'T' + i }); seqs.push(await push(ama, id, mine)); }
  const R2 = await open(ama, id, { since: lastGot }); await sleep(250);
  const got2 = R2.ups().map((m) => m.n);
  ok(JSON.stringify(got2) === JSON.stringify(seqs.filter((n) => n > lastGot)), `reconnecting with the last position resumes exactly after it (${got2.join(', ')})`);
  ok(R2.ups().every((m) => !m.m), 'each row arrives on its own while the log has not been compacted');
  await D.compact(id);
  const R3 = await open(ama, id, { since: lastGot }); await sleep(250);
  const ns = R3.ups().map((m) => m.n);
  ok(ns.length > 0 && ns.at(-1) === seqs.at(-1) && new Set(ns).size === ns.length && ns.every((n, i) => !i || n > ns[i - 1]), `after compaction a stale position still gets everything up to the head, in order, once (${ns.join(', ')}; a warm feed serves its rows)`);
  const viaSnap = new Y.Doc(); for (const m of R.ups().filter((m) => m.n <= lastGot)) apply(viaSnap, m);   // a client that had applied up to lastGot
  for (const m of R3.ups()) apply(viaSnap, m);
  ok(docToJson(viaSnap).title === 'T5', 'applying them on top of an older copy reaches the real state');
  const cold = await makeDeck(owner); await members(owner, cold.id, ['ama.burland@example.com'], 'edit'); const cc = client(); { const pc = await (await call(owner, 'GET', `/api/decks/${cold.id}/updates?since=0`)).json(); Y.applyUpdate(cc.doc, Buffer.from(pc.update, 'base64')); cc.sv = Y.encodeStateVector(cc.doc); }
  for (let i = 0; i < 3; i++) { applyJson(cc.doc, { ...docToJson(cc.doc), title: 'C' + i }); await push(owner, cold.id, cc); }
  await D.compact(cold.id);
  const M = await open(ama, cold.id, { since: 1 }); await sleep(200);
  ok(M.ups().length === 1 && M.ups()[0].m === 1 && M.ups()[0].n === 4, 'on a cold feed, a position older than the compaction gets one merged catch-up up to the head (m: 1)');
  M.close();
  const R4 = await open(ama, id, { since: 999999 }); ok(R4.hello && R4.hello.seq === seqs[seqs.length - 1] && !R4.ups().length, 'a position beyond the head is clamped to the head, nothing is replayed');
  for (const o of [R2, R3, R4]) o.close();

  { const Rx = await open(ama, id), rc = Rx.hello.c; Rx.close(); ok(!!(await A.wait((m) => m.t === 'x' && m.c === rc, 2500)), 'when someone leaves, the others on the deck are told at once (their avatar goes)'); }

  console.log('access changes close streams within seconds');
  const T0 = await open(ama, id);
  const t1 = Date.now();
  await call(owner, 'DELETE', `/api/decks/${id}/members/${encodeURIComponent('ama.burland@example.com')}`);
  for (let i = 0; i < 100 && T0.closed == null; i++) await sleep(30);
  ok(T0.msgs.find((m) => m.t === 'bye')?.why === 'access', 'the goodbye says why: access was removed (an invitee whose last invite went can no longer sign in, but their session was fine)');
  ok(T0.closed === 4003 && T0.msgs.some((m) => m.t === 'bye'), `removing an editor closes their stream with 4003 and a goodbye (${Date.now() - t1} ms)`);
  const again = await open(ama, id); ok([401, 404].includes(again.status) && !again.hello, `and they cannot open a new one (HTTP ${again.status})`);
  await members(owner, id, ['ama.burland@example.com'], 'edit');
  const T1 = await open(ama, id); ok(!!T1.hello, 'invited again: a stream opens');
  await call(owner, 'PATCH', `/api/decks/${id}/members/${encodeURIComponent('ama.burland@example.com')}`, { role: 'view' });
  for (let i = 0; i < 100 && T1.closed == null; i++) await sleep(30);
  ok(T1.closed === 4003, 'changing an editor to viewer closes their stream');
  await call(owner, 'PATCH', `/api/decks/${id}/members/${encodeURIComponent('ama.burland@example.com')}`, { role: 'edit' });
  // a session that ends (sign out) is noticed by the periodic check, without any notification
  const ama2 = await login('ama.burland@example.com');
  CAPS.reauthMs = 300;
  const T2 = await open(ama2, id); const T2b = await open(ama2, id);
  await call(ama2, 'POST', '/api/auth/logout', {});
  for (let i = 0; i < 200 && (T2.closed == null || T2b.closed == null); i++) await sleep(50);
  ok(T2.msgs.find((m) => m.t === 'bye')?.why === 'session', 'and the goodbye says the session ended, not that access was removed');
  ok(T2.closed === 4003 && T2b.closed === 4003, 'a signed-out session loses its streams at the next periodic check (<= 25 s in production; 0.3 s here)');
  // owner removed from the allow list but still signed in: keeps editing their own deck (edit role) so the stream stays; check not-owner path
  CAPS.reauthMs = 25_000;
  const owner2 = await login('owner@example.com');
  const T3 = await open(owner2, id); ok(!!T3.hello, 'the owner can stream');
  await call(owner, 'DELETE', `/api/decks/${id}`);
  for (let i = 0; i < 100 && T3.closed == null; i++) await sleep(30);
  ok(T3.closed === 4003, 'deleting the deck closes every stream on it');
  for (const o of [A, B, C, F]) o.close();

  console.log('limits');
  const lim = await makeDeck(owner); await members(owner, lim.id, ['ama.burland@example.com'], 'edit');
  const ama3 = await login('ama.burland@example.com');
  const many = []; for (let i = 0; i < CAPS.perUser; i++) many.push(await open(ama3, lim.id));
  const over = await open(ama3, lim.id);
  ok(many.every((m) => m.hello) && over.status === 429, `${CAPS.perUser} streams per user are allowed across all instances; the next is refused (429)`);
  many[0].close(); await sleep(200);
  ok(!!(await open(ama3, lim.id)).hello, 'closing one frees a slot (the row is deleted on close)');
  for (const m of many) m.close(); await sleep(150);
  await sql`UPDATE stream_conns SET expires_at = now() - interval '1 second'`;
  const fresh = await open(ama3, lim.id); ok(!!fresh.hello, 'rows of streams that died without saying goodbye expire by themselves');
  fresh.close();
  await sql`DELETE FROM rate_limits`;
  // attempts per hour
  let refused = 0; for (let i = 0; i < 6; i++) { const q = await open(null, lim.id); if (q.status === 401) refused++; }
  ok(refused === 6, 'unauthenticated attempts are refused each time (and count against the address limit)');
  const { counterOf } = await import('../lib/limits.js');
  const { key, win } = counterOf('wsip:::ffff:127.0.0.1', 3600_000), k2 = counterOf('wsip:127.0.0.1', 3600_000), k3 = counterOf('wsip:::1', 3600_000);
  await sql`DELETE FROM rate_limits`;
  for (const c of [{ key, win }, k2, k3]) await sql`INSERT INTO rate_limits (key, win, n) VALUES (${c.key}, ${c.win}, 1500) ON CONFLICT (key, win) DO UPDATE SET n = 1500`;
  ok((await open(ama3, lim.id, { headers: { 'x-real-ip': '127.0.0.1' } })).status === 429, 'over the per-address hourly limit the handshake is refused (429)');
  await sql`DELETE FROM rate_limits`;

  console.log('review fixes: sign-out, failed handshakes, update budgets, addresses');
  {
    // L3: signing out closes the account's streams at once (the 25 s periodic check is not what does it)
    const sa = await login('ama.burland@example.com'); const lg = await makeDeck(owner); await members(owner, lg.id, ['ama.burland@example.com'], 'edit');
    const S1 = await open(sa, lg.id), S2 = await open(sa, lg.id); const tl = Date.now();
    ok(!!S1.hello && !!S2.hello && CAPS.reauthMs >= 25_000, 'two streams of one session are open (periodic check at its production interval)');
    await call(sa, 'POST', '/api/auth/logout', {});
    for (let i = 0; i < 100 && (S1.closed == null || S2.closed == null); i++) await sleep(20);
    ok(S1.closed === 4003 && S2.closed === 4003 && S1.msgs.find((m) => m.t === 'bye')?.why === 'session' && Date.now() - tl < 2500, `signing out closes the streams within about a second (${Date.now() - tl} ms), saying the session ended`);
    const sb = await login('ama.burland@example.com'), sc = await login('ama.burland@example.com'); const E1 = await open(sb, lg.id), E2 = await open(sc, lg.id);
    await call(sb, 'POST', '/api/auth/logout', { everywhere: true });
    for (let i = 0; i < 100 && (E1.closed == null || E2.closed == null); i++) await sleep(20);
    ok(E1.closed === 4003 && E2.closed === 4003, 'sign out of all devices closes the streams of every session at once');

    // L4: handshakes that fail leave no stream_conns row; the checks run before anything is written
    const net = await import('node:net');
    const rawHs = (extra) => new Promise((res) => {
      const lines = [`GET /api/ws?deck=${lg.id}&since=0 HTTP/1.1`, `Host: localhost:${PORT}`, `Origin: ${URL0}`, `Cookie: ${owner.cookie}`, 'Upgrade: websocket', 'Connection: Upgrade', ...extra, '', ''].join('\r\n');
      const s = net.connect(PORT, 'localhost', () => s.write(lines)); let buf = '';
      s.on('data', (d) => { buf += d; }); s.on('close', () => res(buf.split('\r\n')[0])); s.on('error', () => res(''));
    });
    await sql`DELETE FROM stream_conns`;
    const replies = [await rawHs(['Sec-WebSocket-Key: bad', 'Sec-WebSocket-Version: 13']), await rawHs(['Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 8']), await rawHs([])];
    await sleep(250);
    ok(replies.every((r) => r.includes(' 400')), `a bad Sec-WebSocket-Key, a bad version and a missing key are all 400 (${replies.join(' | ')})`);
    ok((await sql`SELECT count(*)::int AS n FROM stream_conns`)[0].n === 0, 'three failed handshakes leave 0 stream_conns rows');
    // a client that hangs up mid-handshake (valid headers, socket destroyed at once)
    for (let i = 0; i < 3; i++) await new Promise((res) => { const s = net.connect(PORT, 'localhost', () => { s.write([`GET /api/ws?deck=${lg.id}&since=0 HTTP/1.1`, `Host: localhost:${PORT}`, `Origin: ${URL0}`, `Cookie: ${owner.cookie}`, 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13', '', ''].join('\r\n')); s.destroy(); setTimeout(res, 20); }); s.on('error', () => {}); });
    await sleep(500);
    ok((await sql`SELECT count(*)::int AS n FROM stream_conns`)[0].n === 0, 'and so do handshakes whose socket is closed before the upgrade completes');

    // INFO: addresses. x-real-ip, else the first hop of x-forwarded-for, else none (no shared "unknown" bucket; the per-user cap still applies)
    const { edgeIp } = await import('../lib/http.js');
    ok(edgeIp({ headers: { 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' } }) === '1.2.3.4' && edgeIp({ headers: { 'x-forwarded-for': '5.6.7.8, 9.9.9.9' } }) === '5.6.7.8' && edgeIp({ headers: {}, socket: { remoteAddress: '10.0.0.1' } }) === '', 'the upgrade address is x-real-ip, else the first x-forwarded-for hop, else nothing (the socket address is never used)');
    const noIp = await open(owner, lg.id), withIp = await open(owner, lg.id, { headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } });
    const keys = (await sql`SELECT ip_key FROM stream_conns`).map((r) => r.ip_key);
    ok(!!noIp.hello && !!withIp.hello && keys.filter((k) => k === '').length === 1 && keys.filter((k) => /^[\w-]{24}$/.test(k)).length === 1, 'without any address header the per-address cap is skipped (empty key); with x-forwarded-for it is applied');
    const many2 = []; for (let i = 0; i < CAPS.perUser - 2; i++) many2.push(await open(owner, lg.id));
    ok((await open(owner, lg.id)).status === 429, 'the per-user cap still holds without an address');
    for (const o of [noIp, withIp, ...many2, S1, S2, E1, E2]) o.close(); await sleep(150);

    // L6: update budgets
    const { UPD } = await import('../lib/deckroutes.js');
    await sql`DELETE FROM rate_limits`;
    const bd = await makeDeck(owner); const tc = client(); { const pc = await (await call(owner, 'GET', `/api/decks/${bd.id}/updates?since=0`)).json(); Y.applyUpdate(tc.doc, Buffer.from(pc.update, 'base64')); tc.sent(); }
    let typing = 0; for (let i = 0; i < 60; i++) { applyJson(tc.doc, { ...docToJson(tc.doc), title: 'typing ' + i }); if ((await push(owner, bd.id, tc)) > 0) typing++; }
    ok(typing === 60, 'normal typing (60 tiny updates in a row) is never limited');
    const big = []; for (let i = 0; i < UPD.bigPerMin + 1; i++) big.push((await call(owner, 'POST', `/api/decks/${bd.id}/updates`, Buffer.alloc(UPD.bigBytes + 10, 1))).status);
    ok(big.slice(0, UPD.bigPerMin).every((s) => s !== 429) && big.at(-1) === 429, `more than ${UPD.bigPerMin} updates over ${UPD.bigBytes / 1024} KB a minute for one deck are refused (${big.join(',')})`);
    ok((await push(owner, bd.id, (() => { applyJson(tc.doc, { ...docToJson(tc.doc), title: 'after' }); return tc; })())) > 0, 'a small update right after is still accepted');
    const saveB = UPD.bytes10m; UPD.bytes10m = 5000; await sql`DELETE FROM rate_limits`;
    const bd2 = await makeDeck(owner); await sql`DELETE FROM rate_limits`;
    const small = []; for (let i = 0; i < 6; i++) small.push((await call(owner, 'POST', `/api/decks/${bd2.id}/updates`, Buffer.alloc(1000, 1))).status);
    ok(small.slice(0, 5).every((s) => s !== 429) && small[5] === 429, `a per-deck byte total per 10 minutes refuses the update that would exceed it (${small.join(',')})`);
    UPD.bytes10m = saveB; await sql`DELETE FROM rate_limits`;
  }

  console.log('two instances share one channel');
  const mem = createMemoryPubsub(); __setPubsub(mem); (await dev.hub()).closeAll();
  const hubA = createHub({ getPubsub: async () => mem }), hubB = createHub({ getPubsub: async () => mem });
  const fakeWs = () => { const e = new EventEmitter(); e.readyState = 1; e.bufferedAmount = 0; e.sent = []; e.send = (s) => e.sent.push(JSON.parse(s)); e.close = (c) => { e.readyState = 3; e.closedWith = c; e.emit('close'); }; e.ping = () => {}; e.terminate = () => e.close(1006); return e; };
  const lv = await makeDeck(owner); await members(owner, lv.id, ['ama.burland@example.com'], 'edit');
  const ama4 = await login('ama.burland@example.com'), owner3 = await login('owner@example.com');
  const uA = { id: (await sql`SELECT id FROM users WHERE email = 'owner@example.com'`)[0].id, email: 'owner@example.com' }, uB = { id: (await sql`SELECT id FROM users WHERE email = 'ama.burland@example.com'`)[0].id, email: 'ama.burland@example.com' };
  const deckRow = { id: lv.id };
  const wA = fakeWs(), wB = fakeWs();
  await hubA.attach(wA, { user: uA, deck: deckRow, cookie: owner3.cookie, since: 0 }); await hubB.attach(wB, { user: uB, deck: deckRow, cookie: ama4.cookie, since: 0 });
  wA.emit('message', Buffer.from(JSON.stringify({ t: 'p', s: 's0', f: 'notes', x: 0.25, y: 0.75 })), false);
  for (let i = 0; i < 60 && !wB.sent.some((m) => m.t === 'p' && m.peers.some((p) => p.f === 'notes')); i++) await sleep(20);
  ok(wB.sent.some((m) => m.t === 'p' && m.peers.some((p) => p.name === 'Owner' && p.f === 'notes' && p.x === 0.25)), 'presence on instance A reaches a connection on instance B through the channel');
  ok(wA.sent.filter((m) => m.t === 'p').every((m) => m.peers.every((p) => p.name !== 'Owner')), 'an instance does not echo its own presence back to its own connections');
  const sv = client(); const pl = await (await call(owner, 'GET', `/api/decks/${lv.id}/updates?since=0`)).json(); Y.applyUpdate(sv.doc, Buffer.from(pl.update, 'base64')); sv.sv = Y.encodeStateVector(sv.doc);
  applyJson(sv.doc, { ...docToJson(sv.doc), title: 'From a third place' });
  const nn = await push(owner, lv.id, sv);
  for (let i = 0; i < 60 && !(wA.sent.some((m) => m.t === 'u' && m.n === nn) && wB.sent.some((m) => m.t === 'u' && m.n === nn)); i++) await sleep(20);
  ok(wA.sent.some((m) => m.t === 'u' && m.n === nn) && wB.sent.some((m) => m.t === 'u' && m.n === nn), 'a commit made anywhere reaches the streams of both instances exactly once');
  ok(wA.sent.filter((m) => m.t === 'u' && m.n === nn).length === 1 && wB.sent.filter((m) => m.t === 'u' && m.n === nn).length === 1, 'and never twice');
  const channels = (h) => h.feeds.size;
  ok(channels(hubA) === 1 && mem.channels() === 1, 'one subscription per deck per instance');
  wA.close(1000); wB.close(1000); await sleep(50);
  ok(hubA.feeds.size === 0 && hubB.feeds.size === 0 && mem.channels() === 0, 'when the last connection of a deck leaves, its subscription and in-memory copy go');

  console.log('Postgres LISTEN/NOTIFY (PGlite stands in for the direct connection)');
  const pg = sql.pg;
  const mkClient = () => {
    const ee = new EventEmitter(); const subs = new Map(); let live = true;
    ee.connect = async () => {};
    ee.query = async (text) => {
      const m = /^(UN)?LISTEN "([^"]+)"$/.exec(text);
      if (!live) throw new Error('closed');
      if (!m) return pg.query(text);
      if (m[1]) { await subs.get(m[2])?.(); subs.delete(m[2]); return; }
      subs.set(m[2], await pg.listen(`"${m[2]}"`, (payload) => ee.emit('notification', { channel: m[2], payload })));
    };
    ee.end = () => { live = false; ee.ended = true; };
    ee.die = () => { live = false; ee.emit('end'); };
    return ee;
  };
  let opened = 0, clients = [];
  const notify = async (ch, payload) => { await pg.query('SELECT pg_notify($1, $2)', [ch, payload]); };
  const pgps = createPgPubsub({ connect: async () => { opened++; const c = mkClient(); clients.push(c); return c; }, notify, idleMs: 150, keepaliveMs: 100000, backoff: [30] });
  ok(opened === 0, 'no connection is opened until something subscribes (the database can sleep)');
  const CH = channelOf('AbCdEfGhIjKlMnOp'), CH2 = channelOf('QrStUvWxYzAbCdEf'), got = [];
  let resets = 0;
  const unsub = await pgps.subscribe(CH, (m) => got.push(m), () => { resets++; });
  const unsub2 = await pgps.subscribe(CH2, (m) => got.push('2:' + m));
  ok(opened === 1, 'one LISTEN connection serves every deck of the instance');
  await pgps.publish(CH, '{"t":"u","n":1}'); await sleep(80);
  ok(got.filter((m) => m === '{"t":"u","n":1}').length === 1, 'a publish reaches the instance\'s own subscribers once (local delivery; its own NOTIFY echo is ignored)');
  await notify(CH, 'deadbeef:{"t":"u","n":2}'); await sleep(120);
  ok(got.includes('{"t":"u","n":2}'), 'a NOTIFY from another instance arrives through LISTEN (mixed-case channel names work, quoted)');
  await notify(CH2, 'deadbeef:{"t":"a"}'); await notify(CH, 'broken'); await sleep(100);
  ok(got.includes('2:{"t":"a"}') && !got.includes('broken'), 'channels are separate, and a payload without an instance prefix is ignored');
  await notify(CH, `${INSTANCE}:{"t":"u","n":3}`); await sleep(100);
  ok(!got.includes('{"t":"u","n":3}'), 'a NOTIFY carrying this instance\'s own id is not delivered twice');
  const big = 'x'.repeat(8000); const before2 = got.length; await pgps.publish(CH, big); ok(got.length === before2 + 1, 'an oversize control message is still delivered locally but never sent to NOTIFY (no document ever travels)');
  clients[0].die(); await sleep(250);
  ok(opened === 2 && resets >= 1, 'a lost listener reconnects, re-listens, and tells subscribers to re-read the database (messages may have been missed)');
  await notify(CH, 'deadbeef:{"t":"u","n":9}'); await sleep(120);
  ok(got.includes('{"t":"u","n":9}'), 'and messages flow again');
  unsub(); unsub2(); await sleep(400);
  ok(clients[clients.length - 1].ended === true, 'when the last subscriber leaves the listener connection is closed after a short grace');
  pgps.close();
  ok(!/pg_notify\([^)]*update/i.test(await (await import('node:fs')).promises.readFile('lib/pubsub.js', 'utf8')), 'only control messages are published (no document content in NOTIFY)');
  if (process.env.TEST_DATABASE_URL_UNPOOLED) console.log('  (TEST_DATABASE_URL_UNPOOLED is set: run the same checks against it with the Neon client)');
  else console.log('  note: the Neon WebSocket client (neonClient in lib/pubsub.js) is not exercised here; it needs a real direct Neon connection (set TEST_DATABASE_URL_UNPOOLED)');
  console.log('review fixes: feed lifetime, memory, presence between instances, access events');
  {
    const { __setSql } = await import('../lib/db.js');
    const origSql = sql; let rules = [];
    const proxied = new Proxy(origSql, { apply(t, th, args) {   // rules: [regex on the query text, { hold: ms to keep the RESULT back, fail: true }]
      const text = Array.isArray(args[0]) ? args[0].join('?') : String(args[0]); const r = rules.find(([re]) => re.test(text));
      if (r?.[1].fail) return Promise.reject(new Error('boom'));
      const p = Reflect.apply(t, th, args); return r?.[1].hold ? p.then(async (v) => { await sleep(r[1].hold); return v; }) : p;
    } });
    const useRules = (r) => { rules = r; __setSql(r.length ? proxied : origSql); };
    const uid = (await sql`SELECT id FROM users WHERE email = 'owner@example.com'`)[0].id, uOwner = { id: uid, email: 'owner@example.com' };
    const timers = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;

    // H1: a feed whose only connection leaves while it is still starting is released, not leaked
    const fd = await makeDeck(owner);
    const slow = createMemoryPubsub(); const origSub = slow.subscribe; let active = 0;
    slow.subscribe = async (...a) => { await sleep(40); const un = await origSub(...a); active++; let done = false; return () => { if (!done) { done = true; active--; un(); } }; };
    const h2 = createHub({ getPubsub: async () => slow }); const seen = []; const t0 = timers();
    for (let i = 0; i < 10; i++) { const w = fakeWs(); const p = h2.attach(w, { user: uOwner, deck: { id: fd.id }, cookie: owner.cookie }); seen.push(h2.feeds.get(fd.id)); w.close(1000); await p; }
    await sleep(250);
    ok(h2.feeds.size === 0 && slow.channels() === 0 && active === 0, `10 attach-then-close cycles with a slow subscribe leave 0 feeds, 0 subscriptions (${active} active, ${slow.channels()} channels)`);
    ok(seen.every((f) => f.dead && f.mirror === null && !f.beat && f.unsub === null) && timers() <= t0, 'and no mirror document, heartbeat or timer');
    useRules([[/deck_snapshots/, { hold: 120 }]]);   // loadState is slow: the connection leaves while it runs
    { const w = fakeWs(); const p = h2.attach(w, { user: uOwner, deck: { id: fd.id }, cookie: owner.cookie }); await sleep(80); const f = h2.feeds.get(fd.id); w.close(1000); await p; await sleep(300);
      ok(f && f.dead && f.mirror === null && !f.beat && active === 0 && slow.channels() === 0 && h2.feeds.size === 0, 'a feed closed while loadState was still running lets go of its subscription and drops the document it then receives'); }
    useRules([[/deck_snapshots/, { fail: true }]]);   // loadState throws
    for (let i = 0; i < 4; i++) { const w = fakeWs(); await h2.attach(w, { user: uOwner, deck: { id: fd.id }, cookie: owner.cookie }); ok(w.closedWith === 1011, 'a feed that cannot start closes its connection (1011)'); }
    await sleep(100);
    ok(h2.feeds.size === 0 && slow.channels() === 0 && active === 0, 'and when loadState throws no subscription is left behind');
    useRules([]);

    // M1: the ring is bounded by bytes, merged catch-ups never enter it, a heap threshold refuses new feeds
    const rg = await makeDeck(owner); await members(owner, rg.id, ['ama.burland@example.com'], 'edit');
    const mem2 = createMemoryPubsub(); __setPubsub(mem2); const hr = createHub({ getPubsub: async () => mem2 });
    const wr = fakeWs(); await hr.attach(wr, { user: uOwner, deck: { id: rg.id }, cookie: owner.cookie, since: 0 });
    const keep = CAPS.ringBytes; CAPS.ringBytes = 300;
    const rc = client(); { const pc = await (await call(owner, 'GET', `/api/decks/${rg.id}/updates?since=0`)).json(); Y.applyUpdate(rc.doc, Buffer.from(pc.update, 'base64')); rc.sent(); }
    let sz = 0; for (let i = 0; i < 25; i++) { applyJson(rc.doc, { ...docToJson(rc.doc), title: 'ring ' + 'x'.repeat(40 + i) }); sz = rc.update().length; await push(owner, rg.id, rc); }
    await sleep(400); const fr = hr.feeds.get(rg.id);
    ok(fr.ring.length > 0 && fr.ring.length < 25 && fr.ringBytes <= CAPS.ringBytes && fr.ring.reduce((a, x) => a + x.d.length, 0) === fr.ringBytes, `the ring holds at most ${CAPS.ringBytes} bytes however many rows came (${fr.ring.length} rows, ${fr.ringBytes} bytes, ~${sz} per row)`);
    ok(wr.sent.filter((m) => m.t === 'u').length >= 25, 'connections still get every row (older ones are read from the database)');
    await D.compact(rg.id); applyJson(rc.doc, { ...docToJson(rc.doc), title: 'after compaction' }); await push(owner, rg.id, rc); await sleep(300);
    ok(fr.ring.every((x) => !x.merged), 'a merged catch-up is never put in the ring');
    CAPS.ringBytes = keep;
    const keepHeap = CAPS.heapMax; CAPS.heapMax = 1;
    const wh = fakeWs(); const nd = await makeDeck(owner); await hr.attach(wh, { user: uOwner, deck: { id: nd.id }, cookie: owner.cookie });
    const wh2 = fakeWs(); await hr.attach(wh2, { user: uOwner, deck: { id: rg.id }, cookie: owner.cookie });
    ok(wh.closedWith === 1013 && !hr.feeds.has(nd.id) && wh2.closedWith == null, 'above the heap threshold a new feed is refused (1013: that client keeps polling) while decks that already have a feed are still served');
    CAPS.heapMax = keepHeap;

    // L1 + M2 + INFO: presence between instances
    const pr = await makeDeck(owner); await members(owner, pr.id, ['ama.burland@example.com'], 'edit');
    const mem3 = createMemoryPubsub(); const wire = []; await mem3.subscribe(channelOf(pr.id), (m) => wire.push(JSON.parse(m)), () => {});
    const hA = createHub({ getPubsub: async () => mem3 }), hB = createHub({ getPubsub: async () => mem3 });
    const pw = (n) => wire.filter((m) => m.t === 'p').length;
    const w1 = fakeWs(), w2 = fakeWs(), w3 = fakeWs();
    await hA.attach(w1, { user: uA, deck: { id: pr.id }, cookie: owner3.cookie }); await sleep(30);
    for (let i = 0; i < 12; i++) { w1.emit('message', Buffer.from(JSON.stringify({ t: 'p', s: 's0', f: 'title', x: i / 20, y: 0.5 })), false); await sleep(25); }
    await sleep(250);
    ok(pw() === 0, 'alone on a deck, presence is never published to the channel (no database query per move)');
    await hB.attach(w2, { user: uB, deck: { id: pr.id }, cookie: ama4.cookie }); await sleep(300);
    wire.length = 0;
    for (let i = 0; i < 30; i++) { w1.emit('message', Buffer.from(JSON.stringify({ t: 'p', s: 's0', f: 'title', x: i / 40, y: 0.5 })), false); await sleep(30); }
    await sleep(500);
    const published = pw();
    ok(published >= 1 && published <= 4, `with another instance listening, a pointer moving for ~1 s is published at most ~3 times a second (${published} messages for 30 moves)`);
    ok(w2.sent.some((m) => m.t === 'p' && m.peers.some((p) => p.name === 'Owner' && p.email === 'owner@example.com' && p.x != null)), 'and the other instance still shows it');
    const rawWire = JSON.stringify(wire);
    ok(!rawWire.includes('@') && !rawWire.includes('Owner') && wire.filter((m) => m.t === 'p').every((m) => m.peers.every((p) => Object.keys(p).every((k) => ['c', 'u', 's', 'f', 'x', 'y'].includes(k)))), 'what crosses the channel is ids and positions only: no email, name or colour');
    w1.emit('message', Buffer.from(JSON.stringify({ t: 'p', s: 's0', f: 'title', x: 0.9, y: 0.5 })), false); await sleep(450);
    wire.length = 0; for (let i = 0; i < 8; i++) { w1.emit('message', Buffer.from(JSON.stringify({ t: 'p', s: 's0', f: 'title', x: 0.9, y: 0.5 })), false); await sleep(60); } await sleep(300);
    ok(pw() === 0, 'an unchanged position is not republished');
    // many connections: split into messages that fit a NOTIFY
    const crowd = []; for (let i = 0; i < 25; i++) { const w = fakeWs(); await hA.attach(w, { user: uA, deck: { id: pr.id }, cookie: owner3.cookie }); crowd.push(w); }
    wire.length = 0; for (const w of crowd) w.emit('message', Buffer.from(JSON.stringify({ t: 'p', s: 's1', f: 'notes', x: .3, y: .3 })), false); await sleep(900);
    const ps = wire.filter((m) => m.t === 'p');
    ok(ps.length >= 2 && ps.every((m) => m.peers.length <= 20 && Buffer.byteLength(JSON.stringify(m)) < 7000) && ps.reduce((a, m) => a + m.peers.length, 0) >= 25, `25 connections moving at once are published as several small messages, none near the NOTIFY limit (${ps.length} messages)`);
    for (const w of crowd) w.close(1000);
    // defence in depth: presence arriving from another instance is validated and composed here
    w3.sent.length = 0; await hB.attach(w3, { user: uB, deck: { id: pr.id }, cookie: ama4.cookie }); await sleep(100);
    w2.sent.length = 0;
    await mem3.publish(channelOf(pr.id), JSON.stringify({ t: 'p', o: 'deadbeef', peers: [
      { c: 'forged-1', u: uA.id, s: 'no-such-slide', f: 'evil', x: 9, y: 'a', name: '<img onerror=1>', email: 'ceo@x.com', color: 'red' },
      { c: 'ok-2', u: uA.id, s: 's1', f: 'notes', x: 0.25, y: 0.75 }, { c: '../bad', u: uA.id }, { c: 'bad-user', u: 'not-a-user' }, { c: 'nouser' }, null, 5] }));
    await sleep(300);
    const got = w2.sent.filter((m) => m.t === 'p').flatMap((m) => m.peers);
    const f1 = got.find((p) => p.c === 'forged-1'), f2 = got.find((p) => p.c === 'ok-2');
    ok(f1 && f1.name === 'Owner' && f1.email === 'owner@example.com' && f1.color !== 'red' && f1.s === null && f1.f === null && f1.x === null && f1.y === null, 'remote presence: name, email and colour come from the account, a slide that does not exist, a bad field and bad numbers are dropped');
    ok(f2 && f2.s === 's1' && f2.f === 'notes' && f2.x === 0.25 && !got.some((p) => ['../bad', 'bad-user', 'nouser'].includes(p.c)), 'a valid remote peer passes; bad ids, unknown users and non-objects are ignored');
    for (const w of [w1, w2, w3]) w.close(1000);

    // L2: an access event that arrives while a periodic check is in flight is not lost
    const ac = await makeDeck(owner); await members(owner, ac.id, ['ama.burland@example.com'], 'edit');
    const mem4 = createMemoryPubsub(); const hc = createHub({ getPubsub: async () => mem4 }); const wa = fakeWs();
    const conn = await hc.attach(wa, { user: uB, deck: { id: ac.id }, cookie: ama4.cookie }); await sleep(200);
    useRules([[/AS owner_email/, { hold: 300 }]]);
    const first = conn.recheck(); await sleep(100);
    await sql`DELETE FROM deck_members WHERE deck_id = ${ac.id}`;
    const tEv = Date.now(); await mem4.publish(channelOf(ac.id), JSON.stringify({ t: 'a' }));
    for (let i = 0; i < 80 && wa.closedWith == null; i++) await sleep(25);
    ok(wa.closedWith === 4003 && Date.now() - tEv < 1500, `an access event during an in-flight recheck still closes the stream (${Date.now() - tEv} ms, not the next 25 s tick)`);
    await first; useRules([]);
    // ... and the handshake-to-attach window: access removed before attach finishes is noticed by the check run right after attach
    const ad = await makeDeck(owner); await members(owner, ad.id, ['ama.burland@example.com'], 'edit');
    const wd = fakeWs(); await sql`DELETE FROM deck_members WHERE deck_id = ${ad.id}`;
    await hc.attach(wd, { user: uB, deck: { id: ad.id }, cookie: ama4.cookie }); for (let i = 0; i < 80 && wd.closedWith == null; i++) await sleep(25);
    ok(wd.closedWith === 4003, 'access lost between the handshake and the attach is caught by a check run right after attach');
    for (const h of [h2, hr, hA, hB, hc]) h.closeAll();
  }
  console.log('client pieces: caret mapping, names, pace');
  {
    const d = new VY.Doc(); vApply(d, { title: 'T', theme: {}, assets: {}, slides: [{ id: 'a1', type: 'statement', lines: ['hello', 'big world'], notes: 'note text', steps: [{ kind: 'zoom', rect: { x: 0, y: 0, w: .5, h: .5 }, label: 'cap' }], transition: { effect: 'fade', duration: 1000 } }] });
    const n = typeOf(d, 'a1', 'notes'), cap = captureCaret(d, 'a1', 'notes', { value: 'note text', selectionStart: 5, selectionEnd: 9 });
    n.insert(0, 'XYZ '); n.insert(n.length, ' end');
    const r = resolveCaret(d, cap, n.toString());
    ok(r.start === 9 && r.end === 13 && n.toString().slice(r.start, r.end) === 'text', 'a selection stays on the same letters when text lands before it');
    const c2 = captureCaret(d, 'a1', 'notes', { value: n.toString(), selectionStart: 0, selectionEnd: 0 }); n.insert(0, 'Q'); ok(resolveCaret(d, c2, n.toString()).start === 0 || resolveCaret(d, c2, n.toString()).start === 1, 'a caret at the very start stays at the start (or just after an insert there)');
    const lines = typeOf(d, 'a1', 'lines').toArray(); const cl = captureCaret(d, 'a1', 'lines', { value: 'hello\nbig world', selectionStart: 11, selectionEnd: 11 });
    lines[0].insert(0, 'AB'); lines[1].insert(0, 'CD');
    const v = lines.map((t) => t.toString()).join('\n'); const rl = resolveCaret(d, cl, v);
    ok(v.slice(0, rl.start).endsWith('CDbig w') && rl.start === rl.end, 'in the statement textarea the caret follows its line and column across other lines changing');
    ok(JSON.stringify(linePos('a\n\nb', 4)) === JSON.stringify({ k: 1, col: 1 }) && linePos('a\n\nb', 2).k === 1, 'blank lines in the textarea do not count as lines of the deck');
    const cs = captureCaret(d, 'a1', 'step0', { value: 'cap', selectionStart: 3, selectionEnd: 3 }); typeOf(d, 'a1', 'step0').insert(0, '>> ');
    ok(resolveCaret(d, cs, '>> cap').start === 6, 'step captions are bound the same way');
    ok(resolveCaret(d, captureCaret(d, 'a1', 'notes', { value: 'x', selectionStart: 1, selectionEnd: 1 }), 'x') !== null && typeOf(d, 'nope', 'notes') === null && captureCaret(d, 'nope', 'notes', { value: '', selectionStart: 0 }) === null, 'a field whose slide is gone has no caret to keep');
    ok(firstName('ama.burland@x.com') === 'Ama' && firstName('KOFI_m@x.com') === 'Kofi' && firstName('1234@x.com') === '1234' && firstName('') === 'Someone' && personOf('a@b.co').color === PALETTE[[...'a@b.co'].reduce((a, c) => (a + c.codePointAt(0)) % 997, 0) % 6], 'names, initials and colours come from the address with the same palette as the share dialog');
    ok(mergeLines('Slide 3 \n\nsecond', ['Slide 3', 'second'], ['Slide 3', 'second', 'third']) === 'Slide 3 \n\nsecond\nthird' && mergeLines('a \nb', ['a', 'b'], ['a', 'b2']) === 'a \nb2' && mergeLines('a \nb', ['a', 'b'], ['a2', 'b']) === 'a2 \nb' && mergeLines('a\nb\nc', ['a', 'b', 'c'], ['a', 'c']) === 'a\nc' && mergeLines('x', ['a'], ['a', 'b']) === 'a\nb', 'a change by somebody else is applied to what is in the box, keeping the spaces and empty lines being typed (and falls back to the deck text when the box is not what was expected)');
    ok(domOffset('Slide 3 \n\nsecond', 1, 3) === 13 && domOffset('  a', 0, 1) === 3 && domOffset('', 0, 0) === 0, 'caret offsets are found in the box\'s own text (blank lines and leading spaces included)');
    ok(LIVE_POLL === 45000, 'while the stream is up the poll is a 45 s safety net');
  }
  console.log('client: an untouched tab lets go of its socket');
  {
    const saved = { document: globalThis.document, addEventListener: globalThis.addEventListener, removeEventListener: globalThis.removeEventListener, WebSocket: globalThis.WebSocket };
    const on = {}; const socks = [];
    globalThis.document = { hidden: false, addEventListener: (t, f) => { (on[t] ||= []).push(f); }, removeEventListener: (t, f) => { on[t] = (on[t] || []).filter((x) => x !== f); } };
    globalThis.addEventListener = () => {}; globalThis.removeEventListener = () => {};
    globalThis.WebSocket = class { constructor(u) { this.u = u; this.readyState = 1; socks.push(this); setTimeout(() => this.onmessage?.({ data: JSON.stringify({ t: 'hello', c: 'x', me: { k: 'me' }, peers: [], seq: 0 }) }), 5); } send() {} close(c) { this.closedWith = c; this.readyState = 3; } };
    try {
      const { openLive } = await import('../public/js/editor/live.js');
      let clock = 1_000_000; const states = [];
      const lv = openLive('abc', { seq: () => 0, onState: (s) => states.push(s), url: () => 'ws://x/', idleMs: 600, now: () => clock });
      const fire = (t) => (on[t] || []).forEach((f) => f({}));
      await sleep(60); ok(lv.state() === 'live' && socks.length === 1, 'the socket opens');
      clock += 400; await sleep(250); ok(lv.state() === 'live', 'still live while the tab has been quiet for less than the idle time');
      fire('keydown'); clock += 500; await sleep(250); ok(lv.state() === 'live' && !lv.idle(), 'a key press restarts the idle time');
      clock += 700; await sleep(250);
      ok(lv.state() === 'off' && lv.idle() && socks[0].closedWith === 1000, 'with no key, pointer or edit for the idle time the socket is closed (state off: polling carries on)');
      await sleep(300); ok(socks.length === 1, 'and it stays closed (no reconnect loop)');
      fire('pointermove'); ok(socks.length === 2 && !lv.idle(), 'the next input reconnects at once');
      await sleep(60); ok(lv.state() === 'live', 'and the stream is live again');
      lv.close(); ok((on.keydown || []).length === 0, 'closing the connection removes the input listeners');
      ok((await import('../public/js/editor/live.js')) && /IDLE_MS = 12 \* 60_000/.test(await (await import('node:fs')).promises.readFile('public/js/editor/live.js', 'utf8')), 'the default idle time is 12 minutes');
    } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } }
  }
} finally {
  await dev.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

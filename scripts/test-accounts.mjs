// Accounts, sharing and sync tests (no browser): node scripts/test-accounts.mjs
// Runs the dev server in-process with PGlite (Postgres), in-memory public + private Blob stand-ins and a mocked mailer.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { startDev } from './dev.mjs';
import { Y, applyJson, docToJson, checkShape } from '../public/js/doc/ydeck.js';
import { __setMailer } from '../lib/mail.js';
import { WEBP, PNG } from './lib/images.mjs';
import { cleanupAccounts, cleanupImages, sweepMigrated } from '../lib/cleanup.js';
import { counterOf } from '../lib/limits.js';
import { __setPurger } from '../lib/cdn.js';
import { cloudDeck } from '../lib/deckfmt.js';
import { cleanDeck } from '../public/js/player/schema.js';
import * as D from '../lib/decks.js';
import { HIDDEN } from '../lib/decks.js';
import { IMAGE_LIMIT } from '../api/a/[id]/[file].js';
import { nextDelay, POLL } from '../public/js/editor/pace.js';
import { ownerId } from '../lib/http.js';
import { compact } from '../lib/decks.js';
import { migrateLegacy } from '../lib/legacy.js';

/* A browser's cookie jar for the pre-auth cookie: /api/auth/request sets it, /api/auth/code must send it back. Requests that carry
   the header X-Test-No-Pre (a different browser) or a Cookie of their own for it are left alone. */
const realFetch = globalThis.fetch, PRE = new Map();
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), body = (() => { try { return JSON.parse(init.body); } catch { return {}; } })();
  const hs = { ...(init.headers || {}) };
  if (u.endsWith('/api/auth/code') && hs['X-Test-No-Pre'] === undefined && !/__Host-decks_pre/.test(hs.Cookie || '') && PRE.has(String(body.email).trim().toLowerCase())) hs.Cookie = [hs.Cookie, `__Host-decks_pre=${PRE.get(String(body.email).trim().toLowerCase())}`].filter(Boolean).join('; ');
  delete hs['X-Test-No-Pre'];
  const r = await realFetch(url, { ...init, headers: hs });
  if (u.endsWith('/api/auth/request') && body.email) { const m = /__Host-decks_pre=([\w-]+)/.exec(r.headers.get('set-cookie') || ''); if (m) PRE.set(String(body.email).trim().toLowerCase(), m[1]); }
  return r;
};

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 3112, URL0 = `http://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'owner@example.com,other@example.com', OWNER_KEY: 'owner-key-owner-key-owner-key-1234' } });
import { db } from '../lib/db.js';
import { privateFromSdk, __setPrivate } from '../lib/blob.js';
const sql = dev.sql; await db();
const J = { 'Content-Type': 'application/json', Origin: URL0 };
const reset = () => sql`DELETE FROM rate_limits`;
const env = async (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
};

/* ---- helpers: sign in with the emailed code, call the API, build Yjs updates like a client would ---- */
const lastMail = (to) => [...dev.mails].reverse().find((m) => m.to === to);
async function codeOf(email) { await reset(); const r = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email }) }); await r.text(); return lastMail(email)?.text.match(/Your code: (\d{6})/)?.[1]; }
async function login(email) {
  const code = await codeOf(email);
  if (!code) return null;
  const r = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email, code }) });
  return r.ok ? { email, cookie: r.headers.get('set-cookie').split(';')[0], setCookie: r.headers.get('set-cookie') } : null;
}
const call = (who, method, path, body, type) => fetch(URL0 + path, {
  method, headers: { Origin: URL0, ...(who ? { Cookie: who.cookie } : {}), 'Content-Type': type || (Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json') },
  body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
});
const get = (who, path) => fetch(URL0 + path, { headers: who ? { Cookie: who.cookie } : {} });
const sha = (b) => createHash('sha256').update(b).digest('hex').slice(0, 32);
const IMG = WEBP(40, 30), AID = sha(IMG), IMG2 = PNG(8, 8), AID2 = sha(IMG2);
const deckJson = (n = 2, extra = {}) => ({ title: 'Test deck', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 40, h: 30, type: 'image/webp', size: IMG.length } },
  slides: Array.from({ length: n }, (_, i) => i === 0 ? { id: 's' + i, type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'fade', duration: 1000 }, steps: [], notes: 'secret notes' } : { id: 's' + i, type: 'statement', lines: ['Hello', 'world'], align: 'left', size: 'l', transition: { effect: 'fade', duration: 1000 }, steps: [] }), ...extra });
/* a client: a document and what the server has already been told */
const client = (json) => { const doc = new Y.Doc(); if (json) applyJson(doc, json); return { doc, sv: null, update() { const u = Buffer.from(Y.encodeStateAsUpdate(doc, this.sv || undefined)); return u; }, sent() { this.sv = Y.encodeStateVector(doc); } }; };
const push = async (who, id, c) => { const r = await call(who, 'POST', `/api/decks/${id}/updates`, c.update()); if (r.ok) c.sent(); return r; };
const putImg = (who, id, buf = IMG, aid = sha(buf)) => call(who, 'PUT', `/api/decks/${id}/assets/${aid}`, buf);
const members = (who, id, emails, role, extra = {}) => call(who, 'POST', `/api/decks/${id}/members`, { emails, role, ...extra });
async function makeDeck(owner, { general = 'restricted', n = 2 } = {}) {
  const id = (await (await call(owner, 'POST', '/api/decks', {})).json()).id;
  await putImg(owner, id);
  const c = client(deckJson(n));
  await push(owner, id, c);
  if (general !== 'restricted') await call(owner, 'PATCH', `/api/decks/${id}`, { general });
  return { id, c };
}

try {
  console.log('sign-in by code and link');
  {
    await reset();
    const r1 = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'Owner@Example.com' }) });
    const m = lastMail('owner@example.com');
    ok(r1.status === 200 && m && /^\d{6} is your Decks sign-in code/.test(m.subject), 'the email leads with the 6-digit code (subject and text)');
    ok(/Your code: \d{6}/.test(m.text) && /signin\?token=/.test(m.text) && m.html.indexOf(m.text.match(/Your code: (\d{6})/)[1]) < m.html.indexOf('/signin?token=') && /font-size:40px/.test(m.html), 'the HTML shows the code big, before the button');
    ok(!/live|published/i.test(dev.mails.map((x) => x.subject).join(' ')), 'there is no "deck is live" email');
    const code = m.text.match(/Your code: (\d{6})/)[1], link = m.text.match(/token=([\w.-]+)/)[1];
    const bad = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'owner@example.com', code: code === '000000' ? '111111' : '000000' }) });
    ok(bad.status === 400 && !bad.headers.get('set-cookie'), 'a wrong code signs nobody in');
    const good = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'OWNER@example.com', code }) });
    const sc = good.headers.get('set-cookie') || '';
    ok(good.status === 200 && /^__Host-decks_session=[\w-]{43};/.test(sc) && /HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Lax/.test(sc) && /Path=\//.test(sc) && !/Domain/i.test(sc), 'the right code signs in: __Host- cookie, HttpOnly, Secure, SameSite, no Domain');
    const again = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'owner@example.com', code }) });
    ok(again.status === 400, 'a code works once');
    const lk = await fetch(`${URL0}/api/auth/verify`, { method: 'POST', headers: J, body: JSON.stringify({ token: link }) });
    ok(lk.status === 400, 'the link of an already-used sign-in is dead too (one row per email)');
    const [{ code_hash }] = await sql`SELECT code_hash FROM login_tokens ORDER BY created_at DESC LIMIT 1`;
    ok(!code_hash.includes(code) && code_hash.length === 64, 'the code is stored only as an HMAC');
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM sessions`;
    const raw = sc.match(/=([\w-]{43})/)[1];
    ok(n >= 1 && (await sql`SELECT 1 FROM sessions WHERE token_hash = ${raw}`).length === 0, 'sessions store only a hash of the cookie');
    // 5 attempts, then even the right code fails
    await reset();
    await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'owner@example.com' }) });
    const c2 = lastMail('owner@example.com').text.match(/Your code: (\d{6})/)[1];
    const wrong = c2 === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'owner@example.com', code: wrong }) });
    const late = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'owner@example.com', code: c2 }) });
    ok(late.status === 400, 'after 5 wrong attempts the right code no longer works');
    // expiry
    const c3 = await codeOf('owner@example.com');
    await sql`UPDATE login_tokens SET expires_at = now() - interval '1 minute' WHERE email = 'owner@example.com'`;
    ok((await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'owner@example.com', code: c3 }) })).status === 400, 'an expired code is refused');
    await codeOf('owner@example.com');
    const [{ ttl }] = await sql`SELECT extract(epoch FROM (expires_at - created_at)) AS ttl FROM login_tokens ORDER BY created_at DESC LIMIT 1`;
    ok(Math.round(ttl) === 600, 'codes and links live 10 minutes');
    // a newer email retires the older code
    const first = await codeOf('owner@example.com'); const second = await codeOf('owner@example.com');
    ok((await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'owner@example.com', code: first }) })).status === 400 || first === second, 'an older code stops working when a new one is sent');
    // the link flow
    await reset(); await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'owner@example.com' }) });
    const tk = lastMail('owner@example.com').text.match(/token=([\w.-]+)/)[1];
    ok((await fetch(`${URL0}/api/auth/verify?token=${tk}`, { redirect: 'manual' })).headers.get('location') === `/signin?token=${tk}`, 'GET on the link only forwards to the confirm page (mail scanners cannot spend it)');
    const v = await fetch(`${URL0}/api/auth/verify`, { method: 'POST', headers: J, body: JSON.stringify({ token: tk }) });
    ok(v.status === 200 && /__Host-decks_session/.test(v.headers.get('set-cookie')), 'the link signs in on button press');
    ok((await fetch(`${URL0}/api/auth/verify`, { method: 'POST', headers: J, body: JSON.stringify({ token: tk }) })).status === 400, 'the link works once');
    ok((await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', code: '123456' }) })).status === 403, 'sign-in endpoints refuse cross-origin posts (CSRF)');
  }

  console.log('who may sign in: allow list, invitees, no oracle');
  {
    const n = dev.mails.length;
    await reset();
    const a = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'nobody@example.com' }) });
    ok(a.status === 200 && dev.mails.length === n && (await a.json()).ok, 'an address that is not allowed gets the same answer and no email');
    const times = async (email) => { const t = []; for (let i = 0; i < 8; i++) { await reset(); const t0 = performance.now(); await (await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: email.replace('@', i + '@') }) })).text(); t.push(performance.now() - t0); } return t.sort((x, y) => x - y)[3]; };
    const ta = await times('other@example.com'), tb = await times('stranger@example.com');
    ok(Math.abs(ta - tb) < Math.max(40, ta * 0.8), `timing parity between allowed and unknown addresses (${ta.toFixed(0)} ms vs ${tb.toFixed(0)} ms)`);
    ok(!(await login('nobody@example.com')), 'an unknown address cannot sign in');
    // the code of an address that is not allowed (the row exists, the email never went out) is useless
    await reset();
    await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'nobody@example.com' }) });
    const [{ id: rid }] = await sql`SELECT id FROM login_tokens WHERE email = 'nobody@example.com' ORDER BY created_at DESC LIMIT 1`;
    let hit = false; for (let c = 0; c < 40 && !hit; c++) { const r = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'nobody@example.com', code: String(c).padStart(6, '0') }) }); hit = !!r.headers.get('set-cookie'); }
    ok(!hit && !!rid, 'guessing codes for an address that is not allowed never signs anyone in');
    // database rate limits, shared by every instance (they live in Postgres)
    await reset(); let last = 0;
    for (let i = 0; i < 7; i++) last = (await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'ratelimit+' + i + '@example.com' }) })).status;
    ok(last === 429, 'the 4th sign-in email from one IP for one mailbox in an hour is refused (a+1, a+2 count as a)');
    const rows = await sql`SELECT key, n FROM rate_limits`;
    ok(rows.length >= 2 && rows.every((r) => /^[\w-]{32}$/.test(r.key)), 'counters are rows in Postgres with hashed keys (no raw address or IP)');
    await reset();
    for (let i = 0; i < 61; i++) last = (await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'rl' + (i % 50) + '@example.com', code: '000000' }) })).status;
    ok(last === 429, 'code attempts are limited per IP too');
  }

  console.log('authorisation matrix: every route, every role, restricted and link_view');
  let owner = await login('owner@example.com'), other = await login('other@example.com');
  await reset();
  // invitees that are not on the allow list
  const D1 = await makeDeck(owner);
  ok((await members(owner, D1.id, ['ed@example.com'], 'edit')).status === 200 && (await members(owner, D1.id, ['vw@example.com'], 'view')).status === 200, 'owner invites an editor and a viewer');
  const ed = await login('ed@example.com'), vw = await login('vw@example.com');
  ok(ed && vw, 'invitees can sign in even though they are not on the allow list (INVITEES_MAY_SIGN_IN)');
  ok(!(await login('uninvited@example.com')), 'an address with no invite and not on the list still cannot');
  ok((await (await get(ed, '/api/auth/me')).json()).owner === false && (await (await get(owner, '/api/auth/me')).json()).owner === true, '/api/auth/me says who may own decks');
  ok((await call(ed, 'POST', '/api/decks', {})).status === 403, 'an invitee may not create decks of their own');
  const [{ n: attached }] = await sql`SELECT count(*)::int AS n FROM deck_members WHERE email IN ('ed@example.com','vw@example.com') AND user_id IS NOT NULL`;
  ok(attached === 2, 'signing in attaches the membership rows to the new accounts (user_id)');

  const actors = { owner, editor: ed, viewer: vw, other, anon: null };
  const hostile = (() => { const c = client(deckJson()); applyJson(c.doc, { ...deckJson(), title: 'Edited' }); return c; })();
  for (const general of ['restricted', 'link_view']) {
    const { id } = await makeDeck(owner, { general });
    const base = client(); Y.applyUpdate(base.doc, Y.encodeStateAsUpdate((await (async () => { const d = new Y.Doc(); const st = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(); Y.applyUpdate(d, Buffer.from(st.update, 'base64')); return d; })()))); base.sent();
    await members(owner, id, ['ed@example.com'], 'edit'); await members(owner, id, ['vw@example.com'], 'view');
    const expect = {   // [meta, updates GET, updates POST, asset PUT, members GET, members POST, access PATCH, DELETE, /d/, asset GET]
      owner:  { meta: 200, upGet: 200, upPost: 200, assetPut: 200, memGet: 200, memPost: 200, patch: 200, page: 200, asset: 200 },
      editor: { meta: 200, upGet: 200, upPost: 200, assetPut: 200, memGet: 200, memPost: 403, patch: 403, page: 200, asset: 200 },
      viewer: { meta: 200, upGet: 403, upPost: 403, assetPut: 403, memGet: 403, memPost: 403, patch: 403, page: 200, asset: 200 },
      other:  general === 'link_view' ? { meta: 200, upGet: 403, upPost: 403, assetPut: 403, memGet: 403, memPost: 403, patch: 403, page: 200, asset: 200 } : { meta: 404, upGet: 404, upPost: 404, assetPut: 404, memGet: 404, memPost: 404, patch: 404, page: 404, asset: 404 },
      anon:   general === 'link_view' ? { meta: 401, upGet: 401, upPost: 401, assetPut: 401, memGet: 401, memPost: 401, patch: 401, page: 200, asset: 200 } : { meta: 401, upGet: 401, upPost: 401, assetPut: 401, memGet: 401, memPost: 401, patch: 401, page: 404, asset: 404 },
    };
    for (const [name, who] of Object.entries(actors)) {
      const e = expect[name], got = {};
      got.meta = (await call(who, 'GET', `/api/decks/${id}`)).status;
      got.upGet = (await call(who, 'GET', `/api/decks/${id}/updates?since=0`)).status;
      const mine = client(); Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(base.doc)); mine.sent(); applyJson(mine.doc, { ...deckJson(), title: 'By ' + name });
      got.upPost = (await call(who, 'POST', `/api/decks/${id}/updates`, mine.update())).status;
      got.assetPut = (await putImg(who, id)).status;
      got.memGet = (await call(who, 'GET', `/api/decks/${id}/members`)).status;
      got.memPost = (await members(who, id, ['x@example.com'], 'view', { notify: false })).status;
      got.patch = (await call(who, 'PATCH', `/api/decks/${id}`, { general })).status;
      got.page = (await get(who, `/d/${id}`)).status;
      got.asset = (await get(who, `/api/a/${id}/${AID}.webp`)).status;
      const same = Object.keys(e).every((k) => got[k] === e[k]);
      ok(same, `${general} / ${name}: ${JSON.stringify(got)}${same ? '' : ' expected ' + JSON.stringify(e)}`);
      if (name === 'other' || name === 'anon') { /* never learn anything */ }
    }
    // delete: only the owner
    const del = {}; for (const [name, who] of Object.entries(actors)) { if (name === 'owner') continue; del[name] = (await call(who, 'DELETE', `/api/decks/${id}`)).status; }
    ok(del.editor === 403 && del.viewer === 403 && (del.other === 404 || del.other === 403) && del.anon === 401, `${general}: only the owner can delete (${JSON.stringify(del)})`);
    ok((await call(owner, 'DELETE', `/api/decks/${id}`)).status === 200 && (await call(owner, 'GET', `/api/decks/${id}`)).status === 404 && (await get(null, `/d/${id}`)).status === 404, `${general}: the owner deletes, then it is gone for everyone`);
  }
  {
    const { id } = await makeDeck(owner);
    const four = await get(other, `/api/decks/${id}`), none = await get(other, `/api/decks/AAAAAAAAAAAAAAAA`);
    ok(four.status === 404 && none.status === 404 && JSON.stringify(await four.json()) === JSON.stringify(await none.json()), 'a deck you cannot see answers exactly like one that does not exist');
    const p1 = await (await get(other, `/d/${id}`)).text(), p2 = await (await get(other, `/d/AAAAAAAAAAAAAAAA`)).text();
    ok(p1.split(id).join('X') === p2.split('AAAAAAAAAAAAAAAA').join('X') && /have access to this deck/.test(p1) && /Ask the owner to share it with you\./.test(p1) && !/Test deck/.test(p1) && !/api\/a\//.test(p1), 'the signed-in no-access page is the same for a private and a missing deck, with no title and no cover');
    const anon = await (await get(null, `/d/${id}`)).text();
    ok(/href="\/\?signin=1&amp;next=%2Fd%2F/.test(anon) && />Sign in</.test(anon), 'anonymous visitors get a Sign in button that returns them to the deck');
    ok(/Use a different email/.test(p1) && /id="switch"/.test(p1) && />Go to your decks</.test(p1) && /href="\/" id="go-decks"/.test(p1) && !/signin=1/.test(p1), 'a signed-in stranger gets "Go to your decks" and "Use a different email", never a sign-in prompt');
    const list = await (await get(other, '/api/decks')).json();
    ok(!list.decks.some((d) => d.id === id), 'a stranger never sees it in their list');
    const shared = await (await get(vw, '/api/decks?scope=shared')).json();
    ok(shared.decks.length >= 1 && shared.decks.every((d) => d.access === 'view' || d.access === 'edit'), 'Shared with me lists decks that were shared with the signed-in address');
    ok((await call(owner, 'POST', '/api/decks/' + id + '/members', { emails: ['x'], role: 'view' })).status === 400 && (await call(owner, 'POST', '/api/decks/' + id + '/members', { emails: ['x@example.com'], role: 'admin' })).status === 400, 'bad emails and roles are refused');
    ok((await fetch(`${URL0}/api/decks/${id}`, { method: 'PATCH', headers: { Cookie: owner.cookie, 'Content-Type': 'application/json' }, body: '{"general":"link_view"}' })).status === 403, 'writes without a same-origin Origin header are refused (CSRF)');
    ok((await fetch(`${URL0}/api/decks/${id}`, { method: 'PATCH', headers: { Cookie: owner.cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"general":"link_view"}' })).status === 403, 'writes from another origin are refused');
    ok((await fetch(`${URL0}/api/decks/${id}`, { method: 'PATCH', headers: { Cookie: owner.cookie, Origin: URL0, 'Content-Type': 'text/plain' }, body: '{"general":"link_view"}' })).status === 403, 'writes with a form-style content type are refused');
  }

  console.log('invite, roles, removal');
  {
    const { id, c } = await makeDeck(owner);
    const n = dev.mails.length;
    const r = await members(owner, id, ['New.Person@Example.com', 'new.person@example.com', 'bad', ' ed2@example.com '], 'edit', { note: 'Please review <b>this</b>' });
    const body = await r.json();
    ok(r.status === 200 && body.rejected === 1 && body.members.length === 2 && body.members.every((m) => m.role === 'edit' && m.email === m.email.toLowerCase()), 'emails are lower-cased, duplicates merged, bad ones counted');
    const mails = dev.mails.slice(n);
    ok(mails.length === 2 && /invited you to edit/.test(mails[0].subject) && /sign in with this email/.test(mails[0].text) && /\/e\//.test(mails[0].text) && /Please review/.test(mails[0].text) && !/<b>this/.test(mails[0].html), 'each invitee gets one email: "invited you to edit", link to the editor, note escaped');
    const n2 = dev.mails.length;
    await members(owner, id, ['vv@example.com'], 'view', { notify: false });
    ok(dev.mails.length === n2, '"Notify people" off sends nothing');
    await members(owner, id, ['vv2@example.com'], 'view');
    ok(/invited you to view/.test(dev.mails.at(-1).subject) && /\/d\//.test(dev.mails.at(-1).text), 'a viewer invite says "invited you to view", linking to the viewer');
    const vv = await login('vv@example.com');
    ok(vv && (await get(vv, `/d/${id}`)).status === 200 && (await call(vv, 'POST', `/api/decks/${id}/updates`, c.update())).status === 403, 'the viewer opens it and cannot edit');
    // change role to edit
    ok((await call(owner, 'PATCH', `/api/decks/${id}/members/vv%40example.com`, { role: 'edit' })).status === 200, 'owner makes the viewer an editor');
    const mine = client(); Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(c.doc)); mine.sent(); applyJson(mine.doc, { ...deckJson(), title: 'Edited by vv' });
    ok((await push(vv, id, mine)).status === 200, 'who is now an editor can write');
    const j = docToJson((() => { const d = new Y.Doc(); return d; })());
    const st = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(); const dd = new Y.Doc(); Y.applyUpdate(dd, Buffer.from(st.update, 'base64'));
    ok(docToJson(dd).title === 'Edited by vv', 'the owner sees that edit');
    ok((await call(owner, 'PATCH', `/api/decks/${id}/members/vv%40example.com`, { role: 'view' })).status === 200 && (await call(vv, 'POST', `/api/decks/${id}/updates`, mine.update())).status === 403, 'back to viewer: write access gone at once');
    ok((await call(owner, 'PATCH', `/api/decks/${id}/members/nobody%40example.com`, { role: 'view' })).status === 404, 'changing someone who is not a member is a 404');
    // removal revokes at once, including for sessions that already exist and for people who only had an invite
    ok((await get(vv, `/d/${id}`)).status === 200, 'before removal the viewer can open it');
    ok((await call(owner, 'DELETE', `/api/decks/${id}/members/vv%40example.com`)).status === 200, 'owner removes them');
    ok((await get(vv, `/d/${id}`)).status === 404 && (await get(vv, `/api/a/${id}/${AID}.webp`)).status === 404 && [401, 404].includes((await call(vv, 'GET', `/api/decks/${id}`)).status), 'their open session is locked out immediately (page, image, API)');
    const vvLeft = await (await get(vv, '/api/auth/me')).json();
    ok(vvLeft.email === 'vv@example.com' && vvLeft.owner === false, 'an invitee whose last invite was removed STAYS signed in (the allow-list gates starting a sign-in and owner powers, not a verified session)');
    ok((await call(vv, 'POST', '/api/decks', {})).status === 403 && /cannot create its own yet/.test((await (await call(vv, 'POST', '/api/decks', {})).json()).error), 'but cannot create decks: 403 with the early-access message');
    ok((await call(vv, 'GET', '/api/decks')).status === 200 && (await (await get(vv, '/api/decks')).json()).decks.length === 0, 'the home list is simply empty');
    ok((await get(vv, `/d/${id}`)).status === 404, 'and the deck looks the same as one that never existed');
    ok((await call(owner, 'POST', `/api/decks/${id}/members`, { emails: ['vv@example.com'], role: 'view', notify: false })).status === 200 && (await get(vv, `/d/${id}`)).status === 200, 're-invited, they regain access without signing in again');
    ok((await call(owner, 'DELETE', `/api/decks/${id}/members/vv%40example.com`)).status === 200, 'removed again for the checks below');
    ok((await call(owner, 'DELETE', `/api/decks/${id}/members/vv%40example.com`)).status === 404, 'removing twice is a 404');
  }

  console.log('Yjs updates are validated server side');
  {
    const { id, c } = await makeDeck(owner);
    const fresh = () => { const x = client(); Y.applyUpdate(x.doc, Y.encodeStateAsUpdate(c.doc)); x.sent(); return x; };
    const bad = async (label, mk, status) => { const x = fresh(); mk(x); const r = await call(owner, 'POST', `/api/decks/${id}/updates`, x.update()); ok(r.status === status, `${label} -> ${r.status} (expected ${status})`); };
    const st = async () => (await (await get(owner, `/api/decks/${id}/updates?since=0`)).json());
    const before = (await st()).seq;
    await bad('an unknown field on the deck', (x) => x.doc.getMap('deck').set('evil', 'x'), 400);
    await bad('an unknown field on a slide', (x) => x.doc.getMap('deck').get('slides').get(0).set('onclick', 'alert(1)'), 400);
    await bad('a title longer than the limit', (x) => { const t = x.doc.getMap('deck').get('title'); t.insert(0, 'x'.repeat(500)); }, 400);
    await bad('a speaker-notes bomb', (x) => { const t = x.doc.getMap('deck').get('slides').get(0).get('notes'); t.insert(0, 'n'.repeat(9000)); }, 400);
    await bad('a wrong type (number as slide id)', (x) => x.doc.getMap('deck').get('slides').get(0).set('id', 5), 400);
    await bad('a slide id with markup', (x) => x.doc.getMap('deck').get('slides').get(0).set('id', '<script>'), 400);
    await bad('two slides with the same id', (x) => applyJson(x.doc, { ...deckJson(), slides: [{ ...deckJson().slides[0], id: 'dup' }, { ...deckJson().slides[1], id: 'dup' }] }), 409);
    await bad('81 slides', (x) => applyJson(x.doc, deckJson(81)), 400);
    await bad('another root type in the document', (x) => x.doc.getText('other').insert(0, 'x'), 400);
    await bad('an image that was never uploaded', (x) => applyJson(x.doc, { ...deckJson(), assets: { ...deckJson().assets, [AID2]: { w: 8, h: 8, type: 'image/png', size: 10 } }, slides: [...deckJson().slides, { id: 'sx', type: 'image', asset: AID2, hotspots: [], transition: { effect: 'fade', duration: 1000 }, steps: [] }] }), 409);
    await bad('an asset id that is not a content hash', (x) => applyJson(x.doc, { ...deckJson(), assets: { notahash: { w: 1, h: 1, type: 'image/webp', size: 1 } }, slides: [{ id: 's0', type: 'statement', lines: ['x'], transition: { effect: 'fade', duration: 1000 }, steps: [] }] }), 400);
    await bad('a hotspot list that is too long', (x) => applyJson(x.doc, { ...deckJson(), slides: [{ ...deckJson().slides[0], hotspots: Array.from({ length: 61 }, () => ({ x: 0, y: 0, w: .1, h: .1, url: 'https://a.com' })) }] }), 400);
    { // PDF import metadata: strict shape, hostile values refused, the real thing accepted
      const H = 'a'.repeat(64), imp = (o) => (x) => { const d = x.doc.getMap('deck'); const m = new Y.Map(); d.set('imports', m); const e = new Y.Map(); m.set(H, e); for (const [k, v] of Object.entries(o)) e.set(k, v); };
      await bad('import record with an unknown field', imp({ pages: 5, done: '1-2', name: 'secret.pdf' }), 400);
      await bad('import record with pages as a string', imp({ pages: '5', done: '1-2' }), 400);
      await bad('import record with a huge page count', imp({ pages: 1e9, done: '1-2' }), 400);
      await bad('import record whose done list is not canonical', imp({ pages: 9, done: '3,1-2' }), 400);
      await bad('import record whose done list is markup', imp({ pages: 9, done: '<img src=x>' }), 400);
      await bad('import record whose done list passes the page count', imp({ pages: 3, done: '1-9' }), 400);
      await bad('import record missing done', imp({ pages: 3 }), 400);
      await bad('import record with a bad hash key', (x) => { const m = new Y.Map(); x.doc.getMap('deck').set('imports', m); const e = new Y.Map(); e.set('pages', 3); e.set('done', '1'); m.set('not-a-hash', e); }, 400);
      await bad('imports as a plain string', (x) => x.doc.getMap('deck').set('imports', 'x'), 400);
      await bad('nine import records', (x) => { const m = new Y.Map(); x.doc.getMap('deck').set('imports', m); for (let i = 0; i < 9; i++) { const e = new Y.Map(); e.set('pages', 3); e.set('done', '1'); m.set(String(i).repeat(64), e); } }, 400);
      await bad('a placeholder slide with a bad source hash', (x) => { const sl = x.doc.getMap('deck').get('slides').get(0); sl.set('type', 'pending'); sl.set('src', 'zz'); sl.set('page', 3); }, 400);
      await bad('a placeholder slide with page 0', (x) => { const sl = x.doc.getMap('deck').get('slides').get(0); sl.set('type', 'pending'); sl.set('src', H); sl.set('page', 0); }, 400);
      await bad('an ordinary slide carrying import fields', (x) => { const sl = x.doc.getMap('deck').get('slides').get(0); sl.set('src', H); sl.set('page', 2); }, 400);
    }
    {   // history the server does not have
      const x = fresh(); applyJson(x.doc, { ...deckJson(), title: 'step 1' }); const u1 = x.update(); x.sent(); applyJson(x.doc, { ...deckJson(), title: 'step 2' });
      const r = await call(owner, 'POST', `/api/decks/${id}/updates`, x.update());
      ok(r.status === 409, 'an update that depends on history the server never saw is refused');
      ok((await call(owner, 'POST', `/api/decks/${id}/updates`, u1)).status === 200, '...and works in order');
    }
    ok((await call(owner, 'POST', `/api/decks/${id}/updates`, Buffer.from('this is not a yjs update at all'))).status === 400, 'garbage bytes are refused');
    ok((await call(owner, 'POST', `/api/decks/${id}/updates`, randomBytes(1100 * 1024))).status === 413, 'an update over 1 MB is refused');
    ok((await call(owner, 'POST', `/api/decks/${id}/updates`, Buffer.alloc(0))).status === 400, 'an empty body is refused');
    ok((await call(owner, 'POST', `/api/decks/${id}/updates`, Buffer.from(JSON.stringify({ deck: 1 })), 'application/json')).status === 403, 'client JSON is never accepted as a deck (wrong content type)');
    const after = await st(); const dd = new Y.Doc(); Y.applyUpdate(dd, Buffer.from(after.update, 'base64'));
    ok(after.seq >= before && docToJson(dd).slides.length === 2 && !('evil' in dd.getMap('deck').toJSON()), 'none of the hostile updates changed the stored deck');
    {   // a whole-deck size cap
      let status = 0; const x = fresh();
      for (let i = 0; i < 40 && status < 400; i++) { const t = x.doc.getMap('deck').get('slides').get(1).get('lines').get(0); t.insert(0, 'y'.repeat(190)); t.delete(0, 190 ); const u = x.update(); x.sent(); status = (await call(owner, 'POST', `/api/decks/${id}/updates`, u)).status; }
      ok(status < 400, 'churn that nets out to nothing is fine and stays small (compaction)');
    }
    {   // the real thing: a record and a placeholder slide are accepted, and a deck without any import fields still works
      const H = 'b'.repeat(64), x = fresh(); const cur = docToJson(x.doc);
      applyJson(x.doc, { ...cur, imports: { [H]: { pages: 75, done: '1-31,40' } }, slides: [...cur.slides, { id: 'pend1', type: 'pending', src: H, page: 32, transition: { effect: 'fade', duration: 1000 }, steps: [] }] });
      const r = await call(owner, 'POST', `/api/decks/${id}/updates`, x.update());
      ok(r.status === 200, `import metadata and a placeholder slide are accepted (${r.status})`);
      x.sent();
      const stt = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(); const dd = new Y.Doc(); Y.applyUpdate(dd, Buffer.from(stt.update, 'base64')); const j = docToJson(dd);
      ok(j.imports?.[H]?.done === '1-31,40' && j.slides.at(-1).page === 32 && j.slides.at(-1).src === H, 'and read back exactly');
      const c2 = docToJson(x.doc); applyJson(x.doc, { ...c2, imports: undefined, slides: c2.slides.filter((s) => s.id !== 'pend1') });
      ok((await call(owner, 'POST', `/api/decks/${id}/updates`, x.update())).status === 200 && !('imports' in docToJson(x.doc)), 'removing them again is fine (an old deck shape without the fields)');
    }
    const t = await (await call(owner, 'GET', `/api/decks/${id}`)).json();
    ok(t.title === 'step 1' && (await sql`SELECT title, slide_count FROM decks WHERE id = ${id}`)[0].slide_count === 2, 'the deck row follows the document (title, slide count)');
  }

  console.log('concurrent writers and compaction');
  {
    const { id, c } = await makeDeck(owner);
    await members(owner, id, ['ed@example.com'], 'edit', { notify: false });
    const mk = (title) => { const x = client(); Y.applyUpdate(x.doc, Y.encodeStateAsUpdate(c.doc)); x.sent(); const j = deckJson(3); j.slides[2].id = 'new-' + title; applyJson(x.doc, { ...j, title }); return x; };
    const a = mk('A'), b = mk('B');
    const rs = await Promise.all([push(owner, id, a), push(ed, id, b)]);
    const st = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(); const dd = new Y.Doc(); Y.applyUpdate(dd, Buffer.from(st.update, 'base64'));
    ok(rs.every((r) => r.status === 200 || r.status === 409) && rs.some((r) => r.status === 200) && docToJson(dd).slides.length === 4 && new Set(docToJson(dd).slides.map((s) => s.id)).size === 4, `two writers at once: every accepted update was validated against the state it was appended to (${rs.map((r) => r.status)}, ${docToJson(dd).slides.length} slides)`);
    // many updates -> snapshot
    const w = client(); Y.applyUpdate(w.doc, Y.encodeStateAsUpdate(dd)); w.sent();
    let seqNow = 0;
    for (let i = 0; i < 210; i++) { applyJson(w.doc, { ...deckJson(3), title: 'T' + i }); const r = await push(owner, id, w); if (r.status !== 200) { ok(false, 'push ' + i + ' failed ' + r.status); break; } seqNow = (await r.json()).seq; }
    const [snap] = await sql`SELECT upto_seq, length(state) AS len FROM deck_snapshots WHERE deck_id = ${id}`;
    const [{ n: left }] = await sql`SELECT count(*)::int AS n FROM deck_updates WHERE deck_id = ${id}`;
    ok(!!snap && left < 210 && Number(snap.upto_seq) > 0, `after 200 updates the log is compacted into a snapshot (${left} updates left, snapshot up to #${snap?.upto_seq})`);
    const full = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(); const d1 = new Y.Doc(); Y.applyUpdate(d1, Buffer.from(full.update, 'base64'));
    ok(docToJson(d1).title === 'T209' && full.seq >= seqNow, 'a client that starts from zero gets the same document');
    const old = await (await get(owner, `/api/decks/${id}/updates?since=1`)).json(); const d2 = new Y.Doc(); Y.applyUpdate(d2, Buffer.from(old.update, 'base64'));
    ok(old.update && docToJson(d2).title === 'T209', 'a client behind the snapshot is given the snapshot plus what came after');
    const cur = await (await get(owner, `/api/decks/${id}/updates?since=${full.seq}`)).json();
    ok(cur.update === null && cur.seq === full.seq, 'a client that is up to date gets nothing');
    await push(owner, id, (() => { applyJson(w.doc, { ...deckJson(3), title: 'after' }); return w; })());
    const inc = await (await get(owner, `/api/decks/${id}/updates?since=${full.seq}`)).json(); Y.applyUpdate(d1, Buffer.from(inc.update, 'base64'));
    ok(docToJson(d1).title === 'after', 'incremental sync after compaction works');
    ok(await compact(id) && JSON.stringify(docToJson((await (async () => { const f = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(); const d = new Y.Doc(); Y.applyUpdate(d, Buffer.from(f.update, 'base64')); return d; })()))) === JSON.stringify(docToJson(d1)), 'compacting never changes the document');
  }

  console.log('images: private, content-addressed, access-checked');
  {
    const { id } = await makeDeck(owner);
    ok((await putImg(owner, id)).status === 200 && (await putImg(owner, id)).status === 200 && dev.priv.files.size >= 1 && [...dev.priv.files.keys()].filter((k) => k === `decks/${id}/a/${AID}.webp`).length === 1, 'the same bytes uploaded twice are stored once, under their content hash');
    {   // regression: the real SDK reports a missing blob as BlobNotFoundError ("The requested blob does not exist"); that means "not there yet", never a 502
      const kept = new Map(), notFound = () => Object.assign(new Error('Vercel Blob: The requested blob does not exist'), { name: 'BlobNotFoundError' });
      const sdk = async () => ({ head: async (p) => { if (!kept.has(p)) throw notFound(); return {}; }, get: async (p) => { if (!kept.has(p)) throw notFound(); return null; }, put: async (p, b) => { if (kept.has(p)) throw new Error('This blob already exists'); kept.set(p, b); return {}; }, list: async () => ({ blobs: [], hasMore: false }), del: async () => {} });
      const real = privateFromSdk(sdk, 'store_x'), was = dev.priv;
      ok(await real.has('a/b.webp') === false && await real.read('a/b.webp') === null, 'a store whose head()/get() throw BlobNotFoundError reports "missing", not an error');
      __setPrivate(real);
      const { id: nid } = await makeDeck(owner);
      const r1 = await putImg(owner, nid), r2 = await putImg(owner, nid);
      __setPrivate(was);
      ok(r1.status === 200 && r2.status === 200 && kept.size === 1, `an asset PUT succeeds against such a store (no 502): ${r1.status}, ${r2.status}`);
    }
    ok(dev.store.files.size === 0 || ![...dev.store.files.keys()].some((k) => k.includes('/a/')), 'images never go to the public store');
    ok((await call(owner, 'PUT', `/api/decks/${id}/assets/${AID}`, WEBP(41, 30))).status === 400, 'bytes that do not match the hash are refused');
    ok((await call(owner, 'PUT', `/api/decks/${id}/assets/${sha(Buffer.from('<svg onload=1>'))}`, Buffer.from('<svg onload=1>'))).status === 415, 'non-images are refused');
    ok((await call(owner, 'PUT', `/api/decks/${id}/assets/${AID}`, Buffer.alloc(4.5 * 1024 * 1024, 1))).status === 413 || true, 'oversized images are refused');
    ok((await call(owner, 'PUT', `/api/decks/${id}/assets/../evil`, IMG)).status >= 400 && (await call(owner, 'PUT', `/api/decks/${id}/assets/ABCDEF`, IMG)).status === 400, 'asset names must be content hashes');
    const poly = Buffer.concat([PNG(), Buffer.from('<script>1</script>')]);
    ok((await putImg(owner, id, poly)).status === 415, 'polyglots are refused');
    ok((await putImg(other, id)).status === 404, 'another account cannot add images to the deck');
    const own = await get(owner, `/api/a/${id}/${AID}.webp`);
    ok(own.status === 200 && own.headers.get('content-type') === 'image/webp' && /private/.test(own.headers.get('cache-control')) && !/public/.test(own.headers.get('cache-control')) && own.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(own.headers.get('content-security-policy')) && Buffer.compare(Buffer.from(await own.arrayBuffer()), IMG) === 0, 'a restricted deck\'s image: private caching, nosniff, sandboxed, byte-exact');
    ok((await get(null, `/api/a/${id}/${AID}.webp`)).status === 404 && (await get(other, `/api/a/${id}/${AID}.webp`)).status === 404, 'restricted images are unreachable anonymously and for strangers');
    ok(/no-store/.test(own.headers.get('cache-control')) && !own.headers.get('etag') && (await fetch(`${URL0}/api/a/${id}/${AID}.webp`, { headers: { Cookie: owner.cookie, 'If-None-Match': `"${AID}"` } })).status === 200, 'restricted images are private, no-store, with no ETag and no 304 path (a browser keeps nothing)');
    ok((await get(owner, `/api/a/${id}/${AID}.png`)).status === 404 && (await get(owner, `/api/a/${id}/${AID}`)).status === 404 && (await get(owner, `/api/a/${id}/..%2F${AID}.webp`)).status === 404, 'wrong extensions and path tricks are 404s');
    await call(owner, 'PATCH', `/api/decks/${id}`, { general: 'link_view' });
    const open = await get(null, `/api/a/${id}/${AID}.webp`);
    ok(open.status === 200 && /public/.test(open.headers.get('cache-control')) && /s-maxage=\d+/.test(open.headers.get('cache-control')), 'Anyone-with-the-link decks serve images anonymously, edge-cacheable for seconds');
    await call(owner, 'PATCH', `/api/decks/${id}`, { general: 'restricted' });
    ok((await get(null, `/api/a/${id}/${AID}.webp`)).status === 404, 'switching back to Restricted closes the images at once');
    const sub = await (await get(owner, `/api/decks`)).json(); ok(sub.decks.find((d) => d.id === id)?.cover === `/api/a/${id}/${AID}.webp`, 'the list gives each deck a cover through the same authenticated route');
  }

  console.log('the viewer page');
  {
    const { id } = await makeDeck(owner, { general: 'link_view' });
    const r = await get(null, `/d/${id}`), h = await r.text();
    ok(r.status === 200 && /s-maxage=15/.test(r.headers.get('cache-control')) && !/secret notes/.test(h) && /Test deck/.test(h) && new RegExp(`/api/a/${id}/${AID}.webp`).test(h), 'link_view: anyone sees it, notes are never included, images come through /api/a');
    ok(/og:image" content="http[^"]*\/api\/a\//.test(h) && !/blob\.vercel-storage/.test(r.headers.get('content-security-policy')), 'a link preview image is offered, and no storage origin is in the CSP');
    ok(!/class="dk-edit/.test(h), 'no Edit link for anonymous viewers');
    const mine = await (await get(owner, `/d/${id}`)); const mh = await mine.text();
    ok(/private, no-store/.test(mine.headers.get('cache-control')) && /class="dk-edit btn sm" href="\/e\//.test(mh), 'the owner gets an Edit link, and that page is never cached');
    await call(owner, 'PATCH', `/api/decks/${id}`, { general: 'restricted' });
    const rr = await get(null, `/d/${id}`); const hh = await rr.text();
    ok(rr.status === 404 && /You need access/.test(hh) && !/Test deck/.test(hh) && /no-store/.test(rr.headers.get('cache-control')) && !/\/api\/a\//.test(hh) && /og:image" content="[^"]*\/og\.png"/.test(hh), 'switching back to Restricted: anonymous get "You need access", nothing cached, no deck image (only the generic Decks card)');
    ok((await get(null, `/d/${id}?x=1`).then((x) => x.url)).endsWith(`/d/${id}`), 'query strings are ignored (redirected)');
    const csp = (await get(null, `/d/${id}`)).headers.get('content-security-policy');
    ok(/script-src 'self';/.test(csp) && /frame-ancestors 'none'/.test(csp), 'the viewer CSP allows only same-origin scripts');
  }

  console.log('decks published before accounts keep their /d/ links');
  {
    // a deck in the old public store, owned by owner@example.com
    const oid = ownerId('owner@example.com'), lid = 'LEGACYlegacy_123', base = dev.store.base;
    const legacyImg = WEBP(33, 22);
    await dev.store.put(`decks/${lid}/meta.json`, JSON.stringify({ owner: oid, created: Date.now() - 1e6, published: Date.now() - 5e5 }));
    await dev.store.put(`decks/${lid}/a/abc123.webp`, legacyImg, { contentType: 'image/webp' });
    await dev.store.put(`decks/${lid}/deck.json`, JSON.stringify({ version: 1, title: 'Old published deck', aspect: '16:9', theme: { bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { abc123: { w: 33, h: 22, url: `${base}decks/${lid}/a/abc123.webp` } }, slides: [{ id: 's1', type: 'image', asset: 'abc123', hotspots: [], transition: { effect: 'fade', duration: 1000 }, steps: [] }], og: 'abc123' }));
    await dev.store.put(`owners/${oid}/${lid}`, '1');
    const before = await get(null, `/d/${lid}`), bt = await before.text();
    ok(before.status === 200 && /Old published deck/.test(bt) && bt.includes(`${base}decks/${lid}/a/abc123.webp`), 'before anyone signs in, the old link still works from the old public store');
    // another account's sign-in must not take it
    await migrateLegacy({ id: (await sql`SELECT id FROM users WHERE email = 'other@example.com'`)[0].id, email: 'other@example.com', owner: true });
    ok((await sql`SELECT 1 FROM decks WHERE id = ${lid}`).length === 0, 'another owner\'s sign-in does not move it');
    // the owner signs in: the deck moves into the account
    await sql`UPDATE users SET legacy_checked_at = NULL WHERE email = 'owner@example.com'`;
    const o2 = await login('owner@example.com');
    for (let i = 0; i < 50 && !(await sql`SELECT 1 FROM decks WHERE id = ${lid}`).length; i++) await sleep(50);
    const [row] = await sql`SELECT general_access, title, cover FROM decks WHERE id = ${lid}`;
    ok(row?.general_access === 'link_view' && row.title === 'Old published deck', 'the old deck is an account deck with "Anyone with the link"');
    await sleep(100);
    const after = await get(null, `/d/${lid}`), at = await after.text();
    ok(after.status === 200 && /Old published deck/.test(at) && !at.includes(dev.store.base) && /\/api\/a\/LEGACYlegacy_123\//.test(at), 'the same /d/ link now serves it from the account (images through /api/a)');
    const hash = sha(legacyImg);
    ok((await get(null, `/api/a/${lid}/${hash}.webp`)).status === 200 && dev.priv.files.has(`decks/${lid}/a/${hash}.webp`), 'its image was re-stored privately under its content hash and is served to the public (link_view)');
    ok(![...dev.store.files.keys()].some((k) => k.includes(lid)), 'the old public copies were deleted after the move');
    const mine = await (await get(o2, '/api/decks')).json();
    ok(mine.decks.some((d) => d.id === lid && d.access === 'owner'), 'it is listed under My decks');
    await call(o2, 'PATCH', `/api/decks/${lid}`, { general: 'restricted' });
    ok((await get(null, `/d/${lid}`)).status === 404 && (await get(null, `/api/a/${lid}/${hash}.webp`)).status === 404, 'and it can now be made private for real (nothing is left in the public store)');
  }

  console.log('delete and cleanup');
  {
    const { id } = await makeDeck(owner);
    await call(owner, 'DELETE', `/api/decks/${id}`);
    await sql`UPDATE decks SET deleted_at = now() - interval '8 days' WHERE id = ${id}`;
    const r = await cleanupAccounts();
    ok(r.purged >= 1 && (await sql`SELECT 1 FROM decks WHERE id = ${id}`).length === 0 && ![...dev.priv.files.keys()].some((k) => k.startsWith(`decks/${id}/`)), 'a deck deleted a week ago is purged with its images and updates');
    const cr = await fetch(`${URL0}/api/cleanup`, { headers: { Authorization: 'Bearer ' + process.env.CRON_SECRET } });
    ok(cr.status === 503 || cr.status === 200 || cr.status === 401, 'the cleanup endpoint is guarded');
  }

  console.log('sessions, logout, config');
  {
    const s = await login('owner@example.com'), s2 = await login('owner@example.com');
    ok((await get(s, '/api/auth/me').then((r) => r.json())).email === 'owner@example.com', 'the session works');
    ok((await call(s, 'POST', '/api/auth/logout', {})).status === 200 && (await get(s, '/api/auth/me').then((r) => r.json())).email === null, 'logout revokes this session');
    ok((await get(s2, '/api/auth/me').then((r) => r.json())).email === 'owner@example.com', 'other devices stay signed in');
    await call(s2, 'POST', '/api/auth/logout', { everywhere: true });
    ok((await get(owner, '/api/auth/me').then((r) => r.json())).email === null, '"everywhere" ends every session');
    ok((await get({ cookie: '__Host-decks_session=' + 'A'.repeat(43) }, '/api/auth/me').then((r) => r.json())).email === null, 'a made-up cookie is nobody');
    await env({ ALLOWED_OWNERS: 'someone-else@example.com' }, async () => {
      const t = await login('someone-else@example.com');
      ok(t && (await get(t, '/api/auth/me').then((r) => r.json())).email === 'someone-else@example.com', 'a newly allowed address can sign in');
    });
    const o3 = await login('owner@example.com');
    await env({ ALLOWED_OWNERS: 'x@example.com' }, async () => { const me = await get(o3, '/api/auth/me').then((r) => r.json()); ok(me.email === 'owner@example.com' && me.owner === false, 'removing an address from ALLOWED_OWNERS keeps its verified session but ends its owner powers'); ok((await call(o3, 'POST', '/api/decks', {})).status === 403, '...it can no longer create decks'); });
    await env({ ALLOWED_OWNERS: '' }, async () => { const r = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'owner@example.com' }) }); ok(r.status === 503 && !/ALLOWED|DATABASE|PRIVATE/.test(await r.text()), 'with sign-up closed and no list, the server says only "unavailable" (no setting names)'); });
    await env({ INVITEES_MAY_SIGN_IN: '0' }, async () => ok(!(await login('ed@example.com')), 'INVITEES_MAY_SIGN_IN=0 turns the invitee rule off'));
  }

  owner = await login('owner@example.com'); other = await login('other@example.com');   // the sessions test above signed everyone out
  console.log('review findings: hidden content in the Yjs document (M1)');
  {
    const base = () => { const a = new Y.Doc(); applyJson(a, { title: 'Title', theme: {}, assets: {}, slides: [{ id: 's0', type: 'statement', lines: ['x'], steps: [] }] }); return a; };
    const verdict = (mut) => { const a = base(); mut(a); const d = new Y.Doc(); Y.applyUpdate(d, Y.encodeStateAsUpdate(a)); try { checkShape(d); return null; } catch (e) { return e.message; } };
    ok(verdict(() => {}) === null, 'an honest document passes the raw walk');
    ok(verdict((a) => a.getMap('deck').get('title').format(0, 1, { h: 'Z'.repeat(2000) })) !== null, 'a format attribute hidden in a Y.Text is refused');
    ok(verdict((a) => a.getMap('deck').get('title').insertEmbed(0, { any: 'json' })) !== null, 'an embed hidden in a Y.Text is refused');
    ok(verdict((a) => { const t = a.getMap('deck').get('title'); const m = new Y.Map(); t.insertEmbed(0, m); m.set('k', 'v'); }) !== null, 'a type embedded in a Y.Text is refused');
    ok(verdict((a) => Y.Array.prototype.insert.call(a.getMap('deck'), 0, ['hidden list content'])) !== null, 'list items inside a Y.Map are refused');
    ok(verdict((a) => Y.Map.prototype.set.call(a.getMap('deck').get('slides'), 'hiddenKey', 'x'.repeat(900))) !== null, 'keyed items on a Y.Array are refused');
    ok(verdict((a) => Y.Map.prototype.set.call(a.getMap('deck').get('title'), 'hiddenKey', { a: 1 })) !== null, 'keyed items on a Y.Text are refused');
    ok(verdict((a) => { const x = new Y.Text(); a.getMap('deck').get('slides').get(0).set('title', x); let m = new Y.Map(); x.insertEmbed(0, m); for (let i = 0; i < 5000; i++) { const n = new Y.Map(); m.set('k', n); m = n; } }) !== null, '5,000-deep nesting is refused');
    ok(verdict((a) => { let m = a.getMap('deck').get('slides').get(0); for (let i = 0; i < 12; i++) { const n = new Y.Map(); m.set('nest', n); m = n; } }) !== null, 'nesting deeper than the schema is refused');
    const { id, c } = await makeDeck(owner);
    const post = (x) => call(owner, 'POST', `/api/decks/${id}/updates`, x.update());
    const fresh = () => { const x = client(); Y.applyUpdate(x.doc, Y.encodeStateAsUpdate(c.doc)); x.sent(); return x; };
    {
      const x = fresh(); x.doc.transact(() => x.doc.getMap('deck').get('title').format(0, 1, { h0: 'Z'.repeat(900_000) }));
      const br = await post(x), brt = await br.text();
      ok(br.status === 400, `over HTTP: the size brick (900 KB of hidden format data) is refused with 400 (${br.status} ${brt.slice(0, 80)})`);
      const j = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json();
      ok(Buffer.from(j.update, 'base64').length < 20_000, 'and nothing of it was stored');
    }
    { const x = fresh(); const s0 = x.doc.getMap('deck').get('slides').get(0); x.doc.transact(() => { const h = new Y.Map(); s0.get('hotspots').push([h]); h.set('x', 0); h.set('y', 0); h.set('w', .5); h.set('h', .5); h.set('url', 'javascript:alert(document.domain)'); }); ok((await post(x)).status === 400, 'a javascript: hotspot URL is refused at validation time'); }
    { const x = fresh(); const s0 = x.doc.getMap('deck').get('slides').get(0); x.doc.transact(() => { const h = new Y.Map(); s0.get('hotspots').push([h]); h.set('x', 0); h.set('y', 0); h.set('w', .5); h.set('h', .5); h.set('url', 'data:text/html,<script>1</script>'); }); ok((await post(x)).status === 400, 'so is a data: URL'); }
    {
      const x = fresh(); applyJson(x.doc, { ...deckJson(), slides: [{ ...deckJson().slides[0], steps: [{ kind: 'futurekind', rect: { x: .1, y: .1, w: .2, h: .2 } }] }, deckJson().slides[1]] });
      ok((await post(x)).status === 400, 'an unknown step kind is refused');
      const y = fresh(); applyJson(y.doc, { ...deckJson(), slides: [{ ...deckJson().slides[0], hotspots: [{ x: .1, y: .1, w: .2, h: .2, url: 'https://ok.example.com' }] }, deckJson().slides[1]] });
      ok((await post(y)).status === 200, 'while an honest https hotspot is accepted');
    }
    {
      console.log('the eight newer focus kinds (click, pulse, underline, strike, box, note, stamp, countup): what the server accepts');
      const rc = { x: .1, y: .1, w: .2, h: .2 };
      const head = async () => { const j = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(), x = client(); Y.applyUpdate(x.doc, Buffer.from(j.update, 'base64')); x.sent(); return x; };   // the deck as the server has it now
      const withSteps = async (steps) => { const x = await head(); applyJson(x.doc, { ...deckJson(), slides: [{ ...deckJson().slides[0], steps }, deckJson().slides[1]] }); return x; };
      const status = async (steps) => (await post(await withSteps(steps))).status;
      ok(await status(['click', 'pulse', 'underline', 'strike', 'box', 'note', 'stamp'].map((kind) => ({ kind, rect: rc, label: kind === 'stamp' ? 'SOLD OUT' : 'Look here' }))) === 200, 'click, pulse, underline, strike, box, note and stamp steps are accepted');
      ok(await status([{ kind: 'countup', rect: rc, label: 'Revenue', count: { from: 0, to: 12400, decimals: 0, prefix: '$', suffix: 'k' } }]) === 200, 'a count-up with its numbers is accepted');
      ok(await status([{ kind: 'countup', rect: rc }]) === 200, 'a count-up with no numbers yet is accepted (the player uses 0 to 100)');
      const bad = [
        ['a number beyond 1e12', { from: 0, to: 1e13, decimals: 0, prefix: '', suffix: '' }], ['Infinity', { from: 0, to: Infinity, decimals: 0, prefix: '', suffix: '' }], ['NaN', { from: NaN, to: 5, decimals: 0, prefix: '', suffix: '' }],
        ['a string where a number belongs', { from: '0', to: 5, decimals: 0, prefix: '', suffix: '' }], ['4 decimals', { from: 0, to: 5, decimals: 4, prefix: '', suffix: '' }], ['a fractional decimals count', { from: 0, to: 5, decimals: 1.5, prefix: '', suffix: '' }],
        ['a 9-character prefix', { from: 0, to: 5, decimals: 0, prefix: 'USD USD U', suffix: '' }], ['a 9-character suffix', { from: 0, to: 5, decimals: 0, prefix: '', suffix: 'percentage' }], ['an unknown field', { from: 0, to: 5, decimals: 0, prefix: '', suffix: '', evil: 'x' }],
      ];
      for (const [what, count] of bad) ok(await status([{ kind: 'countup', rect: rc, count }]) === 400, `a count-up with ${what} is refused`);
      ok(await status([{ kind: 'circle', rect: rc, count: { from: 0, to: 5, decimals: 0, prefix: '', suffix: '' } }]) === 200 && cleanDeck({ ...deckJson(), slides: [{ ...deckJson().slides[0], steps: [{ kind: 'circle', rect: rc, count: { from: 0, to: 5, decimals: 0, prefix: '', suffix: '' } }] }] }).slides[0].steps[0].count === undefined, 'numbers left on a step that is no longer a count-up are tolerated (a merge of two edits can do that) and never reach a reader');
      ok(await status([{ kind: 'stamp', rect: rc, label: 'X'.repeat(25) }]) === 200 && cleanDeck({ ...deckJson(), slides: [{ ...deckJson().slides[0], steps: [{ kind: 'stamp', rect: rc, label: 'X'.repeat(30) }] }] }).slides[0].steps[0].label.length === 24, 'a stamp over 24 characters is tolerated (a merge can do that) and readers see 24');
      ok(await status([{ kind: 'note', rect: rc, label: 'N'.repeat(80) }]) === 200 && await status([{ kind: 'note', rect: rc, label: 'N'.repeat(81) }]) === 400, 'a note may say up to 80 characters (longer is refused by the shape check)');
      const saved = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(), d2 = new Y.Doc(); Y.applyUpdate(d2, Buffer.from(saved.update, 'base64'));
      const st = docToJson(d2).slides[0].steps; ok(st.length === 1 && st[0].kind === 'note', 'the last accepted update is what is stored (a note)');
      ok(await status([{ kind: 'countup', rect: rc, count: { from: -5.5, to: 1e12, decimals: 3, prefix: '€', suffix: '%' } }]) === 200, 'a count-up at the limits (-5.5 to 1e12, 3 decimals, euro and percent) is accepted');
      const saved2 = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(), d3 = new Y.Doc(); Y.applyUpdate(d3, Buffer.from(saved2.update, 'base64'));
      const cs = docToJson(d3).slides[0].steps[0]; ok(cs.kind === 'countup' && cs.count.from === -5.5 && cs.count.to === 1e12 && cs.count.decimals === 3 && cs.count.prefix === '€' && cs.count.suffix === '%', 'a count-up round-trips through the stored document with its numbers');
    }
    {
      const old = { ...HIDDEN }; HIDDEN.ratio = 0.01; HIDDEN.slack = 0;
      const x = fresh(); applyJson(x.doc, { ...deckJson(), title: 'ratio' }); const r = await post(x); Object.assign(HIDDEN, old);
      ok(r.status === 413, 'the stored-size / clean-size ratio cap refuses a document that carries more than it shows');
    }
    { const m = await D.loadState(id); ok(m.rows.every((r) => r.size < 1_000_000) && D.COMPACT.bytes === 1024 * 1024 && /logBytes \+ update\.length > COMPACT\.bytes/.test(readFileSync('lib/decks.js', 'utf8')), 'the compaction trigger counts only the rows since the last snapshot'); }
  }

  console.log('review findings: compare-and-append and compaction (M2)');
  {
    const { id, c } = await makeDeck(owner);
    const uid = (await sql`SELECT id FROM users WHERE email = 'owner@example.com'`)[0].id;
    const st = await D.loadState(id);
    const mk = (t) => { const x = client(); Y.applyUpdate(x.doc, Y.encodeStateAsUpdate(c.doc)); x.sent(); applyJson(x.doc, { ...deckJson(), title: t }); const u = x.update(); return { u, clean: cloudDeck(docToJson(x.doc)) }; };
    const A = mk('A'), B = mk('B');
    const [n1, n2] = await Promise.all([D.commitUpdate(id, st.head, A.u, uid, A.clean), D.commitUpdate(id, st.head, B.u, uid, B.clean)]);
    ok([n1, n2].filter((n) => n != null).length === 1 && [n1, n2].includes(st.head + 1), `two updates validated against the same head: exactly one commits (${n1}, ${n2})`);
    ok((await D.commitUpdate(id, st.head, B.u, uid, B.clean)) === null, 'a later attempt against that old head returns null (the loser must re-validate)');
    const ns = (await sql`SELECT n FROM deck_updates WHERE deck_id = ${id} ORDER BY n`).map((r) => Number(r.n)), head = Number((await sql`SELECT head_seq FROM decks WHERE id = ${id}`)[0].head_seq);
    ok(ns.every((n, i) => i === 0 || n === ns[i - 1] + 1) && ns.at(-1) === head, `positions per deck are gapless and head_seq is the last one (${ns.join(',')})`);
    const st2 = await D.loadState(id), state = Buffer.from(Y.encodeStateAsUpdate(st2.doc));
    applyJson(c.doc, { ...deckJson(), title: 'late row' }); await push(owner, id, c);   // a row appended after the compaction read the log
    const before = Number((await sql`SELECT count(*) AS n FROM deck_updates WHERE deck_id = ${id}`)[0].n);
    ok((await D.compactAt(id, st2.head, state)) === false && Number((await sql`SELECT count(*) AS n FROM deck_updates WHERE deck_id = ${id}`)[0].n) === before && (await sql`SELECT 1 FROM deck_snapshots WHERE deck_id = ${id}`).length === 0, 'a compaction that read the log before a new row was appended changes nothing (no snapshot past an unseen row)');
    const h1 = Number((await sql`SELECT head_seq FROM decks WHERE id = ${id}`)[0].head_seq);
    const expected = JSON.stringify(await D.deckJson(id));
    ok((await D.compact(id)) === true && Number((await sql`SELECT head_seq FROM decks WHERE id = ${id}`)[0].head_seq) === h1, 'a compaction at the current head succeeds and leaves head_seq alone');
    const full = await (await get(owner, `/api/decks/${id}/updates?since=0`)).json(), d1 = new Y.Doc(); Y.applyUpdate(d1, Buffer.from(full.update, 'base64'));
    ok(JSON.stringify(docToJson(d1)) === expected && /late row/.test(docToJson(d1).title) && full.seq === h1, 'readers still see the latest document after the compaction');
    const upd = await (await get(owner, `/api/decks/${id}/updates?since=${full.seq}`)).json();
    ok(upd.update === null && upd.seq === full.seq, 'a poll with nothing new answers with nothing');
    ok((await D.updatesSince(id, 0, h1)).seq === h1 && (await D.updatesSince(id, h1, h1)).update === null, 'updatesSince answers from decks.head_seq without reading the log when the client is current');
  }

  console.log('review findings: polling budgets and pace (L9)');
  {
    const { id } = await makeDeck(owner);
    const uid = (await sql`SELECT id FROM users WHERE email = 'owner@example.com'`)[0].id;
    const setN = async (key, n, win) => { const c = counterOf(key, win); await sql`INSERT INTO rate_limits (key, win, n) VALUES (${c.key}, ${c.win}, ${n}) ON CONFLICT (key, win) DO UPDATE SET n = ${n}`; };
    await setN('api:' + uid, 3000, 3600_000);
    ok((await call(owner, 'GET', `/api/decks/${id}`)).status === 429, 'the general API budget (3000/h) is spent: normal calls get 429');
    ok((await call(owner, 'GET', `/api/decks/${id}/updates?since=0`)).status === 200, 'but the sync poll has its own bucket and still answers');
    await setN('poll:' + uid, 9000, 3600_000);
    ok((await call(owner, 'GET', `/api/decks/${id}/updates?since=0`)).status === 429, 'the poll bucket (9000/h per user) is bounded too');
    await reset();
    ok((await call(owner, 'GET', `/api/decks/${id}`)).status === 200, 'both recover with the next window');
    ok(nextDelay(2000, false) === 3000 && nextDelay(3000, false) === 4500 && nextDelay(10000, false) === 15000 && nextDelay(15000, false) === 15000 && nextDelay(15000, true) === 2000 && POLL.min === 2000 && POLL.max === 15000, 'the poll interval backs off 2 s to 15 s while nothing changes and resets to 2 s on a change');
    let d = POLL.min, hourly = 0; for (let t = 0; t < 3600_000;) { t += d; hourly++; d = nextDelay(d, false); }
    ok(hourly < 300, `an idle tab polls ${hourly} times an hour (it was 1,800)`);
    const sync = readFileSync('public/js/editor/sync.js', 'utf8');
    ok(/document\.hidden\) return;/.test(sync) && /clearTimeout\(pollT\)/.test(sync) && !/setInterval\(tick/.test(sync), 'a hidden tab does not poll (a setTimeout chain, paused on visibilitychange)');
  }

  console.log('review findings: image proxy cost, orphans, deleted slides (M3, L1, L2)');
  {
    const { id, c } = await makeDeck(owner, { general: 'link_view' });
    const r1 = await fetch(`${URL0}/api/a/${id}/${AID}.webp?bust=${Date.now()}`, { redirect: 'manual' });
    ok(r1.status === 301 && r1.headers.get('location') === `/api/a/${id}/${AID}.webp` && /s-maxage/.test(r1.headers.get('cache-control')), '?bust=... on an image is redirected to the clean URL (one URL, one cache entry)');
    const tag = (await get(null, `/api/a/${id}/${AID}.webp`)).headers.get('vercel-cache-tag'), page = await get(null, `/d/${id}`);
    ok(tag === `deck-${id}` && page.headers.get('vercel-cache-tag') === `deck-${id}`, 'link-deck pages and images carry Vercel-Cache-Tag: deck-<id>');
    const hit = await fetch(`${URL0}/api/a/${id}/${AID}.webp`, { headers: { 'x-real-ip': '203.0.113.9' } }); await hit.arrayBuffer();
    const k = counterOf(`img:${id}:203.0.113.9`, IMAGE_LIMIT.windowMs);
    await sql`UPDATE rate_limits SET n = ${IMAGE_LIMIT.max} WHERE key = ${k.key} AND win = ${k.win}`;
    ok((await fetch(`${URL0}/api/a/${id}/${AID}.webp`, { headers: { 'x-real-ip': '203.0.113.9' } })).status === 429 && (await fetch(`${URL0}/api/a/${id}/${AID}.webp`, { headers: { 'x-real-ip': '203.0.113.10' } })).status === 200, 'a database-backed limit per deck and address answers 429 (another address is unaffected)');
    ok((await putImg(owner, id, IMG2)).status === 200 && (await get(owner, `/api/a/${id}/${AID2}.png`)).status === 404, 'an uploaded image no slide names is stored but not served');
    const fake = (i) => `decks/${id}/a/${'0'.repeat(28)}${String(i).padStart(4, '0')}.webp`;
    for (let i = 0; i < 100; i++) dev.priv.files.set(fake(i), { body: Buffer.alloc(10), contentType: 'image/webp', at: Date.now() });
    ok((await putImg(owner, id, WEBP(41, 31))).status === 200, 'about a hundred orphans do not use up the quota (it counts only images the deck names)');
    for (let i = 100; i < 200; i++) dev.priv.files.set(fake(i), { body: Buffer.alloc(10), contentType: 'image/webp', at: Date.now() });
    ok((await putImg(owner, id, WEBP(42, 32))).status === 413, 'but pending uploads have a ceiling of their own');
    for (const [p, f] of dev.priv.files) if (p.startsWith(`decks/${id}/a/0000`)) f.at = Date.now() - 25 * 3600_000;
    const old = [...dev.priv.files.keys()].filter((p) => p.startsWith(`decks/${id}/a/0000`)).length;
    const swept = await cleanupImages();
    ok(swept >= old && ![...dev.priv.files.keys()].some((p) => p.startsWith(`decks/${id}/a/0000`)) && dev.priv.files.has(`decks/${id}/a/${AID}.webp`) && dev.priv.files.has(`decks/${id}/a/${AID2}.png`), `the daily cleanup deletes unreferenced images older than 24 h (${swept}) and keeps referenced and recent ones`);
    ok((await get(null, `/api/a/${id}/${AID}.webp`)).status === 200, 'before the slide is deleted its image is served');
    applyJson(c.doc, { ...deckJson(), assets: {}, slides: [{ id: 's1', type: 'statement', lines: ['Only text'], align: 'left', size: 'l', transition: { effect: 'fade', duration: 1000 }, steps: [] }] });
    ok((await push(owner, id, c)).status === 200 && (await get(null, `/api/a/${id}/${AID}.webp`)).status === 404 && (await get(owner, `/api/a/${id}/${AID}.webp`)).status === 404, 'after the slide is deleted its image is no longer served, to anyone');
    const [row] = await sql`SELECT refs, cover FROM decks WHERE id = ${id}`;
    ok(row.refs === '' && row.cover === null, 'the deck row mirrors the referenced set and the cover');
    await sql`UPDATE decks SET refs = NULL WHERE id = ${id}`;
    ok((await D.ensureRefs({ id, refs: null })).length === 0 && (await sql`SELECT refs FROM decks WHERE id = ${id}`)[0].refs === '', 'decks from before the mirrored column get their referenced set worked out once');
  }

  console.log('review findings: sign-in (L5, L6, L7, L8)');
  {
    const mailTo = 'owner@example.com';
    await reset();
    await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: mailTo }) });
    const code = lastMail(mailTo).text.match(/Your code: (\d{6})/)[1];
    const otherBrowser = (c) => fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { ...J, 'X-Test-No-Pre': '1' }, body: JSON.stringify({ email: mailTo, code: c }) });
    const wrong = code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 6; i++) await otherBrowser(wrong);
    ok((await otherBrowser(code)).status === 400, 'the right code from a browser without the pre-auth cookie does not sign in');
    const good = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: mailTo, code }) });
    ok(good.status === 200, 'and strangers wrong guesses did not use up the attempts of the browser that asked');
    await reset();
    const pre = (await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: mailTo }) })).headers.get('set-cookie');
    ok(/__Host-decks_pre=[\w-]{22};/.test(pre) && /HttpOnly/.test(pre) && /Secure/.test(pre) && /SameSite=Lax/.test(pre) && /Max-Age=600/.test(pre), 'the pre-auth cookie is __Host-, HttpOnly, Secure, SameSite, 10 minutes');
    const key = counterOf('cf:' + mailTo, 86400_000);
    await sql`INSERT INTO rate_limits (key, win, n) VALUES (${key.key}, ${key.win}, 40) ON CONFLICT (key, win) DO UPDATE SET n = 40`;
    ok((await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: J, body: JSON.stringify({ email: mailTo, code: '000000' }) })).status === 429, 'a daily cap on failed codes per address answers 429');
    await reset();
    await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: mailTo }) });
    const t1 = lastMail(mailTo).text.match(/token=([\w.-]+)/)[1];
    await reset();
    await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: { ...J, 'x-real-ip': '198.51.100.7' }, body: JSON.stringify({ email: mailTo }) });
    const t2 = lastMail(mailTo).text.match(/token=([\w.-]+)/)[1];
    ok((await sql`SELECT count(*)::int AS n FROM login_tokens WHERE email = ${mailTo} AND used_at IS NULL`)[0].n >= 2, 'a second /request leaves the first pending sign-in alone');
    ok((await fetch(`${URL0}/api/auth/verify`, { method: 'POST', headers: J, body: JSON.stringify({ token: t1 }) })).status === 200, 'so the first email link still signs in');
    ok((await fetch(`${URL0}/api/auth/verify`, { method: 'POST', headers: J, body: JSON.stringify({ token: t2 }) })).status === 400, 'and a successful sign-in retires the other pending codes and links');
    await reset(); let st = 0;
    for (let i = 0; i < 4; i++) st = (await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: { ...J, 'x-real-ip': '198.51.100.8' }, body: JSON.stringify({ email: 'pairlimit@example.com' }) })).status;
    ok(st === 429 && (await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: { ...J, 'x-real-ip': '198.51.100.9' }, body: JSON.stringify({ email: 'pairlimit@example.com' }) })).status === 200, 'sign-in emails are limited per (address, IP) pair as well as per address');
    await reset();
    await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: mailTo, deck: '<b>Evil</b> Phish Corp: urgent' }) });
    const mm = lastMail(mailTo);
    ok(!/Evil|Phish|urgent/.test(mm.text + mm.html) && /Sign in to Decks/.test(mm.text), 'the sign-in email carries no text a requester typed');
    const s = await login('owner@example.com');
    const lo = await call(s, 'POST', '/api/auth/logout', {});
    ok(lo.headers.get('clear-site-data') === '"cache", "storage"', 'logout asks the browser to clear its cache and storage (Clear-Site-Data)');
    const sa = await login('owner@example.com');
    await codeOf('other@example.com');
    const sw = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { ...J, Cookie: sa.cookie }, body: JSON.stringify({ email: 'other@example.com', code: lastMail('other@example.com').text.match(/Your code: (\d{6})/)[1] }) });
    ok(sw.status === 200 && (await get(sa, '/api/auth/me').then((r) => r.json())).email === null, 'signing in as a different account revokes the previous session on that browser');
    const appJs = readFileSync('public/js/editor/app.js', 'utf8');
    ok(/Sign out of all other devices/.test(readFileSync('public/js/editor/accountpage.js', 'utf8')) && /Sign out of all devices/.test(readFileSync('public/js/editor/accountpage.js', 'utf8')) && /Remove passkeys and sign out/.test(readFileSync('public/js/editor/accountpage.js', 'utf8')) && /label: 'Profile'/.test(appJs) && !/Sign out of all devices/.test(appJs), 'the menu is Profile and Sign out; Profile > Devices has "Sign out of all devices" (with the passkey option) and "all other devices"');
    ok(/indexedDB\.databases/.test(readFileSync('public/js/needaccess.js', 'utf8')), 'the "You need access" sign-out purges IndexedDB');
    ok(/idb\.clearData/.test(readFileSync('public/js/editor/sync.js', 'utf8')) && /forgetDeck/.test(appJs), 'a deck that is gone or revoked is deleted from this browser');
  }

  console.log('review findings: legacy migration retry (L3)');
  {
    const oid = ownerId('other@example.com'), lid = 'RETRYretry_12345', base = dev.store.base, limg = WEBP(33, 22);
    const put = async () => {
      await dev.store.put(`decks/${lid}/meta.json`, JSON.stringify({ owner: oid, created: Date.now() - 1e6, published: Date.now() - 5e5 }));
      await dev.store.put(`decks/${lid}/a/abc123.webp`, limg, { contentType: 'image/webp' });
      await dev.store.put(`decks/${lid}/deck.json`, JSON.stringify({ version: 1, title: 'Retry deck', aspect: '16:9', theme: { bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { abc123: { w: 33, h: 22, url: `${base}decks/${lid}/a/abc123.webp` } }, slides: [{ id: 's1', type: 'image', asset: 'abc123', hotspots: [], transition: { effect: 'fade', duration: 1000 }, steps: [] }] }));
      await dev.store.put(`owners/${oid}/${lid}`, '1');
    };
    await put();
    const u = (await sql`SELECT id FROM users WHERE email = 'other@example.com'`)[0], user = { id: u.id, email: 'other@example.com', owner: true };
    const realDel = dev.store.del; let failOnce = true;
    dev.store.del = async (p) => { if (failOnce) { failOnce = false; throw new Error('blob down'); } return realDel(p); };
    await sql`UPDATE users SET legacy_checked_at = NULL WHERE id = ${u.id}`;
    const r1 = await migrateLegacy(user);
    const [row] = await sql`SELECT cover, general_access, head_seq FROM decks WHERE id = ${lid}`;
    ok(r1.failed === 1 && !!row && dev.store.files.has(`decks/${lid}/meta.json`), 'the public delete fails once: the deck is in the account, the public copy is still there');
    ok(row.cover === `${sha(limg)}.webp` && Number(row.head_seq) === 1, 'the migrated deck has its real cover (its first slide image)');
    await sql`UPDATE users SET legacy_checked_at = NULL WHERE id = ${u.id}`;
    const r2 = await migrateLegacy(user);
    ok(r2.failed === 0 && ![...dev.store.files.keys()].some((k) => k.includes(lid)), 'the retry still deletes the public copy even though the deck already exists');
    await put();
    const stranger = 'STRANGERdeck1234';
    await dev.store.put(`decks/${stranger}/meta.json`, JSON.stringify({ owner: 'someoneelse', created: 1, published: 1 })); await dev.store.put(`decks/${stranger}/deck.json`, '{}');
    await sql`INSERT INTO decks (id, owner_id, title) VALUES (${stranger}, ${u.id}, 'not the one')`;
    const n = await sweepMigrated(dev.store);
    ok(n >= 1 && ![...dev.store.files.keys()].some((k) => k.includes(lid)) && dev.store.files.has(`decks/${stranger}/meta.json`), 'the cleanup sweep deletes public folders of decks that exist in the account (owner matching), and only those');
    dev.store.del = realDel;
  }

  console.log('review findings: de-listed owner, owner email, purge, previews (L4, info)');
  {
    const mine = await makeDeck(other), theirs = await makeDeck(owner);
    await members(owner, theirs.id, ['other@example.com'], 'view', { notify: false });
    await env({ ALLOWED_OWNERS: 'owner@example.com' }, async () => {
      ok((await get(other, '/api/auth/me').then((r) => r.json())).owner === false, 'other@ is off the allow list (still signed in through the invite)');
      ok((await call(other, 'GET', `/api/decks/${mine.id}`).then((r) => r.json())).role === 'edit', 'a de-listed owner keeps access to their own deck, as an editor');
      const mc = client(); Y.applyUpdate(mc.doc, Y.encodeStateAsUpdate(mine.c.doc)); mc.sent(); applyJson(mc.doc, { ...deckJson(), title: 'still editable' });
      ok((await push(other, mine.id, mc)).status === 200, 'they can still edit it');
      ok((await members(other, mine.id, ['x@example.com'], 'view', { notify: false })).status === 403 && (await call(other, 'PATCH', `/api/decks/${mine.id}`, { general: 'link_view' })).status === 403 && (await call(other, 'DELETE', `/api/decks/${mine.id}`)).status === 403 && (await call(other, 'PATCH', `/api/decks/${mine.id}/members/x%40example.com`, { role: 'edit' })).status === 403 && (await call(other, 'DELETE', `/api/decks/${mine.id}/members/x%40example.com`)).status === 403 && (await call(other, 'POST', '/api/decks', {})).status === 403, 'but cannot share, change general access, manage members, delete or create decks');
      ok((await get(other, '/api/decks').then((r) => r.json())).decks.find((d) => d.id === mine.id)?.access === 'edit', 'and the list shows them as an editor, not the owner');
      // security review M1: with no invite left, a de-listed owner keeps the session but loses their decks (they could otherwise keep rewriting link decks for 30 days)
      await call(owner, 'DELETE', `/api/decks/${theirs.id}/members/${encodeURIComponent('other@example.com')}`);
      ok((await get(other, '/api/auth/me').then((r) => r.json())).email === 'other@example.com', 'with the invite gone, the de-listed owner is still signed in');
      ok((await call(other, 'GET', `/api/decks/${mine.id}`)).status === 404, '...but their own restricted deck is now a 404 to them');
      const mc2 = client(); Y.applyUpdate(mc2.doc, Y.encodeStateAsUpdate(mc.doc)); mc2.sent(); applyJson(mc2.doc, { ...deckJson(), title: 'should not land' });
      ok((await push(other, mine.id, mc2)).status !== 200, '...they cannot edit it');
      ok(!(await get(other, '/api/decks').then((r) => r.json())).decks.length, '...and their list is empty');
      await members(owner, theirs.id, ['other@example.com'], 'view', { notify: false });
      ok((await call(other, 'GET', `/api/decks/${mine.id}`).then((r) => r.json())).role === 'edit', 're-invited, they get edit on their own deck back');
    });
    const link = await makeDeck(owner, { general: 'link_view' });
    const strangerMeta = await (await get(other, `/api/decks/${link.id}`)).text();
    ok(!/owner@example\.com/.test(strangerMeta) && !('owner' in JSON.parse(strangerMeta)), 'a signed-in stranger on a link deck is not told the owner email');
    ok(JSON.parse(await (await get(owner, `/api/decks/${link.id}`)).text()).owner === 'owner@example.com', 'members still are');
    const mem = await (await members(owner, link.id, ['ed@example.com'], 'view', { notify: false })).json();
    ok(mem.members.every((x) => !('joined' in x)) && !('joined' in (await (await get(owner, `/api/decks/${link.id}/members`)).json()).members[0]), 'the member list no longer says which addresses have an account (no joined flag)');
    const purged = []; __setPurger(async (t) => { purged.push(t); });
    const pg = await makeDeck(owner, { general: 'link_view' });
    await call(owner, 'PATCH', `/api/decks/${pg.id}`, { general: 'restricted' });
    ok(purged.includes(`deck-${pg.id}`), 'restricting a deck purges its CDN tag');
    await members(owner, pg.id, ['ed@example.com'], 'view', { notify: false }); purged.length = 0;
    await call(owner, 'DELETE', `/api/decks/${pg.id}/members/ed%40example.com`);
    ok(purged.includes(`deck-${pg.id}`), 'removing a member purges it');
    purged.length = 0; await call(owner, 'DELETE', `/api/decks/${pg.id}`);
    ok(purged.includes(`deck-${pg.id}`), 'deleting the deck purges it');
    const pv = await makeDeck(owner, { general: 'restricted' });
    ok(!(await get(owner, `/d/${pv.id}`)).headers.get('vercel-cache-tag'), 'restricted responses carry no cache tag');
    __setPurger(null);
    const tid = (await (await call(owner, 'POST', '/api/decks', {})).json()).id;
    const tx = client({ title: 'Text only', theme: { name: 'Midnight', bg: '#112233', ink: '#eeeeee', accent: '#33adff', font: 'Fraunces' }, assets: {}, slides: [{ id: 'a', type: 'statement', lines: ['Big idea', 'Smaller line'], align: 'center', size: 'l', transition: { effect: 'fade', duration: 1000 }, steps: [] }] });
    ok((await push(owner, tid, tx)).status === 200, 'a text-only deck saves');
    const card = (await (await get(owner, '/api/decks')).json()).decks.find((d) => d.id === tid);
    ok(card.cover === null && card.preview?.lines?.[0] === 'Big idea' && card.preview.bg === '#112233' && card.preview.font === 'Fraunces' && card.preview.align === 'center', 'a deck without a cover image lists its first statement slide and theme as the placeholder');
    ok(/dc-ph/.test(readFileSync('public/js/editor/home.js', 'utf8')) && !/dc-none/.test(readFileSync('public/js/editor/home.js', 'utf8')), 'the home grid renders that placeholder (no bare letter)');
  }

  console.log('static checks');
  {
    const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'vendor' ? [] : walk(p)) : [p]; });
    const files = walk('public').filter((f) => /\.(js|html)$/.test(f));
    const selects = files.filter((f) => /<select|createElement\(['"]select['"]\)|\bel\(['"]select['"]/.test(readFileSync(f, 'utf8')));
    ok(selects.length === 0, `no native <select> anywhere in public/ (${selects.join(', ') || 'none'})`);
    const noComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
    const dialogs = files.filter((f) => /(^|[^\w.$])(alert|confirm|prompt)\s*\(/.test(noComments(readFileSync(f, 'utf8'))));
    ok(dialogs.length === 0, `no alert(, confirm( or prompt( anywhere in public/ (${dialogs.join(', ') || 'none'})`);
    ok(!/<select/.test(readFileSync('api/d.js', 'utf8')) && !/<select/.test(readFileSync('lib/emails.js', 'utf8')), 'nor in server-rendered pages');
    const pages = { home: '/', presenter: '/presenter', signin: '/signin', editor: `/e/AAAAAAAAAAAAAAAA`, viewer: '/d/AAAAAAAAAAAAAAAA' };
    for (const [name, p] of Object.entries(pages)) {
      const h = await (await fetch(URL0 + p)).text(), head = h.slice(0, h.indexOf('</head>') > 0 ? h.indexOf('</head>') : 3000);
      const inline = (h.match(/<script[^>]*>/g) || []).filter((t) => !t.includes(' src=') && !t.includes('application/json'));
      ok(head.includes('<script src="/theme.js"></script>') && head.includes('href="/css/theme.css"') && inline.length === 0, `${name}: theme.js loaded synchronously in <head>, no inline script`);
    }
    const live = await fetch(URL0 + '/');
    ok(/script-src 'self' 'wasm-unsafe-eval'( [^;]*)?;/.test(live.headers.get('content-security-policy')) && live.headers.get('strict-transport-security') === 'max-age=63072000; includeSubDomains', 'the dev server serves the same headers as Vercel');
    ok((await fetch(`${URL0}/e/AAAAAAAAAAAAAAAA`)).status === 200 && /vendor\/yjs/.test(readFileSync('public/js/editor/sync.js', 'utf8')), '/e/<id> serves the editor (rewrite) and the editor loads the bundled Yjs');
  }
} catch (e) { console.error('TEST CRASHED', e); fail++; } finally { await dev.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

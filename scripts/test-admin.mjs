// The admin dashboard (no browser): node scripts/test-admin.mjs
// Who may see it (anyone else gets the plain 404), the fresh sign-in on every request, every metric on a fixed fixture, lists (pages, search, sort, filters, CSV), every action
// with its audit row and its fresh-sign-in gate, suspension on every sign-in method, the early-access list, take-down, "Open for support", the System page's records and their
// retention, and that no address or content reaches the audit details.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { memSql } from './lib/pg.mjs';
import { startDev } from './dev.mjs';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';
import { db, __setSql } from '../lib/db.js';
import { __setMailer } from '../lib/mail.js';
import { NOT_FOUND_HTML } from '../lib/adminpage.js';
import { overview, effects, eventCounts } from '../lib/adminstats.js';
import { listUsers, csvCell, PAGE } from '../lib/adminlists.js';
import { counterOf } from '../lib/limits.js';
import { logError, scrub } from '../lib/errlog.js';
import { recordCron } from '../lib/cron.js';
import { cleanupAccounts } from '../lib/cleanup.js';
import { canSignIn, allowedAny, currentUser } from '../lib/auth.js';
import { beginSession } from '../lib/signin.js';
import { cleanDetails, ACTIONS } from '../lib/audit.js';
import { effectsOf, PRO_TRANSITIONS, PRO_STEPS } from '../lib/effects.js';
import { system } from '../lib/adminsystem.js';
import { backfillActivity } from '../lib/backfill.js';
import { hmac } from '../lib/http.js';
import { short } from '../lib/audit.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const DAYMS = 86400_000, ago = (d) => new Date(Date.now() - d * DAYMS).toISOString();
const PORT = +process.env.TEST_PORT || 3121, URL0 = `http://localhost:${PORT}`;
const env = async (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};

/* ===================== the numbers, on a fixture made by hand in a database of its own ===================== */
console.log('metrics: a fixed fixture');
{
  const s = await memSql(); __setSql(s); process.env.SESSION_SECRET ||= 'dev-secret-dev-secret-dev-secret';
  await db();
  const U = {};
  const mk = async (k, days) => { const [r] = await s`INSERT INTO users (email, name, created_at) VALUES (${k + '@fix.example'}, ${k.toUpperCase()}, ${ago(days)}) RETURNING id`; U[k] = r.id; };
  for (const [k, d] of [['u1', 3], ['u2', 3], ['u3', 3], ['u4', 20], ['u5', 60], ['u6', 200]]) await mk(k, d);
  const ev = (name, uid, days, props) => s`INSERT INTO product_events (user_id, name, props, at) VALUES (${uid}, ${name}, ${JSON.stringify(props)}::jsonb, ${ago(days)})`;
  await ev('signed_up', U.u1, 3, { method: 'email' }); await ev('signed_up', U.u2, 3, { method: 'google' }); await ev('signed_up', U.u3, 3, { method: 'passkey' }); await ev('signed_up', U.u4, 20, { method: 'email' });
  await ev('signed_in', U.u1, 1, { method: 'email' }); await ev('signed_in', U.u5, 1, { method: 'email' }); await ev('signed_in', U.u3, 1, { method: 'passkey' }); await ev('signed_in', U.u6, 100, { method: 'google' });
  await ev('deck_created', U.u1, 2, { source: 'blank' }); await ev('deck_created', U.u1, 2, { source: 'blank' }); await ev('deck_created', U.u2, 3, { source: 'pdf_import' }); await ev('deck_created', U.u4, 25, { source: 'duplicate' }); await ev('deck_created', U.u5, 100, { source: 'blank' });
  const D = { d1: 'AAAAAAAAAAAAAAA1', d2: 'AAAAAAAAAAAAAAA2', d3: 'AAAAAAAAAAAAAAA3', d4: 'AAAAAAAAAAAAAAA4', d5: 'AAAAAAAAAAAAAAA5' };
  const deck = (id, owner, days, general, effects) => s`INSERT INTO decks (id, owner_id, created_at, updated_at, general_access, slide_count, effects) VALUES (${id}, ${U[owner]}, ${ago(days)}, ${ago(days)}, ${general}, 3, ${effects ? JSON.stringify(effects) : null}::jsonb)`;
  await deck(D.d1, 'u1', 2, 'link_view', { t: { flip: 2, fade: 3 }, f: { pulse: 1 } }); await deck(D.d2, 'u1', 2, 'restricted', { t: { fire: 1 }, f: {} }); await deck(D.d3, 'u2', 3, 'restricted', { t: { fade: 4 }, f: { zoom: 2 } });
  await deck(D.d4, 'u4', 25, 'link_view', null); await deck(D.d5, 'u5', 100, 'link_view', null);
  await s`INSERT INTO deck_members (deck_id, email, role) VALUES (${D.d2}, 'someone@fix.example', 'view')`;
  const au = (action, deckId, days, details) => s`INSERT INTO audit_log (actor_kind, action, target_kind, target_id, deck_id, details, at) VALUES ('user', ${action}, 'deck', ${deckId}, ${deckId}, ${JSON.stringify(details)}::jsonb, ${ago(days)})`;
  await au('share.general_changed', D.d1, 2, { general: 'link_view' }); await au('share.general_changed', D.d4, 25, { general: 'link_view' }); await au('share.general_changed', D.d5, 100, { general: 'link_view' }); await au('share.member_invited', D.d2, 3, { role: 'view' });
  await au('share.general_changed', D.d3, 3, { general: 'restricted' });   // switching a link OFF is not sharing
  const vis = (id, deckId, key, ms, days) => s`INSERT INTO visits (id, deck_id, visitor_key, active_ms, started_at, n_slides) VALUES (${id}, ${deckId}, ${key}, ${ms}, ${ago(days)}, 3)`;
  await vis('v1', D.d1, 'k1', 10000, 1); await vis('v2', D.d1, 'k2', 30000, 1); await vis('v3', D.d5, 'k3', 20000, 100);
  const day = (uid, kind, days) => s`INSERT INTO activity_days (user_id, day, kind) VALUES (${uid}, (now() AT TIME ZONE 'utc')::date - ${days}::int, ${kind}) ON CONFLICT DO NOTHING`;
  await day(U.u1, 'made', 1); await day(U.u2, 'made', 3); await day(U.u1, 'made', 10); await day(U.u4, 'made', 25); await day(U.u1, 'seen', 1);
  await s`INSERT INTO pro_waitlist (user_id, created_at) VALUES (${U.u1}, ${ago(2)}), (${U.u2}, ${ago(40)})`;
  // a cohort of three, made on a known Monday six weeks back, with activity placed in the 1-week and 4-week windows
  const mon = new Date(); mon.setUTCHours(12, 0, 0, 0); mon.setUTCDate(mon.getUTCDate() - ((mon.getUTCDay() + 6) % 7) - 42);
  const cohort = [];
  for (const k of ['c1', 'c2', 'c3']) { const [r] = await s`INSERT INTO users (email, created_at) VALUES (${k + '@fix.example'}, ${mon.toISOString()}) RETURNING id`; cohort.push(r.id); }
  const on = (uid, plus) => s`INSERT INTO activity_days (user_id, day, kind) VALUES (${uid}, ${new Date(mon.getTime() + plus * DAYMS).toISOString().slice(0, 10)}::date, 'seen') ON CONFLICT DO NOTHING`;
  await on(cohort[0], 8); await on(cohort[1], 9); await on(cohort[0], 30);   // c1: back at week 1 and week 4, c2: week 1 only, c3: never

  const o = await overview(30);
  ok(o.days === 30 && o.people.total === 9 && o.people.new === 4, 'people: 9 accounts, 4 of them new in 30 days');
  ok(o.people.signupsByWeek.reduce((n, w) => n + w.n, 0) >= 4 && o.people.signupsByWeek.length >= 5, 'sign-ups per week: one bar per week, the new people are in them');
  const m = Object.fromEntries(o.people.methods.map((x) => [x.method, x.n]));
  ok(m.email === 4 && m.google === 1 && m.passkey === 2, 'sign-in mix in 30 days: 4 email code, 1 Google, 2 passkey (older events are outside the range)');
  ok((await overview(365)).people.methods.find((x) => x.method === 'google').n === 2, 'a wider range counts the older Google sign-in');
  ok(o.creators.week === 2 && o.creators.month === 3, 'active creators: 2 in the past 7 days, 3 in the past 30 (each person once)');
  ok(o.creators.byWeek.reduce((n, w) => n + w.n, 0) >= 3 && o.creators.byMonth.length >= 3, 'active creators by week and by month are series');
  ok(o.decks.created === 4 && o.decks.blank === 2 && o.decks.pdfImport === 1 && o.decks.duplicate === 1 && o.decks.notRecorded === 0, 'decks made: 4 (2 blank, 1 PDF import, 1 copy); the old one is outside the range');
  ok(o.decks.shared === 3 && o.decks.sharedViewed === 1, 'shared decks: 3 (a link twice, an invitation once; a link switched OFF is not counted), 1 of them got a viewer');
  ok(o.visits.total === 2 && o.visits.viewers === 2 && o.visits.medianMs === 20000, 'viewer visits: 2 from 2 viewers, the middle visit 20 s (the visit 100 days ago is outside)');
  ok((await overview(365)).visits.total === 3, 'visits in 12 months: 3');
  const o90 = await overview(90);
  const w4 = o90.comingBack.cohorts.find((c) => c.week === mon.toISOString().slice(0, 10));
  ok(w4 && w4.size === 3 && w4.w1 === 2 && w4.w4 === 1, 'coming back: of 3 people who signed up in a week, 2 were active a week later and 1 four weeks later');
  const last = o90.comingBack.cohorts.at(-1);
  ok(last.w1 === null && last.w4 === null, 'this week\'s sign-ups: the later weeks are not over yet, so no number');
  ok(o.dropOff.tried.measurable === false && /cannot be counted/.test(o.dropOff.tried.reason), 'the anonymous "tried the editor" step says it cannot be measured, with the reason');
  ok(JSON.stringify(o.dropOff.steps.map((x) => x.n)) === '[4,3,2,1]', 'where people drop off: 4 signed up, 3 made a deck, 2 shared one, 1 had a viewer');
  ok(o.pro.total === 2 && o.pro.new === 1 && o.pro.byWeek.reduce((n, w) => n + w.n, 0) >= 1, 'Pro list: 2 people, 1 joined in 30 days');
  const e = await effects();
  const at = (list, id) => list.find((x) => x.id === id);
  ok(e.decks === 5 && e.counted === 3, 'effects: 3 of 5 decks are counted so far');
  ok(at(e.transitions, 'flip').pro && at(e.transitions, 'flip').decks === 1 && at(e.transitions, 'flip').uses === 2 && at(e.transitions, 'fade').decks === 2 && at(e.transitions, 'fade').uses === 7 && !at(e.transitions, 'fade').pro, 'effects: Flip is Pro (1 deck, 2 slides), Fade is not (2 decks, 7 slides)');
  ok(at(e.steps, 'pulse').pro && at(e.steps, 'pulse').uses === 1 && !at(e.steps, 'zoom').pro && at(e.steps, 'zoom').uses === 2 && at(e.transitions, 'fire').pro, 'effects: the Pro focus steps and cinematic packs are marked');
  ok(PRO_TRANSITIONS.length === 20 && PRO_STEPS.join() === 'click,pulse,magnify,blur,reveal,strike,note,stamp,countup', 'the Pro designation: Flip, Cube and 18 cinematic packs; 9 focus steps');
  ok(effectsOf({ slides: [{ transition: { effect: 'cube' }, steps: [{ kind: 'stamp' }, { kind: 'stamp' }, { kind: 'nonsense' }] }, { steps: [] }] }).t.cube === 1 && effectsOf({ slides: [{ steps: [{ kind: 'stamp' }, { kind: 'stamp' }] }] }).f.stamp === 2, 'effectsOf counts slides per transition (fade by default) and steps per kind, ignoring unknown kinds');
  const ec = await eventCounts(30);
  ok(ec.events.find((x) => x.name === 'signed_up').n === 4 && ec.events.find((x) => x.name === 'signed_in').n === 3, 'the events explorer counts by name in the range');
  ok(JSON.stringify(Object.keys(o).sort()) === JSON.stringify(['comingBack', 'creators', 'days', 'decks', 'dropOff', 'generatedAt', 'people', 'pro', 'visits']), 'the overview has exactly these parts');

  console.log('lists: pages, search, sort, filters, CSV');
  await s`INSERT INTO users (email, name, created_at) SELECT 'bulk' || g || '@many.example', 'Bulk ' || g, now() - (g || ' minutes')::interval FROM generate_series(1, 130) g`;
  await s`INSERT INTO users (email, name) VALUES ('pct@many.example', '100% Real_Name'), ('=cmd@many.example', '=HYPERLINK("http://x","y")')`;
  const total = (await s`SELECT count(*)::int AS n FROM users`)[0].n;
  const p1 = await listUsers({ page: 1, sort: 'email', dir: 'asc' }), p3 = await listUsers({ page: 3, sort: 'email', dir: 'asc' });
  ok(p1.total === total && p1.users.length === PAGE && p1.pageSize === PAGE && p3.users.length === total - 2 * PAGE, `server-side pages: ${total} people, ${PAGE} on a page, the rest on page 3`);
  ok(p1.users[0].email <= p1.users[1].email && p1.users.every((u, i, a) => !i || a[i - 1].email <= u.email), 'sort by email, ascending');
  ok((await listUsers({ sort: 'email', dir: 'desc' })).users[0].email >= (await listUsers({ sort: 'email', dir: 'asc' })).users[0].email, 'descending is the reverse');
  ok((await listUsers({ text: 'bulk12@' })).users.length === 1 && (await listUsers({ text: 'BULK 12' })).total >= 1, 'search by email or by name, any case');
  ok((await listUsers({ text: '100%' })).users.length === 1 && (await listUsers({ text: '%' })).total === 1 && (await listUsers({ text: '_' })).total >= 1, 'a % or _ typed in the search is a letter, not a wildcard');
  ok((await listUsers({ filter: 'pro' })).total === 2 && (await listUsers({ filter: 'active' })).total >= 130 && (await listUsers({ filter: 'inactive' })).total === 4, 'filters: on the Pro list (2), active this week (everyone new), not active in 30+ days (the 4 older accounts with nothing since)');
  await s`UPDATE users SET suspended_at = now() WHERE email = 'bulk5@many.example'`;
  ok((await listUsers({ filter: 'suspended' })).total === 1, 'filter: suspended');
  const byDecks = await listUsers({ sort: 'decks', dir: 'desc' });
  ok(byDecks.users[0].email === 'u1@fix.example' && byDecks.users[0].decks === 2 && byDecks.users[0].shared === 2 && byDecks.users[0].visits === 2, 'sort by decks: u1 owns 2, shared 2, received 2 visits');
  const u1 = byDecks.users[0];
  ok(u1.methods.join() === '' && u1.plan === 'Free' && u1.pro === true, 'plan is Free, with Pro list membership shown separately');
  ok(csvCell('=SUM(A1)') === "'=SUM(A1)" && csvCell('+1') === "'+1" && csvCell('@x') === "'@x" && csvCell('-2') === "'-2" && csvCell('a,b') === '"a,b"' && csvCell('say "hi"') === '"say ""hi"""' && csvCell(null) === '', 'CSV cells: formulas are defused, commas and quotes are quoted');
  __setSql(null);
}

/* ===================== the migration is quick, and the backfill is small steps that resume ===================== */
console.log('migration and backfill');
{
  const dbsrc = readFileSync('lib/db.js', 'utf8');
  ok(!/INSERT INTO activity_days/.test(dbsrc), 'the migration holds quick DDL only: no whole-table INSERT into activity_days');
  const s = await memSql(); __setSql(s); process.env.SESSION_SECRET ||= 'dev-secret-dev-secret-dev-secret'; const t0 = Date.now(); await db();
  ok(Date.now() - t0 < 15000, `a fresh database migrates quickly (the schema itself, wasm start-up excluded) (${Date.now() - t0} ms)`);
  const [u1] = await s`INSERT INTO users (email) VALUES ('b1@x.example') RETURNING id`, [u2] = await s`INSERT INTO users (email) VALUES ('b2@x.example') RETURNING id`;
  for (let i = 0; i < 5; i++) await s`INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_seen_at) VALUES (${'tok' + i}, ${i % 2 ? u1.id : u2.id}, now() + interval '1 day', now() - ${i + ' days'}::interval, now() - ${i + ' hours'}::interval)`;
  for (let i = 0; i < 4; i++) await s`INSERT INTO product_events (user_id, name, at) VALUES (${u1.id}, ${i < 3 ? 'signed_in' : 'deck_created'}, now() - ${(i + 10) + ' days'}::interval)`;
  for (let i = 0; i < 3; i++) await s`INSERT INTO decks (id, owner_id, created_at, updated_at) VALUES (${'BF0000000000000' + i}, ${u2.id}, now() - ${(i + 20) + ' days'}::interval, now() - ${(i + 15) + ' days'}::interval)`;
  const days = () => s`SELECT count(*)::int AS n FROM activity_days`.then((r) => r[0].n);
  ok((await days()) === 0, 'nothing is filled by the migration');
  const first = await backfillActivity({ batches: 1, size: 2 });
  ok(first.done === false && first.batches === 1 && (await days()) > 0, 'one small batch runs and says it is not finished');
  const mid = await days();
  let guard = 0, last; do { last = await backfillActivity({ batches: 1, size: 2 }); guard++; } while (!last.done && guard < 50);
  ok(last.done && (await days()) > mid && (await s`SELECT count(*)::int AS n FROM backfill_state WHERE done`)[0].n === 4, 'later runs resume where it stopped and finish all four sources');
  const kinds = await s`SELECT kind, count(*)::int AS n FROM activity_days GROUP BY kind`;
  ok(kinds.find((k) => k.kind === 'seen').n >= 8 && kinds.find((k) => k.kind === 'made').n >= 3, 'sessions and sign-in events give seen days, decks give made days (a deck_created event is not a seen day)');
  const total = await days();
  ok((await backfillActivity({ batches: 5, size: 2 })).batches === 0 && (await days()) === total, 'once finished it does nothing, and re-running changes nothing');
  await s`UPDATE backfill_state SET done = false, cursor = ''`;
  await backfillActivity({ batches: 50, size: 100 });
  ok((await days()) === total, 'starting over (or two runs at once) only repeats work: the same days');
  __setSql(null);
}

/* ===================== the web side ===================== */
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'owner@example.com,alice@example.com,bob@example.com,carol@example.com,envlisted@example.com', ADMIN_EMAILS: 'admin@example.com,admin2@example.com', OWNER_KEY: 'owner-key-owner-key-owner-key-1234', CRON_SECRET: 'a-long-enough-cron-secret-1' } });
const sql = dev.sql; await db();
const J = { 'Content-Type': 'application/json', Origin: URL0 };
const reset = () => sql`DELETE FROM rate_limits`;
async function person(email, { name = null, age = '1 minute' } = {}) {
  const [u] = await sql`INSERT INTO users (email, name, name_set_at) VALUES (${email}, ${name}, ${name ? new Date() : null}) ON CONFLICT (email) DO UPDATE SET name = COALESCE(EXCLUDED.name, users.name) RETURNING id`;
  await sql`UPDATE deck_members SET user_id = ${u.id} WHERE email = ${email} AND user_id IS NULL`;
  const raw = randomBytes(32).toString('base64url');
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (${sha(raw)}, ${u.id}, now() + interval '1 day', now() - ${age}::interval)`;
  return { email, id: u.id, cookie: `__Host-decks_session=${raw}`, raw };
}
const req = (who, method, path, body, extra = {}) => fetch(URL0 + path, { method, headers: { ...(method === 'GET' ? {} : J), ...(who ? { Cookie: who.cookie } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
const get = (who, p) => req(who, 'GET', p);
const post = (who, p, body = {}, extra) => req(who, 'POST', p, body, extra);
const IMG = WEBP(40, 30), AID = sha(IMG).slice(0, 32);
const deckJson = (title) => ({ title, theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 40, h: 30, type: 'image/webp', size: IMG.length } },
  slides: [{ id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'flip', duration: 1000 }, steps: [{ kind: 'pulse', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }], notes: 'my private speaker notes' }, { id: 's1', type: 'statement', lines: ['Second line of text'], align: 'left', size: 'm', title: 'Two', hotspots: [], steps: [], transition: { effect: 'fade', duration: 800 }, notes: '' }] });
async function makeDeck(owner, title, general = 'restricted') {
  const id = (await (await post(owner, '/api/decks', {})).json()).id;
  await fetch(`${URL0}/api/decks/${id}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
  const doc = new Y.Doc(); applyJson(doc, deckJson(title));
  await fetch(`${URL0}/api/decks/${id}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
  if (general !== 'restricted') await req(owner, 'PATCH', `/api/decks/${id}`, { general });
  return id;
}
const auditRows = (action) => sql`SELECT * FROM audit_log WHERE action = ${action} ORDER BY id`;
const adminRows = () => sql`SELECT * FROM audit_log WHERE action LIKE 'admin.%' ORDER BY id`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

try {
  const admin = await person('admin@example.com', { name: 'Ada Admin' });
  const stale = await person('admin@example.com', { age: '1 hour' });
  const admin2 = await person('admin2@example.com');
  const owner = await person('owner@example.com', { name: 'Olu Owner' });
  const alice = await person('alice@example.com', { name: 'Alice A' });
  const bob = await person('bob@example.com');

  console.log('who gets in: everyone else gets the same plain 404');
  {
    const unknown = await get(null, '/definitely-not-a-page');
    const unknownBody = await unknown.text();
    ok(unknown.status === 404 && unknownBody === NOT_FOUND_HTML && unknownBody === readFileSync('public/404.html', 'utf8'), 'an unknown address, the 404 page file and the dashboard\'s 404 are one and the same page');
    const routes = ['/admin', '/admin/users', '/api/admin/overview', '/api/admin/users', `/api/admin/users/${owner.id}`, '/api/admin/decks', '/api/admin/audit', '/api/admin/system', '/api/admin/access', '/api/admin/pro', '/api/admin/events', '/api/admin/money'];
    let same = true, quiet = true;
    for (const who of [null, owner, bob]) {
      for (const r of routes) { const x = await get(who, r); const t = await x.text(); if (x.status !== 404 || t !== NOT_FOUND_HTML) { same = false; console.log('   differs:', r, who?.email, x.status); } }
      for (const r of ['/api/admin/users/export', '/api/admin/audit/export', '/api/admin/access/add', '/api/admin/pro/remove', `/api/admin/users/${bob.id}/suspend`, `/api/admin/users/${bob.id}/delete`, '/api/admin/effects/count']) { const x = await post(who, r, { email: 'x@y.co', reason: 'abuse' }); const t = await x.text(); if (x.status !== 404 || t !== NOT_FOUND_HTML) { same = false; console.log('   differs:', r, who?.email, x.status); } }
    }
    ok(same, 'for anonymous visitors and for signed-in non-admins: every page, read and write is the same plain 404, whatever the method');
    ok((await adminRows()).length === 0 && (await sql`SELECT count(*)::int AS n FROM allowed_emails`)[0].n === 0 && (await sql`SELECT suspended_at FROM users WHERE id = ${bob.id}`)[0].suspended_at === null, 'and nothing was recorded or changed by those requests');
    const cookieless = await get({ cookie: `__Host-decks_session=${'A'.repeat(43)}` }, '/api/admin/overview');
    ok(cookieless.status === 404, 'an unknown or expired session is just as unknown');
  }

  console.log('the admin: fresh sign-in on every request');
  {
    const page = await get(stale, '/admin');
    ok(page.status === 200 && /<title>Admin · Decks<\/title>/.test(await page.clone().text()), 'the page shell is served to an admin (with a stale session too: it holds no data)');
    ok(page.headers.get('cache-control') === 'no-store' && /noindex/.test(page.headers.get('x-robots-tag') || ''), 'the page is no-store and noindex');
    const csp = page.headers.get('content-security-policy') || '';
    ok(/script-src 'self' 'wasm-unsafe-eval'/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp) && /frame-ancestors 'none'/.test(csp), 'the CSP is the site\'s own: scripts from this site only, no framing');
    const shell = await page.text();
    ok(/<script type="module" src="\/js\/admin\/app\.js">/.test(shell) && !/<script>[^<]/.test(shell) && !/onclick=/.test(shell), 'the shell uses no inline script');
    const deep = await get(admin, '/admin/users/' + owner.id);
    ok(deep.status === 200, 'a deep link serves the same shell (the page works out the route)');
    ok((await req(admin, 'POST', '/admin', {})).status === 405, 'the page is GET only for an admin');
    for (const r of ['/api/admin/overview', '/api/admin/users', `/api/admin/users/${owner.id}`, '/api/admin/decks', '/api/admin/audit', '/api/admin/system', '/api/admin/access', '/api/admin/pro', '/api/admin/events', '/api/admin/money']) {
      const x = await get(stale, r); const j = await x.json();
      ok(x.status === 401 && j.error === 'fresh', `a stale session gets "confirm it's you" for GET ${r.replace(owner.id, '<id>')}`);
    }
    const before = (await adminRows()).length;
    for (const [path, body] of [['/api/admin/users/export', {}], ['/api/admin/audit/export', {}], ['/api/admin/access/add', { email: 'z@z.co' }], [`/api/admin/users/${bob.id}/suspend`, { reason: 'abuse' }], [`/api/admin/users/${bob.id}/delete`, { email: 'bob@example.com' }], [`/api/admin/users/${bob.id}/signout`, {}], [`/api/admin/users/${bob.id}/passkeys`, {}], ['/api/admin/pro/export', {}], ['/api/admin/effects/count', {}]]) {
      const x = await post(stale, path, body); const j = await x.json();
      ok(x.status === 401 && j.error === 'fresh', `a stale session gets "confirm it's you" for POST ${path.replace(bob.id, '<id>')}`);
    }
    ok((await adminRows()).length === before && (await sql`SELECT suspended_at FROM users WHERE id = ${bob.id}`)[0].suspended_at === null && (await sql`SELECT count(*)::int AS n FROM users WHERE id = ${bob.id}`)[0].n === 1, 'a stale session changed and recorded nothing');
    const good = await get(admin, '/api/admin/overview');
    ok(good.status === 200 && good.headers.get('cache-control') === 'no-store' && /noindex/.test(good.headers.get('x-robots-tag') || ''), 'a fresh admin gets the data, no-store and noindex');
    ok((await post(admin, '/api/admin/access/add', { email: 'csrf@example.com' }, { Origin: 'https://evil.example' })).status === 403 && (await post(admin, '/api/admin/access/add', { email: 'csrf@example.com' }, { 'Content-Type': 'text/plain' })).status === 403 && (await post(admin, '/api/admin/access/add', { email: 'csrf@example.com' }, { Origin: '' })).status === 403, 'every write needs our Origin and a JSON content type (CSRF)');
    ok((await sql`SELECT count(*)::int AS n FROM allowed_emails`)[0].n === 0, 'and the refused writes did nothing');
    ok((await get(admin, '/api/admin/nonsense')).status === 404 && (await get(admin, '/api/admin/users/not-a-uuid')).status === 404, 'unknown admin routes are 404 for an admin too');
    const lim = counterOf('adm:' + admin2.id, 3600_000);
    await sql`INSERT INTO rate_limits (key, win, n) VALUES (${lim.key}, ${lim.win}, 1500) ON CONFLICT (key, win) DO UPDATE SET n = 1500`;
    ok((await get(admin2, '/api/admin/overview')).status === 429, 'the admin API is rate limited');
    await reset();
  }

  console.log('every view, search and export is written to the security log');
  {
    const before = (await adminRows()).length;
    await get(admin, '/api/admin/overview'); await get(admin, '/api/admin/users'); await get(admin, '/api/admin/users?q=alice'); await get(admin, `/api/admin/users/${alice.id}`); await get(admin, '/api/admin/decks'); await get(admin, '/api/admin/audit?action=admin.*'); await get(admin, '/api/admin/system'); await get(admin, '/api/admin/money');
    const rows = (await adminRows()).slice(before);
    const views = rows.filter((r) => r.action === 'admin.view').map((r) => r.details.section);
    ok(['overview', 'users', 'user', 'decks', 'audit', 'system', 'money'].every((s) => views.includes(s)) && rows.filter((r) => r.action === 'admin.search').length === 2, 'each page view writes admin.view with its section; a search or filter also writes admin.search');
    ok(rows.every((r) => r.actor_kind === 'admin' && r.actor_user_id === admin.id), 'the rows are kind admin and name the admin');
    ok(rows.find((r) => r.details.section === 'user').target_id === alice.id, 'a person\'s page records whose page it was');
    const x = await post(admin, '/api/admin/users/export', { q: '', filter: 'all' });
    const j = await x.json();
    ok(x.status === 200 && /^name,email,signed_up,/.test(j.csv) && /alice@example\.com/.test(j.csv) && /\.csv$/.test(j.filename) && j.count >= 5, 'the users CSV has a header and a row each');
    ok((await auditRows('admin.export')).some((r) => r.details.kind === 'users' && r.details.count === j.count), 'and the download is recorded with its kind and row count');
    const ex = counterOf('admexport:' + admin.id, 3600_000);
    await sql`INSERT INTO rate_limits (key, win, n) VALUES (${ex.key}, ${ex.win}, 10) ON CONFLICT (key, win) DO UPDATE SET n = 10`;
    ok((await post(admin, '/api/admin/users/export', {})).status === 429 && (await post(admin, '/api/admin/audit/export', {})).status === 429, 'CSV exports are rate limited (10 an hour)');
    await reset();
  }

  console.log('account actions');
  const target = await person('bob@example.com', { name: 'Bob B' });
  const nameful = await person('carol@example.com', { name: 'Carol C' });
  {
    // sessions
    await sql`INSERT INTO sessions (token_hash, user_id, expires_at, device) VALUES (${sha('x1')}, ${target.id}, now() + interval '1 day', 'Chrome on Windows'), (${sha('x2')}, ${target.id}, now() + interval '1 day', 'Safari on iOS')`;
    const so = await (await post(admin, `/api/admin/users/${target.id}/signout`)).json();
    ok(so.ok && so.signedOut >= 3 && (await sql`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${target.id} AND revoked_at IS NULL`)[0].n === 0, 'sign out everywhere: every session of the account is revoked');
    ok((await get(target, '/api/auth/me').then((r) => r.json())).email === null, '...and their cookie no longer works');
    const a1 = (await auditRows('admin.action.signout_all')).at(-1);
    ok(a1 && a1.actor_user_id === admin.id && a1.target_id === target.id && JSON.stringify(a1.details) === '{}', 'the action is in the log, with the admin as actor and the account as target');
    // passkeys
    await sql`INSERT INTO passkeys (id, user_id, public_key, alg, name) VALUES ('pk-1', ${nameful.id}, 'a', -7, 'Work laptop'), ('pk-2', ${nameful.id}, 'b', -7, 'Phone')`;
    const pk = await (await post(admin, `/api/admin/users/${nameful.id}/passkeys`)).json();
    ok(pk.removed === 2 && (await sql`SELECT count(*)::int AS n FROM passkeys WHERE user_id = ${nameful.id}`)[0].n === 0 && (await auditRows('admin.action.passkeys_removed')).at(-1).details.count === 2, 'remove all passkeys: both are gone and the count is logged');
    ok((await post(admin, `/api/admin/users/${admin.id}/signout`)).status === 409 && (await post(admin, `/api/admin/users/${admin2.id}/signout`)).status === 409 && (await post(admin, `/api/admin/users/${admin2.id}/passkeys`)).status === 409 && (await sql`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${admin2.id} AND revoked_at IS NULL`)[0].n === 1, 'sign out everywhere and remove passkeys refuse an admin account (yourself included), like suspend and delete');
    ok((await post(admin, `/api/admin/users/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/signout`)).status === 404, 'an action on an account that does not exist is a 404');
  }

  console.log('suspension');
  {
    const victim = await person('susp@example.com', { name: 'Sam Suspended' });
    await sql`INSERT INTO allowed_emails (email) VALUES ('susp@example.com')`;
    ok((await post(admin, `/api/admin/users/${victim.id}/suspend`, { reason: 'nonsense' })).status === 400 && (await post(admin, `/api/admin/users/${victim.id}/suspend`, {})).status === 400, 'a suspension needs one of the listed reasons');
    ok((await post(admin, `/api/admin/users/${admin.id}/suspend`, { reason: 'abuse' })).status === 409 && (await post(admin, `/api/admin/users/${admin2.id}/suspend`, { reason: 'abuse' })).status === 409, 'an admin cannot be suspended (not even by themselves)');
    const r = await (await post(admin, `/api/admin/users/${victim.id}/suspend`, { reason: 'abuse' })).json();
    const [row] = await sql`SELECT suspended_at, suspended_reason FROM users WHERE id = ${victim.id}`;
    ok(r.ok && row.suspended_at && row.suspended_reason === 'abuse', 'suspend: the account is marked, with its reason');
    ok((await sql`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${victim.id} AND revoked_at IS NULL`)[0].n === 0 && (await get(victim, '/api/auth/me').then((x) => x.json())).email === null && (await currentUser({ headers: { cookie: victim.cookie } })) === null, 'their sessions are revoked and their cookie is dead');
    ok(JSON.stringify((await auditRows('admin.action.suspend')).at(-1).details) === '{"reason":"abuse"}', 'the log row holds the reason as an enum');
    // by emailed code
    await reset();
    const asked = await post(null, '/api/auth/request', { email: 'susp@example.com' });
    const code = dev.mails.filter((m) => m.to === 'susp@example.com').at(-1)?.text.match(/Your code: (\d{6})/)?.[1];
    ok(asked.status === 200 && !!code, 'a suspended address is still sent a code (the answer never says who is suspended)');
    const pre = (asked.headers.get('set-cookie') || '').match(/__Host-decks_pre=([^;]+)/)?.[1];
    const c = await post(null, '/api/auth/code', { email: 'susp@example.com', code }, { Cookie: `__Host-decks_pre=${pre}` });
    const cj = await c.json();
    ok(c.status === 403 && cj.error === 'suspended' && !(c.headers.get('set-cookie') || '').includes('__Host-decks_session=') && (await sql`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${victim.id} AND revoked_at IS NULL`)[0].n === 0, 'sign in by emailed code: refused after the code is proved, no session, and the sign-in screen can say "This account is unavailable"');
    // the other methods end in the same place
    const fake = { headers: { 'user-agent': UA, cookie: '' } };
    const tried = [];
    for (const m of ['email', 'google', 'passkey']) { try { await beginSession(fake, 'susp@example.com', m); tried.push('signed in'); } catch (e) { tried.push(e.code); } }
    ok(tried.join() === 'SUSPENDED,SUSPENDED,SUSPENDED', 'Google, passkey and email all finish in beginSession, which refuses a suspended account');
    const src = ['lib/google.js', 'api/auth/passkey/[step].js', 'api/auth/[action].js', 'lib/auth.js'].map((f) => readFileSync(f, 'utf8')).join('\n');
    ok(/SUSPENDED/.test(readFileSync('lib/google.js', 'utf8')) && /isSuspended/.test(readFileSync('api/auth/passkey/[step].js', 'utf8')) && /error: 'suspended'/.test(readFileSync('api/auth/[action].js', 'utf8')) && /This account is unavailable\. Contact contact@brightkumedzro\.com\./.test(readFileSync('public/js/editor/account.js', 'utf8')) && /suspended_at/.test(src), 'each sign-in route handles it, and the screen says "This account is unavailable. Contact contact@brightkumedzro.com."');
    ok((await sql`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${victim.id} AND revoked_at IS NULL`)[0].n === 0, 'no method left a session behind');
    // their decks stay up
    const vd = await makeDeck(owner, 'Stays up', 'link_view');
    await sql`UPDATE decks SET owner_id = ${victim.id} WHERE id = ${vd}`;
    ok((await get(null, `/d/${vd}`)).status === 200, 'their shared decks stay up unless they are taken down separately');
    // unsuspend
    const un = await (await post(admin, `/api/admin/users/${victim.id}/unsuspend`)).json();
    ok(un.ok && (await sql`SELECT suspended_at FROM users WHERE id = ${victim.id}`)[0].suspended_at === null && (await auditRows('admin.action.unsuspend')).length === 1, 'unsuspend clears it and is logged');
    await reset();
    const s2 = await beginSession(fake, 'susp@example.com', 'email');
    ok(!!s2.cookie, 'and they can sign in again');
    ok((await get(admin, '/api/auth/me').then((x) => x.json())).admin === true, 'sanity: the admin is still the admin');
  }

  console.log('the early-access list');
  {
    const none = await person('newcomer@example.com');
    ok(!(await canSignIn('newcomer@example.com')) && (await canSignIn('envlisted@example.com')), 'before: a stranger cannot sign in, an address in ALLOWED_OWNERS can');
    ok((await post(admin, '/api/admin/access/add', { email: 'not an email' })).status === 400 && (await post(admin, '/api/admin/access/add', { email: 'envlisted@example.com' })).status === 409, 'a bad address is refused, and one already set in Vercel is not added twice');
    const r = await post(admin, '/api/admin/access/add', { email: '  Newcomer@Example.COM ' });
    ok(r.status === 200 && (await sql`SELECT email FROM allowed_emails`).map((x) => x.email).includes('newcomer@example.com') && (await post(admin, '/api/admin/access/add', { email: 'newcomer@example.com' })).status === 409, 'adding lowercases it, and a second add says so');
    ok((await canSignIn('newcomer@example.com')) && (await allowedAny('newcomer@example.com')) && (await get(none, '/api/auth/me').then((x) => x.json())).owner === true, 'it is consulted for signing in and for owner powers at once');
    const a = await (await get(admin, '/api/admin/access')).json();
    ok(a.database.some((x) => x.email === 'newcomer@example.com') && a.env.includes('envlisted@example.com') && a.open === false, 'the page shows the database list and the list set in Vercel');
    ok((await post(admin, '/api/admin/access/remove', { email: 'envlisted@example.com' })).status === 409 && (await canSignIn('envlisted@example.com')), 'an address set in Vercel cannot be removed here');
    ok((await post(admin, '/api/admin/access/remove', { email: 'nobody@example.com' })).status === 404, 'removing an address that is not there is a 404');
    ok((await post(admin, '/api/admin/access/remove', { email: 'newcomer@example.com' })).status === 200 && !(await canSignIn('newcomer@example.com')) && (await get(none, '/api/auth/me').then((x) => x.json())).owner === false, 'removing takes effect at once, even for a signed-in session');
    const rows = [...(await auditRows('admin.action.access_added')), ...(await auditRows('admin.action.access_removed'))];
    ok(rows.length === 2 && rows.every((x) => !/@/.test(JSON.stringify(x)) && x.target_kind === 'access' && x.target_id === hmac('newcomer@example.com', 'access').slice(0, 16) && x.target_id !== short('newcomer@example.com')), 'the log shows an add and a remove, with a KEYED id (an HMAC, not a guessable hash) and never the address');
    { const fn = readFileSync('lib/auth.js', 'utf8').split('export async function allowedAny')[1].split('export async function isSuspended')[0]; ok(fn.indexOf('allowed_emails') > 0 && fn.indexOf('allowed_emails') < fn.indexOf('allowed(e)'), 'canSignIn always asks the database before looking at ALLOWED_OWNERS (no timing difference between the two)'); }
    await sql`DELETE FROM sessions WHERE user_id = ${none.id}`;
  }

  console.log('the Pro list');
  {
    await sql`INSERT INTO pro_waitlist (user_id) VALUES (${alice.id}), (${bob.id}) ON CONFLICT DO NOTHING`;
    const p = await (await get(admin, '/api/admin/pro')).json();
    ok(p.total === 2 && p.people.some((x) => x.email === 'alice@example.com'), 'the Pro list is shown');
    const x = await (await post(admin, '/api/admin/pro/export')).json();
    ok(/^name,email,joined/.test(x.csv) && x.count === 2 && (await auditRows('admin.export')).some((r) => r.details.kind === 'pro_list'), 'it can be downloaded as CSV, and that is logged');
    ok((await post(admin, '/api/admin/pro/remove', { id: bob.id })).status === 200 && (await sql`SELECT count(*)::int AS n FROM pro_waitlist`)[0].n === 1 && (await auditRows('admin.action.pro_removed')).length === 1 && (await post(admin, '/api/admin/pro/remove', { id: bob.id })).status === 404 && (await post(admin, '/api/admin/pro/remove', { id: 'x' })).status === 400, 'an entry can be removed (once), and is logged');
  }

  console.log('content: links off, take-down, restore');
  {
    const open = await makeDeck(owner, 'Visible to anyone', 'link_view');
    await post(owner, `/api/decks/${open}/members`, { emails: ['alice@example.com'], role: 'view', notify: false });
    const link = (await (await post(owner, `/api/decks/${open}/links`, { name: 'Investors' })).json()).link;
    ok((await get(null, `/d/${open}`)).status === 200 && (await get(null, `/d/${open}/${link.token}`)).status === 200, 'before: the general link and the named link both open the deck');
    const lo = await (await post(admin, `/api/admin/decks/${open}/links-off`)).json();
    const [dk] = await sql`SELECT general_access FROM decks WHERE id = ${open}`;
    ok(lo.ok && lo.general === true && lo.links === 1 && dk.general_access === 'restricted' && (await sql`SELECT enabled FROM deck_links WHERE deck_id = ${open}`)[0].enabled === false, 'links off: the general link is Restricted and every named link is disabled');
    ok((await get(null, `/d/${open}`)).status === 404 && (await get(null, `/d/${open}/${link.token}`)).status === 410, 'the links stop working at once (the named one says it is turned off)');
    ok((await get(alice, `/d/${open}`)).status === 200, 'people invited by email keep their access');
    ok((await auditRows('admin.action.links_off')).at(-1).details.count === 2, 'logged with how many switches it turned off');

    // take down
    const shared = await makeDeck(owner, 'Will be taken down', 'link_view');
    await post(owner, `/api/decks/${shared}/members`, { emails: ['alice@example.com'], role: 'edit', notify: false });
    ok((await post(admin, `/api/admin/decks/${shared}/takedown`, { reason: 'nonsense' })).status === 400, 'a take-down needs one of the listed reasons');
    const td = await (await post(admin, `/api/admin/decks/${shared}/takedown`, { reason: 'copyright' })).json();
    ok(td.ok && (await sql`SELECT taken_down_reason FROM decks WHERE id = ${shared}`)[0].taken_down_reason === 'copyright' && JSON.stringify((await auditRows('admin.action.takedown')).at(-1).details) === '{"reason":"copyright"}', 'take down: marked with its reason, logged as an enum');
    const anon = await get(null, `/d/${shared}`), anonText = await anon.text();
    ok(anon.status === 404 && /This deck isn&#39;t available/.test(anonText) && !/Will be taken down/.test(anonText) && !/mailto:/.test(anonText), 'a viewer with the link sees the neutral "This deck isn\'t available" page, with no title and no contact');
    const member = await get(alice, `/d/${shared}`);
    ok(member.status === 404 && /This deck isn&#39;t available/.test(await member.text()), 'an invited member (even an editor) sees the same page');
    ok((await get(alice, `/api/decks/${shared}`)).status === 404 && (await get(alice, `/api/decks/${shared}/updates?since=0`)).status === 404, 'and the API says 404 to them');
    ok(!(await (await get(alice, '/api/decks?scope=shared')).json()).decks.some((d) => d.id === shared), 'it is not in their "Shared with me"');
    ok((await get(null, `/api/a/${shared}/${AID}.webp`)).status === 404, 'the images are not served to a viewer');
    ok((await (await start(shared)).json()).track === false, 'a view of it is not recorded');
    const own = await get(owner, `/d/${shared}`), ownText = await own.text();
    ok(own.status === 404 && /This deck was taken down/.test(ownText) && /mailto:contact@brightkumedzro\.com/.test(ownText), 'the owner sees a banner saying it was taken down, with the contact address');
    const meta = await (await get(owner, `/api/decks/${shared}`)).json();
    ok(meta.takenDown === true && meta.role === 'view', 'the editor learns it from the deck\'s details (and is read only)');
    ok((await (await get(owner, '/api/decks')).json()).decks.find((d) => d.id === shared)?.takenDown === true, 'the owner\'s list marks it');
    const doc = new Y.Doc(); applyJson(doc, deckJson('Edited after'));
    ok((await fetch(`${URL0}/api/decks/${shared}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) })).status === 403 && (await req(owner, 'PATCH', `/api/decks/${shared}`, { general: 'link_view' })).status === 403, 'the owner cannot edit or re-share it while it is down');
    ok((await get(null, `/d/${shared}/${'a'.repeat(28)}`)).status === 404, 'a link token does not get around it');
    // restore
    ok((await post(admin, `/api/admin/decks/${shared}/restore`)).status === 200 && (await sql`SELECT taken_down_at FROM decks WHERE id = ${shared}`)[0].taken_down_at === null && (await auditRows('admin.action.restore')).length === 1, 'restore clears it and is logged');
    ok((await get(null, `/d/${shared}`)).status === 200 && (await get(alice, `/api/decks/${shared}`)).status === 200 && (await get(owner, `/api/decks/${shared}`).then((r) => r.json())).role === 'owner', 'after a restore the deck is back for viewers, members and the owner');
  }

  console.log('"Open for support": a reason, a record, 15 minutes');
  {
    const priv = await makeDeck(owner, 'Confidential merger plan', 'restricted');
    const d1 = await (await get(admin, `/api/admin/decks/${priv}`)).json();
    const list = await (await get(admin, '/api/admin/decks')).json();
    ok(!JSON.stringify(d1).includes('Confidential merger plan') && !JSON.stringify(list).includes('Confidential merger plan'), 'a private deck\'s title is in neither the list nor the deck\'s page');
    ok(d1.owner.email === 'owner@example.com' && d1.slides === 2 && d1.general === 'restricted' && d1.effects.used.some((e) => e.id === 'flip' && e.pro) && d1.support === null && d1.storage.dataBytes > 0, 'the deck\'s page shows owner, slide count, sharing, effects (with Pro marked), size, and that support access is closed');
    ok((await get(admin, `/api/admin/decks/${priv}/preview`)).status === 403 && (await get(admin, `/api/admin/decks/${priv}/image/${AID}.webp`)).status === 404, 'without an open window there is no preview and no image');
    const open = (body) => post(admin, `/api/admin/decks/${priv}/open`, body);
    ok((await open({ category: 'support', reason: 'too short' })).status === 400 && (await open({ category: 'support', reason: 'x'.repeat(501) })).status === 400 && (await open({ category: 'nonsense', reason: 'A good enough reason here' })).status === 400 && (await open({ reason: 'A good enough reason here' })).status === 400, 'a reason must be 10 to 500 characters and a category is required');
    ok((await adminRows()).filter((r) => r.action === 'admin.deck_opened').length === 0 && (await sql`SELECT count(*)::int AS n FROM admin_access_reasons`)[0].n === 0, 'a refused request records nothing');
    const reason = 'Owner wrote in: slide 2 will not load for the client';
    const t0 = Date.now(), o = await (await open({ category: 'support', reason })).json();
    ok(o.ok && Math.abs(Date.parse(o.until) - t0 - 15 * 60_000) < 5000, 'the window is 15 minutes');
    const [ar] = await auditRows('admin.deck_opened').then((r) => r.slice(-1));
    ok(ar.deck_id === priv && JSON.stringify(ar.details) === JSON.stringify({ category: 'support', reason_len: reason.length }) && !JSON.stringify(ar).includes('slide 2'), 'the log row holds the category and the reason\'s length, not the reason');
    const [rr] = await sql`SELECT * FROM admin_access_reasons WHERE audit_id = ${ar.id}`;
    ok(rr && rr.reason === reason && rr.admin_id === admin.id && rr.deck_id === priv && rr.category === 'support', 'the reason itself is in admin_access_reasons, linked to that log row');
    const pv = await (await get(admin, `/api/admin/decks/${priv}/preview`)).json();
    ok(pv.title === 'Confidential merger plan' && pv.slides.length === 2 && pv.slides[1].lines[0] === 'Second line of text' && pv.slides[0].image === `${AID}.webp` && !JSON.stringify(pv).includes('private speaker notes'), 'now the title and the slides are shown (not the speaker notes)');
    const img = await get(admin, `/api/admin/decks/${priv}/image/${AID}.webp`);
    ok(img.status === 200 && /image\/webp/.test(img.headers.get('content-type')) && /sandbox/.test(img.headers.get('content-security-policy')) && (await get(admin, `/api/admin/decks/${priv}/image/${'0'.repeat(32)}.webp`)).status === 404, 'its images are served read only, sandboxed');
    ok((await get(admin2, `/api/admin/decks/${priv}/preview`)).status === 403, 'another admin does not get through on this admin\'s window');
    ok((await auditRows('admin.view')).some((r) => r.details.section === 'deck_preview' && r.deck_id === priv), 'looking at the preview is itself logged');
    const hist = await (await get(admin, `/api/admin/audit?deck=${priv}`)).json();
    ok(hist.rows.some((r) => r.action === 'admin.deck_opened' && r.reason === reason), 'the deck\'s History shows the opening with its reason (to admins only)');
    await sql`UPDATE admin_access_reasons SET expires_at = now() - interval '1 minute' WHERE deck_id = ${priv}`;
    ok((await get(admin, `/api/admin/decks/${priv}/preview`)).status === 403 && (await get(admin, `/api/admin/decks/${priv}/image/${AID}.webp`)).status === 404 && (await get(admin, `/api/admin/decks/${priv}`).then((r) => r.json())).support === null, 'after 15 minutes the preview and the images close again');
  }

  console.log('delete account and data');
  {
    const doomed = await person('doomed@example.com', { name: 'Dee Doomed' });
    await sql`INSERT INTO allowed_emails (email) VALUES ('doomed@example.com')`;
    const d = await makeDeck(doomed, 'Doomed deck', 'restricted');
    ok((await post(admin, `/api/admin/users/${doomed.id}/delete`, { email: 'someone.else@example.com' })).status === 400 && (await post(admin, `/api/admin/users/${doomed.id}/delete`, {})).status === 400, 'the typed address must be the account\'s own');
    ok((await post(admin, `/api/admin/users/${admin.id}/delete`, { email: 'admin@example.com' })).status === 409 && (await post(admin, `/api/admin/users/${admin2.id}/delete`, { email: 'admin2@example.com' })).status === 409, 'an admin account cannot be deleted from here');
    ok((await sql`SELECT count(*)::int AS n FROM users WHERE id = ${doomed.id}`)[0].n === 1, 'nothing was deleted by those');
    await post(doomed, `/api/decks/${d}/members`, { emails: ['invitee-secret@example.org'], role: 'view', notify: false });
    const ex = await post(admin, `/api/admin/users/${doomed.id}/export`);
    const exj = await ex.json();
    ok(ex.status === 200 && exj.format === 'decks-admin-export-1' && exj.account.email === 'doomed@example.com' && exj.decks.length === 1 && exj.decks[0].id === d && exj.decks[0].people === 1 && exj.decks[0].slides === 2 && (await auditRows('admin.export')).some((r) => r.details.kind === 'user_data' && r.target_id === doomed.id), 'export a person\'s data: the same file they get themselves, and the export is logged');
    ok(!/Doomed deck|private speaker notes|Second line of text|invitee-secret|example.org/.test(JSON.stringify(exj)) && !('content' in (exj.decks[0] || {})) && !('title' in (exj.decks[0] || {})) && /Profile/.test(exj.note), 'the admin export holds no title, no slide text, no speaker notes and no other person’s address (members are counted); it points to the person’s own download');
    ok(/Need everything, including slides/.test(readFileSync('public/js/admin/users.js', 'utf8')), 'the page says where to get everything');
    const r = await post(admin, `/api/admin/users/${doomed.id}/delete`, { email: 'Doomed@Example.com' });
    const j = await r.json();
    ok(r.status === 200 && j.deleted === true && j.decks === 1, 'delete: done');
    ok((await sql`SELECT count(*)::int AS n FROM users WHERE id = ${doomed.id}`)[0].n === 0 && (await sql`SELECT count(*)::int AS n FROM decks WHERE id = ${d}`)[0].n === 0 && (await sql`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${doomed.id}`)[0].n === 0, 'the account, its decks and its sessions are gone');
    const [dl] = await auditRows('admin.action.delete_account').then((x) => x.slice(-1));
    ok(dl.actor_user_id === admin.id && /^deleted user #/.test(dl.target_id) && (await sql`SELECT 1 FROM audit_log WHERE action = 'account.deleted'`).length >= 1, 'the log row stays, with the person turned into "deleted user #…" and the admin still named');
    const ah = await (await get(admin, '/api/admin/audit?action=admin.*')).json();
    ok(ah.rows.some((x) => x.action === 'admin.action.delete_account' && /^deleted user #/.test(x.target.label)), 'the Audit page shows the anonymised label for the deleted account');
  }

  console.log('audit: filters, pages, CSV, names');
  {
    for (let i = 0; i < 60; i++) await sql`INSERT INTO audit_log (actor_user_id, actor_kind, action, target_kind, target_id, details, at) VALUES (${alice.id}, 'user', 'deck.renamed', 'deck', 'AAAAAAAAAAAAAAAA', '{}'::jsonb, now() - (${i} || ' minutes')::interval)`;
    const p1 = await (await get(admin, '/api/admin/audit')).json();
    ok(p1.rows.length === 50 && p1.next > 0 && p1.rows[0].id > p1.rows[49].id && p1.actions.includes('admin.view'), 'newest first, 50 a page, a cursor for older entries, and the list of actions for the filter');
    const p2 = await (await get(admin, '/api/admin/audit?before=' + p1.next)).json();
    ok(p2.rows.length > 0 && p2.rows.every((r) => r.id < p1.next), 'the next page starts after the cursor');
    const byPerson = await (await get(admin, '/api/admin/audit?person=alice')).json();
    ok(byPerson.rows.length >= 50 && byPerson.rows.every((r) => r.actor.email === 'alice@example.com' || r.target?.email === 'alice@example.com'), 'filter by person (name or email): their actions and what was done to them');
    ok(byPerson.rows[0].actor.name === 'Alice A', 'actors are shown by their current name and email');
    ok((await (await get(admin, `/api/admin/audit?user=${alice.id}`)).json()).rows.length >= 50 && (await (await get(admin, '/api/admin/audit?person=nobody-at-all')).json()).rows.length === 0, 'by id too; a name nobody has shows nothing');
    const byAct = await (await get(admin, '/api/admin/audit?action=deck.renamed')).json();
    ok(byAct.rows.length === 50 && byAct.rows.every((r) => r.action === 'deck.renamed'), 'filter by action');
    const adminOnly = await (await get(admin, '/api/admin/audit?action=admin.*')).json();
    ok(adminOnly.rows.length > 5 && adminOnly.rows.every((r) => r.action.startsWith('admin.')), 'filter: everything an admin did');
    const today = new Date().toISOString().slice(0, 10), longAgo = '2001-01-01';
    ok((await (await get(admin, `/api/admin/audit?from=${today}&to=${today}`)).json()).rows.length > 0 && (await (await get(admin, `/api/admin/audit?from=${longAgo}&to=${longAgo}`)).json()).rows.length === 0 && (await (await get(admin, '/api/admin/audit?from=garbage&to=junk')).json()).rows.length > 0, 'filter by date range (a bad date is ignored)');
    ok((await (await get(admin, `/api/admin/audit?deck=AAAAAAAAAAAAAAAA`)).json()).rows.length >= 50, 'filter by deck');
    const before = (await auditRows('admin.export')).length;
    const x = await (await post(admin, '/api/admin/audit/export', { action: 'deck.renamed' })).json();
    ok(/^when,who,action,target,deck,details,support_reason,country,device/.test(x.csv) && x.count >= 60 && x.csv.split('\r\n').length === x.count + 2 && /Alice A <alice@example\.com>/.test(x.csv) && (await auditRows('admin.export')).length === before + 1, 'the audit CSV: a header, a row each, the actor by name and address, and the download is logged');
  }

  console.log('no address or content in the admin rows');
  {
    const rows = await adminRows();
    const bad = rows.filter((r) => /@|Confidential|merger|slide 2|Doomed/i.test(JSON.stringify(r.details) + r.target_id));
    ok(rows.length > 30 && bad.length === 0, `${rows.length} admin rows: none has an email, a name, a title or typed text in its details or target`);
    ok(cleanDetails('admin.deck_opened', { category: 'support', reason_len: 5, reason: 'secret', email: 'a@b.co' }) && JSON.stringify(cleanDetails('admin.deck_opened', { category: 'support', reason_len: 5, reason: 'secret', email: 'a@b.co' })) === '{"category":"support","reason_len":5}' && JSON.stringify(cleanDetails('admin.action.suspend', { reason: 'free text' })) === '{}', 'the allow-list drops free text and addresses from every admin action');
    ok(Object.keys(ACTIONS).filter((a) => a.startsWith('admin.')).length >= 16, 'every admin action is a known, allow-listed action');
  }

  console.log('System: emails, scheduled jobs, errors, limits, size');
  {
    await sql`DELETE FROM email_log`;
    await reset();
    await post(null, '/api/auth/request', { email: 'alice@example.com' });
    await post(null, '/api/auth/request', { email: 'stranger-not-an-account@example.org' });   // never allowed: no mail is sent
    await post(null, '/api/auth/request', { email: 'envlisted@example.com' });
    const em = await sql`SELECT e.*, u.email FROM email_log e LEFT JOIN users u ON u.id = e.to_user_id ORDER BY e.id`;
    ok(em.length === 2 && em.every((x) => x.kind === 'sign_in' && x.status === 'sent'), 'every email sent is logged, by kind and outcome (the one that was never sent is not)');
    const toAlice = em.find((x) => x.email === 'alice@example.com'), toNew = em.find((x) => !x.email);
    ok(toAlice.to_hash === null && toNew.to_user_id === null && /^[A-Za-z0-9_-]{22}$/.test(toNew.to_hash) && !JSON.stringify(em).includes('envlisted') && !JSON.stringify(em).includes('stranger-not-an'), 'an account is recorded by id; anybody else only by a keyed hash, never an address');
    __setMailer(async () => { throw new Error('resend 500'); });
    await post(null, '/api/auth/request', { email: 'alice@example.com' });
    __setMailer(async (m) => { dev.mails.push({ ...m, at: Date.now() }); return { id: 're_abc-123' }; });
    await reset(); await post(null, '/api/auth/request', { email: 'alice@example.com' });
    const st = await sql`SELECT status, provider_id FROM email_log ORDER BY id`;
    ok(st.at(-2).status === 'failed' && st.at(-1).status === 'sent' && st.at(-1).provider_id === 're_abc-123', 'a failed send is logged as failed; a provider id is kept when the provider gives one');
    __setMailer(async (m) => { dev.mails.push({ ...m, at: Date.now() }); });

    // cron
    const run = (p) => fetch(URL0 + p, { headers: { Authorization: 'Bearer a-long-enough-cron-secret-1' } });
    ok((await run('/api/cleanup')).status === 200 && (await run('/api/digest')).status === 200, 'both scheduled jobs run');
    const cr = await sql`SELECT * FROM cron_runs ORDER BY id`;
    ok(cr.map((r) => r.job).sort().join() === 'cleanup,digest' && cr.every((r) => r.ok && r.duration_ms >= 0 && typeof r.counts === 'object') && typeof cr.find((r) => r.job === 'cleanup').counts.purged === 'number' && typeof cr.find((r) => r.job === 'digest').counts.sent === 'number', 'each run leaves a row: job, start, duration, result and its counts');
    try { await recordCron('digest', async () => { throw new Error('nope'); }); } catch { /* expected */ }
    ok((await sql`SELECT ok FROM cron_runs WHERE job = 'digest' ORDER BY id DESC LIMIT 1`)[0].ok === false, 'a job that throws is recorded as failed, and the error still reaches the caller');

    // errors
    await logError('decks', 502, Object.assign(new Error('duplicate key (email)=(someone@private.example) token ' + 'A'.repeat(40) + ' body {"x":1}'), { name: 'DatabaseError' }));
    const [le] = await sql`SELECT * FROM error_log ORDER BY id DESC LIMIT 1`;
    ok(le.route === 'decks' && le.status === 502 && le.class === 'DatabaseError' && !/someone@private|AAAAAAAAAA/.test(le.message) && /\[email\]/.test(le.message) && /\[token\]/.test(le.message) && le.message.length <= 200, 'an error row keeps route, status, class and a short message with addresses and tokens removed');
    const n0 = (await sql`SELECT count(*)::int AS n FROM error_log`)[0].n;
    ok(scrub('word '.repeat(100)).length === 200 && (await logError('Bad Route!', 500, new Error('x'))) === undefined && (await sql`SELECT count(*)::int AS n FROM error_log`)[0].n === n0, 'messages are cut at 200 characters; a route that is not a plain word is not logged');
    const before = (await sql`SELECT count(*)::int AS n FROM error_log`)[0].n;
    await env({ SESSION_SECRET: undefined }, async () => { await fetch(`${URL0}/api/decks`, { headers: { Cookie: owner.cookie } }); });
    const after = await sql`SELECT * FROM error_log ORDER BY id DESC LIMIT 1`;
    ok((await sql`SELECT count(*)::int AS n FROM error_log`)[0].n === before + 1 && after[0].route === 'decks' && after[0].status === 503 && !/owner@example/.test(after[0].message), 'a real failure inside an API handler (no signing key) is written from its top-level catch');

    await reset(); await get(admin, '/api/admin/overview');
    const sys = await (await get(admin, '/api/admin/system')).json();
    ok(sys.email.recent.length >= 3 && sys.email.counts.some((c) => c.kind === 'sign_in' && c.status === 'failed'), 'the System page shows the email log and its counts');
    ok(sys.cron.last.map((r) => r.job).sort().join() === 'cleanup,digest' && sys.cron.recent.length >= 3, 'and the last run of each job');
    ok(sys.database.bytes > 100000 && sys.database.tables.find((t) => t.name === 'users').rows > 5 && sys.database.tables.some((t) => t.name === 'audit_log'), 'the database size and its main tables\' row counts');
    ok(sys.limits.buckets.some((b) => b.name === 'adm' && b.uses >= 1) && sys.limits.buckets.every((b) => /^[A-Za-z_]+$/.test(b.name)), 'rate-limit buckets are named by their limit (never by an address)');
    ok(sys.errors.recent.length >= 2 && sys.errors.last24h.some((r) => r.route === 'decks'), 'recent errors, and how many per route in the past day');
    ok(!/@/.test(JSON.stringify(sys.errors)) && !/@/.test(JSON.stringify(sys.limits)) && !/@/.test(JSON.stringify(sys.database)), 'no address anywhere in errors, limits or the database figures');
    ok((await (await get(admin, '/api/admin/events?days=30')).json()).events.length > 0, 'the product events explorer answers');

    // retention
    await sql`INSERT INTO email_log (kind, status, sent_at) VALUES ('digest', 'sent', now() - interval '100 days')`;
    await sql`INSERT INTO cron_runs (job, started_at, duration_ms, ok) VALUES ('cleanup', now() - interval '100 days', 5, true)`;
    await sql`INSERT INTO error_log (route, status, at) VALUES ('old', 500, now() - interval '40 days')`;
    await sql`INSERT INTO admin_access_reasons (deck_id, category, reason, created_at, expires_at) VALUES ('AAAAAAAAAAAAAAAA', 'support', 'an old reason for opening', now() - interval '25 months', now() - interval '25 months')`;
    await sql`INSERT INTO activity_days (user_id, day, kind) VALUES (${alice.id}, (now() AT TIME ZONE 'utc')::date - 800, 'seen')`;
    const keepReasons = (await sql`SELECT count(*)::int AS n FROM admin_access_reasons WHERE created_at > now() - interval '1 day'`)[0].n;
    const c = await cleanupAccounts();
    ok(c.emails === 1 && c.crons === 1 && c.errors === 1 && c.reasons === 1 && c.days === 1, 'the daily clean-up removes email_log after 90 days, cron_runs after 90, error_log after 30, access reasons after 24 months, and old activity days');
    ok((await sql`SELECT count(*)::int AS n FROM email_log`)[0].n >= 3 && (await sql`SELECT count(*)::int AS n FROM error_log`)[0].n >= 2 && (await sql`SELECT count(*)::int AS n FROM admin_access_reasons WHERE created_at > now() - interval '1 day'`)[0].n === keepReasons, 'and keeps the recent ones');
  }

  console.log('fail closed, and a database failure tells a stranger nothing');
  {
    await sql`ALTER TABLE audit_log ADD CONSTRAINT zz_no_export CHECK (action NOT IN ('admin.export', 'admin.view')) NOT VALID`;
    try {
      await reset();
      const ex = await post(admin, '/api/admin/users/export', {}); const exj = await ex.json();
      ok(ex.status === 503 && exj.error === 'retry' && !('csv' in exj), 'an export whose log row cannot be written returns no data (a retryable 503)');
      const ux = await post(admin, `/api/admin/users/${alice.id}/export`, {}); const uxj = await ux.json();
      ok(ux.status === 503 && !('account' in uxj) && (await post(admin, '/api/admin/pro/export')).status === 503 && (await post(admin, '/api/admin/audit/export', {})).status === 503, 'so do the person export, the Pro list export and the audit export');
      const n0 = (await sql`SELECT count(*)::int AS n FROM error_log WHERE route = 'admin-audit'`)[0].n;
      const view = await get(admin, '/api/admin/users');
      ok(view.status === 200 && (await sql`SELECT count(*)::int AS n FROM error_log WHERE route = 'admin-audit'`)[0].n === n0 + 1, 'a plain list is still shown when its log row fails, and the failure is written to error_log');
    } finally { await sql`ALTER TABLE audit_log DROP CONSTRAINT zz_no_export`; }
    const priv2 = await makeDeck(owner, 'Another private deck');
    await post(admin, `/api/admin/decks/${priv2}/open`, { category: 'support', reason: 'A good enough reason here' });
    await sql`ALTER TABLE audit_log ADD CONSTRAINT zz_no_prev CHECK (details->>'section' IS DISTINCT FROM 'deck_preview') NOT VALID`;
    try { const pv = await get(admin, `/api/admin/decks/${priv2}/preview`); ok(pv.status === 503 && !/Another private deck/.test(await pv.text()), 'the preview (content) is withheld when its log row cannot be written'); }
    finally { await sql`ALTER TABLE audit_log DROP CONSTRAINT zz_no_prev`; }
    ok((await get(admin, `/api/admin/decks/${priv2}/preview`)).status === 200, 'and works again once it can');
    // a database failure: strangers still get the plain 404, never a JSON 502
    const real = dev.sql; __setSql(async () => { throw new Error('db down'); });
    const x = await get(owner, '/api/admin/overview'), y = await get(null, '/admin');
    __setSql(real); await db();
    ok(x.status === 404 && (await x.text()) === NOT_FOUND_HTML && y.status === 404, 'when the database is down a non-admin still gets the plain 404');
    ok(/max-age=0, must-revalidate/.test(x.headers.get('cache-control') || '') && (x.headers.get('content-type') || '').includes('text/html'), 'with the static page’s cache header and content type');
  }

  console.log('effects are counted by every edit, and the rest by the clean-up');
  {
    const d = await makeDeck(owner, 'Effects deck');
    const [row] = await sql`SELECT effects FROM decks WHERE id = ${d}`;
    ok(row.effects.t.flip === 1 && row.effects.t.fade === 1 && row.effects.f.pulse === 1, 'a saved edit stores how many slides use each transition and focus step on the deck row');
    await sql`UPDATE decks SET effects = NULL WHERE id = ${d}`;
    const fx = await post(admin, '/api/admin/effects/count');
    const fj = await fx.json();
    ok(fj.ok && fj.counted >= 1 && (await sql`SELECT effects FROM decks WHERE id = ${d}`)[0].effects.t.flip === 1 && (await auditRows('admin.action.effects_counted')).length === 1, 'decks that were never counted are counted from their documents, a few at a time, from the page or the clean-up');
    const u = await (await get(admin, '/api/admin/overview')).json();
    ok(u.effects.counted === u.effects.decks && u.effects.transitions.find((t) => t.id === 'flip').pro === true, 'the Overview then shows them all counted');
  }

  console.log('activity and plan columns');
  {
    const act = await sql`SELECT kind, count(*)::int AS n FROM activity_days WHERE user_id = ${owner.id} GROUP BY kind`;
    ok(act.some((x) => x.kind === 'made') && act.some((x) => x.kind === 'seen'), 'using the app and editing a deck write their activity day (once a day each)');
    const [pl] = await sql`SELECT plan, plan_until FROM users WHERE id = ${owner.id}`;
    ok(pl.plan === 'free' && pl.plan_until === null, 'users.plan is "free" for everyone and plan_until is empty, ready for billing');
    await sql`UPDATE users SET plan = 'pro' WHERE id = ${owner.id}`;
    let bad = false; try { await sql`UPDATE users SET plan = 'platinum' WHERE id = ${owner.id}`; } catch { bad = true; }
    await sql`UPDATE users SET plan = 'free' WHERE id = ${owner.id}`;
    ok(bad, 'only free, pro and pitch_pass are plans');
    const detail = await (await get(admin, `/api/admin/users/${owner.id}`)).json();
    ok(detail.user.plan === 'Free' && detail.decks.length >= 1 && Array.isArray(detail.sessions) && Array.isArray(detail.passkeys) && detail.activity.length === 13 && !JSON.stringify(detail.decks).match(/title/i), 'a person\'s page: plan, decks (no titles), devices, passkeys, 13 weeks of activity');
  }

  console.log('the screens');
  {
    const th = readFileSync('public/css/theme.css', 'utf8');
    ok(th.includes('scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent') && th.includes('::-webkit-scrollbar-thumb') && th.includes('forced-colors: active') && th.includes('dk-page') && ['lib/pages.js', 'api/d.js', 'public/presenter.html', 'public/index.html', 'public/signin.html', 'public/privacy.html', 'lib/adminpage.js'].every((f) => readFileSync(f, 'utf8').includes('/css/theme.css')), 'every page, including the server-rendered ones and the admin pages, loads the shared theme with its scrollbar styling (thin, themed, system scrollbars in forced colours and on the viewer stage)');

    const read = (f) => readFileSync(f, 'utf8');
    const ui = ['app', 'common', 'charts', 'overview', 'money', 'users', 'decks', 'audit', 'system', 'access'].map((n) => read(`public/js/admin/${n}.js`)).join('\n');
    ok(!/<select|createElement\('select'\)|\balert\(|\bconfirm\(|\bprompt\(/.test(ui.replace(/confirmDialog\(/g, '')), 'no native select and no alert, confirm or prompt in the dashboard');
    ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(/.test(ui), 'nothing from the server is put in the page as HTML');
    ok(/Billing isn’t live yet/.test(read('public/js/admin/money.js')) && /Available when billing launches/.test(read('public/js/admin/users.js')), 'the Money page says billing is not live; plan actions say when they will be available');
    const v = JSON.parse(read('vercel.json'));
    ok(v.rewrites.some((r) => r.source === '/api/admin/:path*') && v.rewrites.some((r) => r.source === '/admin') && v.rewrites.some((r) => r.source === '/admin/:path*'), 'vercel.json routes /admin and /api/admin to the one function');
    ok(/script-src 'self'/.test(JSON.stringify(v.headers)) && !/admin/.test(JSON.stringify(v.headers)), 'the CSP is the one for every page: nothing special for the dashboard');
    const FB = 'https://feedback.brightkumedzro.com', csp = async (who, p) => (await get(who, p)).headers.get('content-security-policy') || '';
    const withFb = [], without = [];
    for (const p of ['/', '/e/AAAAAAAAAAAAAAAA', '/e/AAAAAAAAAAAAAAAA/analytics', '/account', '/signin']) withFb.push(await csp(null, p));
    for (const p of ['/presenter', '/privacy', '/terms', '/no-such-page', '/d/AAAAAAAAAAAAAAAA', '/accounts']) without.push(await csp(null, p));
    without.push(await csp(admin, '/admin'), await csp(admin, '/admin/users'));
    ok(withFb.every((c) => c.includes("script-src 'self' 'wasm-unsafe-eval' " + FB + ';') && c.includes("connect-src 'self' blob: " + FB + ';') && !/script-src[^;]*unsafe-inline/.test(c) && /frame-ancestors 'none'/.test(c)), 'the app pages (/, /e/…, analytics, /account, /signin) allow the Feedback host in script-src and connect-src only, with no unsafe-inline');
    ok(without.every((c) => !c.includes('feedback.brightkumedzro.com')) && without.slice(0, 5).every((c) => /script-src 'self'/.test(c)), 'the presenter, privacy and terms, unknown pages, the public viewer and the admin pages do not allow the Feedback host');
    const loaded = (f) => /feedback-embed.js/.test(read(f));
    ok(['public/index.html', 'public/signin.html'].every(loaded) && !['public/presenter.html', 'public/privacy.html', 'public/terms.html', 'public/404.html', 'lib/pages.js', 'api/d.js', 'lib/adminpage.js'].some(loaded), 'the loader is on the work pages and not on the viewer, presenter, admin or server-rendered pages');
    const emb = read('public/js/feedback-embed.js');
    ok(emb.includes('https://feedback.brightkumedzro.com/w.js') && emb.includes('logIeM0E_6tiJtyy') && emb.includes("createElement('script')") && read('public/css/ui.css').includes('--feedback-launcher') && read('public/css/ui.css').includes('--feedback-offset'), 'the loader injects the widget script with its public key; the CSS hooks lift it on phones and hide it over dialogs, menus and present mode');
    ok(!/null\)/.test(read('public/js/editor/analytics.js').split('\n').filter((l) => /d\.append\(/.test(l)).join('')) && /\.filter\(Boolean\)\)/.test(read('public/js/editor/analytics.js').split('\n').filter((l) => /d\.append\(/.test(l)).join('')), 'the visit dialog no longer appends a bare null (which wrote the word "null" into it)');
  }
} catch (e) { console.error('TEST CRASHED', e); fail++; } finally { await dev.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

async function start(id) { return fetch(`${URL0}/api/v`, { method: 'POST', headers: { ...J, 'User-Agent': UA }, body: JSON.stringify({ t: 'start', d: id, k: randomBytes(16).toString('base64url') }) }); }

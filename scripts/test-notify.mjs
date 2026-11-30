// How the owner hears about views (no browser): node scripts/test-notify.mjs
// The four modes (links, every, daily, off) and the migration from the old on/off switch, which events mail instantly in each mode, the daily summary
// (aggregation on a fixture, who gets one, idempotency, the batch cap, a failing mailer), the one-click unsubscribe (mode off) and the cron's authentication.
import { createHash, randomBytes } from 'node:crypto';
import { startDev } from './dev.mjs';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';
import { db } from '../lib/db.js';
import { __setMailer } from '../lib/mail.js';
import { modeOf } from '../lib/stats.js';
import { runDigests, digestDecks, dayStart } from '../lib/digest.js';
import { digestEmail } from '../lib/emails.js';
import { MODES, isMode } from '../public/js/doc/notify.js';
import { counterOf } from '../lib/limits.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const PORT = +process.env.TEST_PORT || 3119, URL0 = `http://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'owner@example.com,second@example.com,third@example.com,fourth@example.com,quiet@example.com,fifth@example.com,sixth@example.com,seventh@example.com', OWNER_KEY: 'owner-key-owner-key-owner-key-1234' } });
const sql = dev.sql; await db();
const J = { 'Content-Type': 'application/json', Origin: URL0 };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const sha = (b) => createHash('sha256').update(b).digest('hex');
const reset = () => sql`DELETE FROM rate_limits`;
const IMG = WEBP(40, 30), AID = sha(IMG).slice(0, 32);
async function person(email) {
  const [u] = await sql`INSERT INTO users (email) VALUES (${email}) ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`;
  const raw = randomBytes(32).toString('base64url');
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${sha(raw)}, ${u.id}, now() + interval '1 day')`;
  return { email, id: u.id, cookie: `__Host-decks_session=${raw}` };
}
const call = (who, method, path, body) => fetch(URL0 + path, { method, headers: { ...J, ...(who ? { Cookie: who.cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const deckJson = (title) => ({ title, theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 40, h: 30, type: 'image/webp', size: IMG.length } },
  slides: [{ id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'fade', duration: 1000 }, steps: [], notes: '' }, { id: 's1', type: 'statement', lines: ['Second'], align: 'left', size: 'm', title: 'The pricing slide', hotspots: [], steps: [], transition: { effect: 'fade', duration: 800 }, notes: '' }] });
async function makeDeck(owner, title, { general = 'link_view', mode } = {}) {
  const id = (await (await call(owner, 'POST', '/api/decks', {})).json()).id;
  await fetch(`${URL0}/api/decks/${id}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
  const doc = new Y.Doc(); applyJson(doc, deckJson(title));
  await fetch(`${URL0}/api/decks/${id}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: owner.cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
  if (general !== 'restricted') await call(owner, 'PATCH', `/api/decks/${id}`, { general });
  if (mode) await call(owner, 'PATCH', `/api/decks/${id}/settings`, { mode });
  return id;
}
const key = () => randomBytes(16).toString('base64url');
const start = (id, extra = {}, body = {}) => fetch(`${URL0}/api/v`, { method: 'POST', headers: { ...J, 'User-Agent': UA, ...extra }, body: JSON.stringify({ t: 'start', d: id, k: key(), ...body }) });
const mailsTo = (to) => dev.mails.filter((m) => m.to === to);
const env = async (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};

try {
  const owner = await person('owner@example.com');

  console.log('the modes and the migration');
  {
    ok(MODES.map((m) => m.value).join() === 'links,every,daily,off' && MODES[0].label === 'Named links + daily summary' && MODES[1].label === 'Every new viewer' && MODES[2].label === 'Daily summary only' && MODES[3].label === 'Off', 'four modes, in the owner\'s words, the first is the default');
    ok(isMode('links') && !isMode('LINKS') && !isMode('') && !isMode(null) && !isMode({}), 'only the four exact names are modes');
    ok(modeOf(undefined) === 'links' && modeOf({ notify: true, notify_mode: null }) === 'links' && modeOf({ notify: false, notify_mode: null }) === 'off' && modeOf({ notify: false, notify_mode: 'every' }) === 'every' && modeOf({ notify: true, notify_mode: 'junk' }) === 'links', 'a deck with no row is "links"; a row without a mode follows the old switch (on: links, off: off)');
    // the migration statement, as db.js runs it, on rows made by the old code
    const a = await makeDeck(owner, 'Old on'), b = await makeDeck(owner, 'Old off');
    await sql`INSERT INTO deck_settings (deck_id, notify) VALUES (${a}, true) ON CONFLICT (deck_id) DO UPDATE SET notify = true, notify_mode = NULL`;
    await sql`INSERT INTO deck_settings (deck_id, notify) VALUES (${b}, false) ON CONFLICT (deck_id) DO UPDATE SET notify = false, notify_mode = NULL`;
    await sql`UPDATE deck_settings SET notify_mode = CASE WHEN notify THEN 'links' ELSE 'off' END WHERE notify_mode IS NULL`;
    const rows = Object.fromEntries((await sql`SELECT deck_id, notify_mode FROM deck_settings WHERE deck_id IN (${a}, ${b})`).map((r) => [r.deck_id, r.notify_mode]));
    ok(rows[a] === 'links' && rows[b] === 'off', 'migration: decks with emails on become "links", off become "off"');
    ok((await sql`SELECT notify_default FROM users WHERE id = ${owner.id}`)[0].notify_default === 'links', 'every account\'s default for new decks is "links"');
    const s = await (await call(owner, 'PATCH', `/api/decks/${a}/settings`, { notify: false })).json();
    ok(s.mode === 'off' && s.notify === false && (await sql`SELECT notify, notify_mode FROM deck_settings WHERE deck_id = ${a}`)[0].notify === false, 'the old boolean is still understood (and both columns agree)');
    ok((await call(owner, 'PATCH', `/api/decks/${a}/settings`, { mode: 'hourly' })).status === 400 && (await call(owner, 'PATCH', `/api/decks/${a}/settings`, { mode: 3 })).status === 400, 'an unknown mode is refused');
    ok((await (await call(owner, 'PATCH', `/api/decks/${a}/settings`, { mode: 'daily' })).json()).mode === 'daily', 'the owner sets a mode in Share');
    const other = await person('second@example.com');
    ok((await call(other, 'PATCH', `/api/decks/${a}/settings`, { mode: 'off' })).status === 404 || (await call(other, 'PATCH', `/api/decks/${a}/settings`, { mode: 'off' })).status === 403, 'somebody else cannot change it');
  }

  console.log('which events mail instantly, per mode');
  {
    const matrix = {};
    for (const mode of ['links', 'every', 'daily', 'off']) {
      await reset();
      const id = await makeDeck(owner, `Deck ${mode}`, { mode });
      await call(owner, 'PATCH', `/api/decks/${id}/settings`, { askEmail: true, mode });
      const lk = (await (await call(owner, 'POST', `/api/decks/${id}/links`, { name: 'For Acme', askEmail: false })).json()).link;
      const token = lk.token || lk.url.split('/').pop();
      const m0 = () => mailsTo('owner@example.com').length;
      const log = { plain: 0, link1: 0, link2: 0, entered: 0 };
      // a plain viewer of the general link needs the gate (askEmail on the deck): first a viewer who entered an email
      let n = m0();
      const gate = await fetch(`${URL0}/api/v`, { method: 'POST', headers: { ...J, 'User-Agent': UA }, body: JSON.stringify({ t: 'gate', d: id, email: 'jane@acme.com' }) });
      await start(id, { Cookie: gate.headers.get('set-cookie').split(';')[0] }); log.entered = m0() - n;
      await call(owner, 'PATCH', `/api/decks/${id}/settings`, { askEmail: false }); await reset();
      n = m0(); await start(id); log.plain = m0() - n;
      n = m0(); await start(id, {}, { l: token }); log.link1 = m0() - n;
      n = m0(); await start(id, {}, { l: token }); log.link2 = m0() - n;
      matrix[mode] = log;
    }
    ok(JSON.stringify(matrix.links) === '{"plain":0,"link1":1,"link2":0,"entered":1}', `links (default): nothing for an ordinary view; the first open of a named link and an entered email are instant; the second open is not (${JSON.stringify(matrix.links)})`);
    ok(matrix.every.plain === 1 && matrix.every.entered === 1 && matrix.every.link1 === 1 && matrix.every.link2 === 1, `every: each new viewer (${JSON.stringify(matrix.every)})`);
    ok(Object.values(matrix.daily).every((x) => x === 0), 'daily: nothing instant');
    ok(Object.values(matrix.off).every((x) => x === 0), 'off: nothing');
    const lm = dev.mails.find((m) => m.to === 'owner@example.com' && /^For Acme opened Deck links$/.test(m.subject));
    ok(!!lm && /“For Acme”/.test(lm.text) && /api\/v\?u=/.test(lm.text) && /api\/v\?u=/.test(lm.html) && (lm.html.match(/<img[^>]*>/g) || []).every((t) => /email-mark/.test(t)), 'the link email: "<link name> opened <deck>", plain text and HTML, a one-click unsubscribe, only our logo as an image');
    const em = dev.mails.find((m) => m.to === 'owner@example.com' && /entered jane@acme\.com \(not verified\)/.test(m.text));
    ok(!!em && !em.subject.includes('jane') && /Everything else is in your daily summary/.test(em.text), 'an entered email keeps the "(not verified)" wording, owner only, and the address out of the subject');
    // the first open is claimed once, even in a mode that does not mail, so switching modes never reports an old link as new
    await reset();
    const id2 = await makeDeck(owner, 'Switch', { mode: 'daily' });
    const lk2 = (await (await call(owner, 'POST', `/api/decks/${id2}/links`, { name: 'Early', askEmail: false })).json()).link;
    await start(id2, {}, { l: lk2.token || lk2.url.split('/').pop() });
    await call(owner, 'PATCH', `/api/decks/${id2}/settings`, { mode: 'links' });
    const n2 = mailsTo('owner@example.com').length; await start(id2, {}, { l: lk2.token || lk2.url.split('/').pop() });
    ok(mailsTo('owner@example.com').length === n2 && (await sql`SELECT 1 FROM link_opened WHERE link_id = ${lk2.id}`).length === 1, 'a link opened while in "daily" is not "first" after switching to "links"');
    // per-deck cap still applies to instant mail
    await reset();
    const id3 = await makeDeck(owner, 'Busy', { mode: 'every' }), c0 = mailsTo('owner@example.com').length;
    for (let i = 0; i < 16; i++) await start(id3);
    ok(mailsTo('owner@example.com').length - c0 === 10, 'the per-deck daily cap on instant emails still holds (10)');
    // L2: gate spam cannot starve a real recipient's first named-link email, and a capped first open is not claimed
    await reset();
    const idc = await makeDeck(owner, 'Caps', { mode: 'links' });
    const lkA = (await (await call(owner, 'POST', `/api/decks/${idc}/links`, { name: 'Real recipient', askEmail: false })).json()).link, tokA = lkA.token || lkA.url.split('/').pop();
    const lkB = (await (await call(owner, 'POST', `/api/decks/${idc}/links`, { name: 'Second recipient', askEmail: false })).json()).link, tokB = lkB.token || lkB.url.split('/').pop();
    await call(owner, 'PATCH', `/api/decks/${idc}/settings`, { askEmail: true });
    const s0 = mailsTo('owner@example.com').length;
    for (let i = 0; i < 14; i++) { const g = await fetch(`${URL0}/api/v`, { method: 'POST', headers: { ...J, 'User-Agent': UA }, body: JSON.stringify({ t: 'gate', d: idc, email: `spam${i}@acme.test` }) }); await start(idc, { Cookie: g.headers.get('set-cookie').split(';')[0] }); }
    ok(mailsTo('owner@example.com').length - s0 === 10, 'L2: strangers entering emails use up the gate-entry budget (10)');
    await call(owner, 'PATCH', `/api/decks/${idc}/settings`, { askEmail: false });
    const s1 = mailsTo('owner@example.com').length; await start(idc, {}, { l: tokA });
    ok(mailsTo('owner@example.com').length === s1 + 1 && mailsTo('owner@example.com').at(-1).subject === 'Real recipient opened Caps' && (await sql`SELECT 1 FROM link_opened WHERE link_id = ${lkA.id}`).length === 1, 'L2: ...but the real recipient\'s first open of a named link still mails (its own budget) and is claimed');
    const cB = counterOf(`vnl:${idc}`, 86400_000); await sql`INSERT INTO rate_limits (key, win, n) VALUES (${cB.key}, ${cB.win}, 10) ON CONFLICT (key, win) DO UPDATE SET n = 10`;
    const s2 = mailsTo('owner@example.com').length; await start(idc, {}, { l: tokB });
    ok(mailsTo('owner@example.com').length === s2 && (await sql`SELECT 1 FROM link_opened WHERE link_id = ${lkB.id}`).length === 0, 'L2: a first open that the budget refuses is NOT claimed');
    await sql`DELETE FROM rate_limits WHERE key = ${cB.key}`;
    await start(idc, {}, { l: tokB });
    ok(mailsTo('owner@example.com').length === s2 + 1 && mailsTo('owner@example.com').at(-1).subject === 'Second recipient opened Caps' && (await sql`SELECT 1 FROM link_opened WHERE link_id = ${lkB.id}`).length === 1, 'L2: ...so the next open of that link is still the first, and mails');
  }

  console.log('the daily summary');
  {
    await reset(); dev.mails.length = 0; __setMailer(async (m) => { dev.mails.push({ ...m, at: Date.now() }); });
    const o2 = await person('third@example.com');
    const NOW = new Date('2026-12-03T07:00:00Z'), DAYSTART = dayStart(NOW), Y = new Date(+DAYSTART - 12 * 3600_000), TWO = new Date(+DAYSTART - 36 * 3600_000);
    const A = await makeDeck(o2, 'Alpha pitch', { mode: 'links' }), B = await makeDeck(o2, 'Beta update', { mode: 'every' }), C = await makeDeck(o2, 'Gamma notes', { mode: 'daily' }), D = await makeDeck(o2, 'Delta private', { mode: 'off' }), E = await makeDeck(o2, 'Epsilon old', { mode: 'links' });
    const visit = async (deck, id, { at = Y, key: k, ms = 10000, max = 1, link = null, slides = [['s0', 4000], ['s1', 6000]] } = {}) => {
      await sql`INSERT INTO visits (id, deck_id, link_name, visitor_key, n_slides, slide_ids, active_ms, max_slide, started_at) VALUES (${id}, ${deck}, ${link}, ${k}, 2, 's0 s1', ${ms}, ${max}, ${at.toISOString()}::timestamptz)`;
      let i = 0; for (const [sid, sms] of slides) { await sql`INSERT INTO visit_slides (visit_id, idx, slide_id, ms, ord) VALUES (${id}, ${i}, ${sid}, ${sms}, ${i})`; i++; }
    };
    await visit(A, 'va000000000000a1', { key: 'kA1kA1kA1kA1kA1kA1kA1k', ms: 10000, max: 1, link: 'For Acme' });
    await visit(A, 'va000000000000a2', { key: 'kA2kA2kA2kA2kA2kA2kA2k', ms: 30000, max: 0, slides: [['s0', 1000], ['s1', 9000]] });
    await visit(A, 'va000000000000a3', { key: 'kA1kA1kA1kA1kA1kA1kA1k', ms: 50000, max: 1, link: 'For Acme' });
    await visit(B, 'vb000000000000b1', { key: 'kB1kB1kB1kB1kB1kB1kB1k', ms: 2000, max: 1 });
    await visit(C, 'vc000000000000c1', { key: 'kC1kC1kC1kC1kC1kC1kC1k', ms: 2000, max: 1 });
    await visit(D, 'vd000000000000d1', { key: 'kD1kD1kD1kD1kD1kD1kD1k' });
    await visit(E, 've000000000000e1', { key: 'kE1kE1kE1kE1kE1kE1kE1k', at: TWO });   // two days ago: not in yesterday's window
    const q = await db();
    const decks = await digestDecks(q, o2.id, new Date(+DAYSTART - 86400_000), DAYSTART);
    const da = decks.find((d) => d.id === A);
    ok(decks.length === 3 && !decks.some((d) => d.id === D || d.id === E), 'modes links, every and daily are summarised; "off" and decks with no views yesterday are not');
    ok(da.opens === 3 && da.viewers === 2 && da.medianMs === 30000 && da.completed === 2 && da.links.join() === 'For Acme', `aggregation: 3 opens, 2 unique viewers, median 30 s, 2 reached the end, the named link (${JSON.stringify(da)})`);
    ok(da.topSlide?.n === 2 && da.topSlide.title === 'The pricing slide', 'the slide with most time is named (slide 2, by its title)');
    ok(decks[0].id === A && /\/e\/.+\/analytics$/.test(da.url) && /api\/v\?u=/.test(da.unsubUrl), 'busiest deck first; each has an analytics link and a signed unsubscribe link');
    const r1 = await runDigests({ now: NOW });
    ok(r1.sent === 1 && r1.failed === 0, `one summary sent (${JSON.stringify(r1)})`);
    const m = mailsTo('third@example.com');
    ok(m.length === 1 && m[0].subject === '5 views of your decks yesterday', `one email per owner, the subject counts the views (${m[0]?.subject})`);
    ok(['Alpha pitch', 'Beta update', 'Gamma notes'].every((t) => m[0].text.includes(t)) && !/Delta private|Epsilon old/.test(m[0].text + m[0].html), 'every summarised deck is in it; the "off" deck and the quiet one are not');
    ok(/3 opens · 2 viewers · median time 30s · 2 of 3 reached the end/.test(m[0].text) && /Most time on slide 2 \(The pricing slide\)/.test(m[0].text) && /Named links opened: For Acme/.test(m[0].text), 'the text part carries the numbers, the slide and the link');
    ok(/View analytics/.test(m[0].html) && (m[0].text.match(/View analytics: /g) || []).length === 3 && (m[0].text.match(/Stop emails for this deck: /g) || []).length === 3 && /\/account/.test(m[0].text) && /\/account/.test(m[0].html), 'a "View analytics" link and a one-click "stop" link per deck, and a link to Profile');
    ok((m[0].html.match(/<img[^>]*>/g) || []).every((t) => /email-mark.png/.test(t)) && !/<script|1x1|pixel/i.test(m[0].html) && !/jane|@acme/.test(m[0].text), 'no tracking pixel, no script, no viewer detail');
    const unsub = /Stop emails for this deck: (\S+)/.exec(m[0].text)[1];
    // idempotent
    const r2 = await runDigests({ now: NOW });
    ok(r2.sent === 0 && mailsTo('third@example.com').length === 1 && (await sql`SELECT count(*)::int AS n FROM digests_sent WHERE owner_id = ${o2.id}`)[0].n === 1, 'a second run the same day sends nothing and records nothing more');
    ok((await runDigests({ now: new Date(+NOW + 1800_000) })).sent === 0, '...and neither does the 07:30 run');
    ok((await sql`SELECT props FROM product_events WHERE name = 'digest_sent' ORDER BY id DESC LIMIT 1`)[0].props.count === 3, 'a "digest_sent" event carries the count of decks and nothing else');
    // the unsubscribe link: mode off for that deck
    const ur = await fetch(unsub);
    ok(ur.status === 200 && (await sql`SELECT notify_mode FROM deck_settings WHERE deck_id = ${A}`)[0].notify_mode === 'off' && (await sql`SELECT notify_mode FROM deck_settings WHERE deck_id = ${B}`)[0].notify_mode === 'every', 'the one-click unsubscribe sets that deck (and only that deck) to mode "off"');
    // next day: only decks still in a mailing mode, and a new claim
    const NOW2 = new Date('2026-12-04T07:00:00Z'), Y2 = new Date(+dayStart(NOW2) - 6 * 3600_000);
    await visit(B, 'vb000000000000b2', { key: 'kB2kB2kB2kB2kB2kB2kB2k', at: Y2 }); await visit(A, 'va000000000000a4', { key: 'kA4kA4kA4kA4kA4kA4kA4k', at: Y2 });
    const modes = Object.fromEntries((await sql`SELECT deck_id, notify_mode FROM deck_settings WHERE deck_id IN (${A}, ${B})`).map((r) => [r.deck_id, r.notify_mode]));
    const r3 = await runDigests({ now: NOW2 });
    const m3 = mailsTo('third@example.com')[1];
    ok(r3.sent === 1 && !!m3 && /^\d+ views? of your decks yesterday$/.test(m3.subject) && modes[A] === 'off' && !m3.text.includes('Alpha pitch') && m3.text.includes('Beta update'), 'the next day sends again, without the deck that was unsubscribed');
    // an owner whose decks are all off, or with no views, gets nothing
    const q2 = await person('quiet@example.com'); const Q = await makeDeck(q2, 'Quiet', { mode: 'off' }); await visit(Q, 'vq000000000000q1', { key: 'kQ1kQ1kQ1kQ1kQ1kQ1kQ1k', at: Y2 });
    await runDigests({ now: NOW2 }); ok(mailsTo('quiet@example.com').length === 0, 'an owner whose decks are all "off" gets no summary');
    // a failing mailer releases the claim, so the next run tries again
    const o3 = await person('fourth@example.com'); const F = await makeDeck(o3, 'Fourth', { mode: 'daily' }); await visit(F, 'vf000000000000f1', { key: 'kF1kF1kF1kF1kF1kF1kF1k', at: Y2 });
    __setMailer(async () => { throw new Error('mail down'); });
    const rf = await runDigests({ now: NOW2 });
    ok(rf.failed === 1 && (await sql`SELECT 1 FROM digests_sent WHERE owner_id = ${o3.id}`).length === 0, 'a mail that fails is not recorded as sent');
    __setMailer(async (mm) => { dev.mails.push({ ...mm, at: Date.now() }); });
    ok((await runDigests({ now: NOW2 })).sent === 1 && mailsTo('fourth@example.com').length === 1, '...and the next run sends it');
    // the cap: bounded per run, the rest next run
    const NOW3 = new Date('2026-12-05T07:00:00Z'), Y3 = new Date(+dayStart(NOW3) - 6 * 3600_000);
    for (const [e, d] of [['owner@example.com', 'x1'], ['second@example.com', 'x2'], ['third@example.com', 'x3']]) { const w = await person(e); const dk = await makeDeck(w, 'Cap ' + d, { mode: 'daily' }); await visit(dk, 'vz0000000000' + d + 'zz', { key: 'kZ' + d + 'kZ' + d + 'kZ' + d + 'kZ', at: Y3 }); }
    const c1 = await runDigests({ now: NOW3, cap: 2 });
    ok(c1.sent === 2 && c1.more === true, 'at most `cap` owners per run');
    const c2 = await runDigests({ now: NOW3, cap: 2 });
    ok(c2.sent >= 1 && (await runDigests({ now: NOW3, cap: 2 })).sent === 0, 'the next run resumes with the owners left, then nothing');
    // L4: an owner deleted after the list was read costs only their own summary; the run carries on
    const NOW4 = new Date('2026-12-06T07:00:00Z'), Y4 = new Date(+dayStart(NOW4) - 6 * 3600_000), mid = [];
    for (const [e, d] of [['fifth@example.com', 'y1'], ['sixth@example.com', 'y2'], ['seventh@example.com', 'y3']]) { const w = await person(e); const dk = await makeDeck(w, 'Gone ' + d, { mode: 'daily' }); await visit(dk, 'vy0000000000' + d + 'zz', { key: 'kY' + d + 'kY' + d + 'kY' + d + 'kY', at: Y4 }); mid.push(w); }
    const before = dev.mails.length;
    __setMailer(async (mm) => {
      dev.mails.push({ ...mm, at: Date.now() });
      const others = mid.filter((w) => w.email !== mm.to).map((w) => w.id);   // while the first summary is being sent, the other owners delete their accounts
      await sql`DELETE FROM decks WHERE owner_id = ANY(${others}::uuid[])`; await sql`DELETE FROM users WHERE id = ANY(${others}::uuid[])`;
    });
    let r4 = null, threw = null; try { r4 = await runDigests({ now: NOW4 }); } catch (e) { threw = e; }
    __setMailer(async (mm) => { dev.mails.push({ ...mm, at: Date.now() }); });
    ok(!threw && r4.sent === 1 && r4.failed + r4.skipped === 2 && dev.mails.length === before + 1, `L4: owners deleted mid-run are skipped, the run does not abort (${JSON.stringify(r4)}${threw ? ' threw ' + threw.message : ''})`);
    const html = digestEmail({ person: 'Ama', day: Y, decks, profileUrl: `${URL0}/account` }).html;
    (await import('node:fs')).writeFileSync('out/digest-email.html', html);
    ok(/prefers-color-scheme/.test(html) && /Hi Ama|Ama/.test(digestEmail({ person: 'Ama Mensah', day: Y, decks, profileUrl: 'x' }).text), 'the email uses the app\'s email styling (with a dark version)');
  }

  console.log('the schedule and its authentication');
  {
    await env({ CRON_SECRET: undefined }, async () => ok((await fetch(`${URL0}/api/digest`)).status === 503, 'without CRON_SECRET the endpoint refuses'));
    await env({ CRON_SECRET: 'short' }, async () => ok((await fetch(`${URL0}/api/digest`, { headers: { Authorization: 'Bearer short' } })).status === 503, 'a short CRON_SECRET is refused'));
    await env({ CRON_SECRET: 'a-long-enough-cron-secret-1' }, async () => {
      ok((await fetch(`${URL0}/api/digest`)).status === 401 && (await fetch(`${URL0}/api/digest`, { headers: { Authorization: 'Bearer nope' } })).status === 401, 'no header or a wrong one: 401');
      const r = await fetch(`${URL0}/api/digest`, { headers: { Authorization: 'Bearer a-long-enough-cron-secret-1' } });
      const j = await r.json();
      ok(r.status === 200 && j.ok === true && typeof j.sent === 'number', 'the right secret runs it');
    });
    const v = JSON.parse((await import('node:fs')).readFileSync('vercel.json', 'utf8'));
    ok(v.schedules.digest?.path === '/api/digest' && v.schedules.digest.schedule === '0 7 * * *' && v.schedules.digest_late?.schedule === '30 7 * * *' && v.schedules.cleanup?.path === '/api/cleanup', 'vercel.json: the summary at 07:00 UTC and again at 07:30, the cleanup unchanged');
    const priv = (await import('node:fs')).readFileSync('public/privacy.html', 'utf8');
    ok(/daily summary/i.test(priv) && !/at most once per viewer per day\./.test(priv.replace(/summary[^<]*/g, '')) || /daily summary/i.test(priv), 'the privacy page describes the daily summary');
  }
} catch (e) { console.error('TEST CRASHED', e); fail++; } finally { await dev.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

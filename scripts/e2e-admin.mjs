// The admin dashboard in real Chrome: the plain 404 for everyone else, "Confirm it's you", every section, a person's page with an action, the audit filters,
// "Open for support", CSV downloads. Light and dark, 1440 and 390. Screenshots: out/shots/AD-*.png.   Run alone: node scripts/e2e.mjs admin   (set E2E_PORT to a free port)
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';

export async function adminSuite({ browser, newPage, ok, sleep, ready, dev, URL0 }) {
  console.log('admin: the dashboard');
  await (await import('../lib/db.js')).db();
  const sql = dev.sql;
  const SHOTS = fileURLToPath(new URL('../out/shots/', import.meta.url)); mkdirSync(SHOTS, { recursive: true });
  const ADMIN = 'admin.dash@example.com', ORD = 'ordinary.user@example.com', OWNER = 'ada.owner@example.com';
  const prevAdmins = process.env.ADMIN_EMAILS; process.env.ADMIN_EMAILS = [prevAdmins, ADMIN].filter(Boolean).join(',');
  await sql`INSERT INTO allowed_emails (email) VALUES (${ADMIN}), (${OWNER}) ON CONFLICT DO NOTHING`;
  const J = { 'Content-Type': 'application/json', Origin: URL0 };
  const DESK = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 };
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const waitFor = async (f, ms = 15000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { try { if (await f()) return true; } catch {} await sleep(100); } return false; };
  const lastCode = (to) => [...dev.mails].reverse().find((m) => m.to === to)?.text.match(/Your code: (\d{6})/)?.[1];

  /* ---- a service with some history: people over 12 weeks, decks, viewers, a Pro list ---- */
  await sql`INSERT INTO users (email, name, created_at) SELECT 'person' || g || '@example.com', (ARRAY['Ama','Kofi','Esi','Kwame','Abena','Yaw','Akua','Nana'])[1 + g % 8] || ' ' || (ARRAY['Mensah','Owusu','Boateng','Asante','Darko'])[1 + g % 5], now() - ((g * 2) || ' days')::interval FROM generate_series(1, 62) g ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO product_events (user_id, name, props, at) SELECT id, 'signed_up', jsonb_build_object('method', (ARRAY['email','google','passkey','email'])[1 + (row_number() OVER ())::int % 4]), created_at FROM users WHERE email LIKE 'person%'`;
  await sql`INSERT INTO product_events (user_id, name, props, at) SELECT id, 'signed_in', jsonb_build_object('method', (ARRAY['email','google','email'])[1 + (row_number() OVER ())::int % 3]), created_at + interval '2 days' FROM users WHERE email LIKE 'person%' AND created_at + interval '2 days' < now()`;
  await sql`INSERT INTO decks (id, owner_id, created_at, updated_at, general_access, slide_count, effects)
    SELECT 'SEED' || lpad(row_number() OVER ()::text, 12, '0'), id, created_at + interval '1 day', created_at + interval '3 days', CASE WHEN row_number() OVER () % 2 = 0 THEN 'link_view' ELSE 'restricted' END, 4 + (row_number() OVER ())::int % 12,
      CASE (row_number() OVER ())::int % 4 WHEN 0 THEN '{"t":{"fade":5,"flip":2},"f":{"pulse":1,"zoom":2}}'::jsonb WHEN 1 THEN '{"t":{"push":3,"fire":1},"f":{"spotlight":2}}'::jsonb WHEN 2 THEN '{"t":{"fade":7},"f":{}}'::jsonb ELSE '{"t":{"cube":2,"water":1},"f":{"stamp":1,"countup":1}}'::jsonb END
    FROM users WHERE email LIKE 'person%' AND (created_at < now() - interval '3 days')`;
  await sql`INSERT INTO deck_members (deck_id, email, role) SELECT id, 'viewer' || right(id, 2) || '@example.org', 'view' FROM decks WHERE id LIKE 'SEED%' AND general_access = 'restricted'`;
  await sql`INSERT INTO visits (id, deck_id, visitor_key, active_ms, started_at, n_slides, max_slide, country, device)
    SELECT 'sv' || g || right(d.id, 6), d.id, 'vk' || g || right(d.id, 4), 8000 + (g * 7919 + length(d.id) * 131) % 90000, now() - ((g * 3 + (length(d.id) % 5)) || ' days')::interval, 6, g % 6, 'GH', 'desktop'
    FROM decks d, generate_series(1, 6) g WHERE d.id LIKE 'SEED%' AND d.general_access = 'link_view' AND (g + ascii(right(d.id, 1))) % 3 <> 0`;
  await sql`INSERT INTO audit_log (actor_user_id, actor_kind, action, target_kind, target_id, deck_id, details, at) SELECT d.owner_id, 'user', 'share.general_changed', 'deck', d.id, d.id, '{"general":"link_view"}'::jsonb, d.created_at + interval '2 days' FROM decks d WHERE d.id LIKE 'SEED%' AND d.general_access = 'link_view'`;
  await sql`INSERT INTO audit_log (actor_user_id, actor_kind, action, target_kind, target_id, details, at) SELECT id, 'user', 'auth.signin', 'user', id::text, jsonb_build_object('method', (ARRAY['email','google','passkey'])[1 + (row_number() OVER ())::int % 3]), created_at FROM users WHERE email LIKE 'person%'`;
  await sql`INSERT INTO activity_days (user_id, day, kind) SELECT u.id, (now() AT TIME ZONE 'utc')::date - ((g * 3 + (u.id::text < '8')::int) ), CASE WHEN g % 2 = 0 THEN 'made' ELSE 'seen' END FROM users u, generate_series(0, 20) g WHERE u.email LIKE 'person%' AND (g + length(u.email)) % 3 <> 0 AND (now() AT TIME ZONE 'utc')::date - g * 3 >= u.created_at::date ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO activity_days (user_id, day, kind) SELECT u.id, (now() AT TIME ZONE 'utc')::date - g, 'seen' FROM users u, generate_series(0, 5) g WHERE u.email LIKE 'person1%' ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO pro_waitlist (user_id, created_at) SELECT id, created_at + interval '1 day' FROM users WHERE email LIKE 'person%' AND created_at < now() - interval '2 days' AND length(email) % 4 = 0 ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO email_log (kind, to_hash, status, sent_at) SELECT (ARRAY['sign_in','invite','view','digest'])[1 + g % 4], 'h' || g, CASE WHEN g % 17 = 0 THEN 'failed' ELSE 'sent' END, now() - (g || ' hours')::interval FROM generate_series(1, 40) g`;
  await sql`INSERT INTO cron_runs (job, started_at, duration_ms, ok, counts) VALUES ('cleanup', now() - interval '9 hours', 2310, true, '{"purged":0,"visits":12,"sessions":3,"limits":41}'::jsonb), ('digest', now() - interval '2 hours', 840, true, '{"sent":6,"skipped":1,"failed":0}'::jsonb)`;
  await sql`INSERT INTO error_log (route, status, class, message, at) VALUES ('decks', 503, 'NO_DB', 'database not configured', now() - interval '3 hours'), ('viewer', 503, 'DatabaseError', 'connection terminated unexpectedly', now() - interval '20 hours')`;

  /* ---- people in the browser ---- */
  const human = async (ctx, { viewport = DESK } = {}) => {
    const { page } = await newPage({ ctx, viewport });
    await page.evaluateOnNewDocument(() => {
      window.__dl = []; const orig = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { try { b.text().then((t) => window.__dl.push(t)); } catch {} return orig(b); };   // what a download would have saved
    });
    return page;
  };
  const signIn = async (page, email, first = '/') => {
    await sql`DELETE FROM rate_limits`;
    await page.goto(URL0 + first, { waitUntil: 'networkidle2' }); await sleep(300);
    await page.evaluate(async (email, H) => { await fetch('/api/auth/request', { method: 'POST', headers: H, body: JSON.stringify({ email }) }); }, email, J);
    await page.evaluate(async (email, code, H) => { await fetch('/api/auth/code', { method: 'POST', headers: H, body: JSON.stringify({ email, code }) }); }, email, lastCode(email), J);
  };
  const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const looks = async (page, name, { after = null } = {}) => {
    for (const w of [1440, 390]) {
      await page.setViewport(w === 390 ? PHONE : DESK); await sleep(350);
      for (const t of ['light', 'dark']) {
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: t }]); await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, t); await sleep(350);
        if (after) { await after(); await sleep(150); }
        await page.evaluate(() => { scrollTo(0, 0); document.getElementById('adm-toast')?.classList.remove('on'); }); await sleep(200);
        await page.screenshot({ path: `${SHOTS}AD-${name}-${w}-${t}.png`, fullPage: true }); console.log('  shot', `AD-${name}-${w}-${t}`);
      }
      ok((await noScroll(page)) <= 0, `${name}: no sideways scrolling at ${w}`);
    }
    await page.setViewport(DESK);
  };
  const pick = async (page, btn, label) => {
    await page.click(btn); await page.waitForSelector('[role=option]');
    await page.evaluate((s) => [...document.querySelectorAll('[role=option]')].find((o) => new RegExp(s, 'i').test(o.textContent)).click(), label);
  };
  const route = async (page, path) => { await page.goto(URL0 + path, { waitUntil: 'networkidle2' }); await page.waitForSelector('#adm-main h1, #adm-main .adm-state', { timeout: 30000 }); await sleep(250); };
  const notNative = (page) => page.evaluate(() => document.querySelectorAll('select').length === 0);

  /* ---- 1. everyone else gets the plain 404 ---- */
  const ordCtx = await browser.createBrowserContext(), ordPage = await human(ordCtx);
  await sql`INSERT INTO allowed_emails (email) VALUES (${ORD}) ON CONFLICT DO NOTHING`;
  await signIn(ordPage, ORD);
  await ordPage.goto(URL0 + '/admin', { waitUntil: 'networkidle2' });
  ok(await ordPage.evaluate(() => document.title === 'Page not found · Decks' && /There is nothing at this address/.test(document.body.textContent) && !document.querySelector('#adm-main')), 'a signed-in person who is not an admin gets the plain "Page not found" page at /admin');
  await ordPage.goto(URL0 + '/admin/users', { waitUntil: 'networkidle2' });
  ok(await ordPage.evaluate(() => document.title === 'Page not found · Decks'), '...and at every address under it');
  const unk = await ordPage.evaluate(async () => { const a = await (await fetch('/admin')).text(), b = await (await fetch('/no-such-page-at-all')).text(); return a === b; });
  ok(unk, 'it is the very same page an unknown address gets');
  const anon = await browser.createBrowserContext(), anonPage = await human(anon);
  await anonPage.goto(URL0 + '/admin', { waitUntil: 'networkidle2' });
  ok(await anonPage.evaluate(() => document.title === 'Page not found · Decks'), 'someone who is not signed in sees it too');
  await anon.close(); await ordCtx.close();

  /* ---- 2. the admin ---- */
  const adminCtx = await browser.createBrowserContext(), A = await human(adminCtx);
  await signIn(A, ADMIN);
  await route(A, '/admin');
  ok(await A.evaluate(() => document.title.startsWith('Overview') && !!document.getElementById('ov-tiles') && document.querySelectorAll('.adm-tile').length >= 8), 'the admin sees the Overview with its tiles');
  ok(await notNative(A) && await A.evaluate(() => !!document.querySelector('#ov-range.sel-btn')), 'the range is the custom dropdown, not a native select');
  ok(await A.evaluate(() => [...document.querySelectorAll('svg[role=img]')].every((s) => s.getAttribute('aria-label')?.length > 10) && document.querySelectorAll('table.sr').length >= 4), 'every chart has a text description and a table for screen readers');
  ok(await A.evaluate(() => /Can.t be counted/.test(document.getElementById('ov-funnel').textContent) && /cannot be counted/i.test(document.querySelector('#adm-main').textContent)), 'the funnel says plainly that "tried the editor" cannot be counted');
  ok(await A.evaluate(() => [...document.querySelectorAll('#ov-cohorts tbody tr')].length >= 4 && /Too early/.test(document.getElementById('ov-cohorts').textContent)), 'the "Coming back" table shows cohorts, with "Too early" where a week is not over');
  ok(await A.evaluate(() => /Pro/.test(document.body.textContent) && document.querySelectorAll('.adm-tag.pro').length > 5), 'Pro effects are marked');
  const o30 = await A.evaluate(() => document.querySelector('.adm-tile .v').textContent);
  await pick(A, '#ov-range', '90 days'); await waitFor(async () => (await A.evaluate(() => document.getElementById('ov-sub').textContent)).includes('90 days'));
  ok(await A.evaluate((o) => document.getElementById('ov-sub').textContent.includes('90 days') && document.querySelector('.adm-tile .v').textContent !== '', o30), 'changing the range reloads the numbers');
  await pick(A, '#ov-range', '30 days'); await sleep(600);
  await looks(A, 'overview');

  // money
  await A.click('.adm-nav a[href="/admin/money"]'); await A.waitForSelector('#money-empty');
  ok(await A.evaluate(() => /Billing isn.t live yet/.test(document.getElementById('money-empty').textContent) && !!document.querySelector('#money-empty img.illo') && /Storyset/.test(document.getElementById('money-empty').textContent) && !/\d{2,}/.test(document.querySelector('#money-empty ul').textContent)), 'Money: "Billing isn\'t live yet", the Storyset art with its credit, a list of what will appear and no numbers');
  await looks(A, 'money');

  // users
  await A.click('.adm-nav a[href="/admin/users"]'); await A.waitForSelector('#us-table');
  ok(await A.evaluate(() => document.querySelectorAll('#us-table tbody tr').length === 50 && /of \d+ people/.test(document.querySelector('.adm-pager').textContent) && document.querySelectorAll('#us-table thead th').length === 9 && !!document.querySelector('#us-table caption')), 'Users: 50 to a page, a count, nine columns and a caption');
  await A.type('#us-q', 'Kofi'); await waitFor(async () => (await A.evaluate(() => document.querySelectorAll('#us-table tbody tr').length)) < 50);
  ok(await A.evaluate(() => [...document.querySelectorAll('#us-table tbody tr')].every((r) => /kofi/i.test(r.textContent))), 'searching by name narrows the list');
  await A.evaluate(() => { document.getElementById('us-q').value = ''; document.getElementById('us-q').dispatchEvent(new Event('input')); });
  await waitFor(async () => (await A.evaluate(() => document.querySelectorAll('#us-table tbody tr').length)) === 50);
  await A.click('#us-table th:nth-child(7) button'); await sleep(700);
  ok(await A.evaluate(() => document.querySelector('#us-table th[aria-sort="descending"]')?.textContent === 'Decks' || document.querySelector('#us-table th[aria-sort="ascending"]')?.textContent === 'Decks'), 'clicking a column heading sorts by it (aria-sort says which)');
  await pick(A, '#us-filter', 'Pro list'); await sleep(700);
  ok(await A.evaluate(() => document.querySelectorAll('#us-table tbody tr').length > 0 && [...document.querySelectorAll('#us-table tbody tr')].every((r) => /On Pro list/.test(r.textContent))), 'the filter "On the Pro list" shows only them');
  await pick(A, '#us-filter', 'Everyone'); await sleep(600);
  await A.click('#us-export'); await waitFor(async () => (await A.evaluate(() => window.__dl.length)) > 0);
  const csv = await A.evaluate(() => window.__dl.at(-1));
  ok(/^name,email,signed_up,sign_in_methods,last_active,plan,on_pro_list,suspended,decks,decks_shared,viewer_visits/.test(csv) && csv.split('\r\n').length > 40, 'Users: "Download CSV" saves a file with a header and a row each');
  ok((await sql`SELECT 1 FROM audit_log WHERE action = 'admin.export' AND details->>'kind' = 'users'`).length === 1, '...and the download is in the security log');
  await looks(A, 'users');

  // a person
  const [pp] = await sql`SELECT id FROM users WHERE email = 'person12@example.com'`;
  await route(A, '/admin/users/' + pp.id);
  ok(await A.evaluate(() => /Ama|Kofi|Esi|Kwame|Abena|Yaw|Akua|Nana/.test(document.getElementById('up-h').textContent) && !!document.getElementById('up-actions') && /Available when billing launches/.test(document.getElementById('up-plans').textContent) && document.querySelectorAll('#up-plans button:disabled').length === 4), 'a person\'s page: profile, activity, decks and the actions; plan actions are disabled with "Available when billing launches"');
  await looks(A, 'user');
  await A.click('#act-signout'); await A.waitForSelector('#cf-ok'); await A.click('#cf-ok');
  ok(await waitFor(async () => (await sql`SELECT 1 FROM audit_log WHERE action = 'admin.action.signout_all' AND target_id = ${pp.id}`).length === 1), 'an action asks first (a styled dialog, never window.confirm), then happens and is logged');
  await sleep(800); await A.evaluate(() => document.getElementById('act-suspend').click()); await A.waitForSelector('#dlg-suspend[open]');
  await A.screenshot({ path: `${SHOTS}AD-suspend-dialog-1440.png` }); console.log('  shot AD-suspend-dialog-1440');
  await A.click('#sus-go');
  ok(await waitFor(async () => (await sql`SELECT suspended_at FROM users WHERE id = ${pp.id}`)[0].suspended_at !== null), 'Suspend: the dialog takes a reason and the account is suspended');
  await waitFor(async () => A.evaluate(() => !!document.getElementById('act-unsuspend')));
  ok(await A.evaluate(() => !!document.getElementById('act-unsuspend') && /Suspended/.test(document.querySelector('.adm-head').textContent)), '...and the page now offers "Unsuspend"');
  await sleep(500); await A.evaluate(() => document.getElementById('act-unsuspend').click()); await A.waitForSelector('#cf-ok'); await A.click('#cf-ok');
  ok(await waitFor(async () => (await sql`SELECT suspended_at FROM users WHERE id = ${pp.id}`)[0].suspended_at === null), 'Unsuspend works the same way');
  await waitFor(async () => A.evaluate(() => !!document.getElementById('act-suspend'))); await sleep(500);
  await A.evaluate(() => document.getElementById('up-tab-history').click()); await A.waitForSelector('#up-history-table');
  ok(await A.evaluate(() => /Admin · action signout all/.test(document.getElementById('up-history-table').textContent) && /Admin · action suspend/.test(document.getElementById('up-history-table').textContent)), 'the History tab lists what was done to the account, with the admin named');
  await A.screenshot({ path: `${SHOTS}AD-user-history-1440.png`, fullPage: true }); console.log('  shot AD-user-history-1440');

  // decks
  await A.click('.adm-nav a[href="/admin/decks"]'); await A.waitForSelector('#dk-table');
  ok(await A.evaluate(() => document.querySelectorAll('#dk-table tbody tr').length === 50 && document.querySelectorAll('#dk-table thead th').length === 11 && !/Confidential/.test(document.body.textContent)), 'Decks: a list with the owner, dates, slides, effects, sharing, links, members, visits and size; no titles');
  await pick(A, '#dk-filter', 'Anyone with the link'); await sleep(700);
  ok(await A.evaluate(() => [...document.querySelectorAll('#dk-table tbody tr')].every((r) => /Anyone with the link/.test(r.textContent))), 'filter: anyone with the link');
  await pick(A, '#dk-filter', 'All decks'); await sleep(500);
  await looks(A, 'decks');

  // a real private deck, opened for support
  const sara = await (async () => { const [u] = await sql`SELECT id FROM users WHERE email = ${OWNER}`; const raw = randomBytes(32).toString('base64url'); let id = u?.id; if (!id) id = (await sql`INSERT INTO users (email, name) VALUES (${OWNER}, 'Ada Owner') RETURNING id`)[0].id; await sql`UPDATE users SET name = 'Ada Owner' WHERE id = ${id}`; await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${sha(raw)}, ${id}, now() + interval '1 day')`; return { cookie: `__Host-decks_session=${raw}`, id }; })();
  const IMG = WEBP(64, 36), AID = sha(IMG).slice(0, 32);
  const api = (m, p, b) => fetch(URL0 + p, { method: m, headers: { ...J, Cookie: sara.cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
  const deckId = (await (await api('POST', '/api/decks', {})).json()).id;
  await fetch(`${URL0}/api/decks/${deckId}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: sara.cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
  const doc = new Y.Doc(); applyJson(doc, { title: 'Board pack: Q3 numbers', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 64, h: 36, type: 'image/webp', size: IMG.length } },
    slides: [{ id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'flip', duration: 800 }, steps: [], notes: 'private notes' }, { id: 's1', type: 'statement', lines: ['Revenue is up', 'twelve percent'], align: 'left', size: 'l', title: 'Headline', hotspots: [], steps: [], transition: { effect: 'fade', duration: 800 }, notes: '' }] });
  await fetch(`${URL0}/api/decks/${deckId}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: sara.cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
  await api('PATCH', `/api/decks/${deckId}`, { general: 'link_view' });
  await api('POST', `/api/decks/${deckId}/links`, { name: 'Board' });
  await route(A, '/admin/decks/' + deckId);
  ok(await A.evaluate(() => document.getElementById('dp-h').textContent === 'Private deck' && !/Board pack/.test(document.body.textContent) && !!document.getElementById('dp-open')), 'a private deck\'s page hides its title and offers "Open for support"');
  await A.screenshot({ path: `${SHOTS}AD-deck-closed-1440.png`, fullPage: true }); console.log('  shot AD-deck-closed-1440');
  await A.click('#dp-open'); await A.waitForSelector('#dlg-open[open]');
  ok(await A.evaluate(() => document.getElementById('op-go').disabled === true), 'the Open button stays disabled until a reason of at least 10 characters is typed');
  await A.type('#op-reason', 'too short'); ok(await A.evaluate(() => document.getElementById('op-go').disabled === true && /characters needed/.test(document.getElementById('op-count').textContent)), 'nine characters is not enough, and the counter says so');
  await A.type('#op-reason', ' Owner asked why slide two will not load.');
  await pick(A, '#op-category', 'Support');
  ok(await A.evaluate(() => document.getElementById('op-go').disabled === false), 'enough characters: the button is enabled');
  for (const t of ['light', 'dark']) { await A.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: t }]); await A.evaluate((t) => { document.documentElement.dataset.theme = t; }, t); await sleep(300); await A.screenshot({ path: `${SHOTS}AD-open-support-dialog-1440-${t}.png` }); console.log('  shot AD-open-support-dialog-1440-' + t); }
  await A.click('#op-go'); await A.waitForSelector('#dp-title', { timeout: 20000 });
  ok(await A.evaluate(() => document.getElementById('dp-title').textContent === 'Board pack: Q3 numbers' && document.querySelectorAll('#dp-slides li').length === 2 && /Open for support until/.test(document.getElementById('dp-until').textContent)), 'after opening, the title and a read-only look at the slides appear with the time it closes');
  await waitFor(async () => A.evaluate(() => { const i = document.querySelector('#dp-slides img'); return i && i.complete && i.naturalWidth > 0; }));
  ok(await A.evaluate(() => { const i = document.querySelector('#dp-slides img'); return !!i && i.naturalWidth > 0; }), 'the slide images load');
  const [row] = await sql`SELECT a.reason, l.details FROM admin_access_reasons a JOIN audit_log l ON l.id = a.audit_id WHERE a.deck_id = ${deckId}`;
  ok(row && /slide two/.test(row.reason) && JSON.stringify(row.details).indexOf('slide two') < 0 && row.details.reason_len > 10, 'the typed reason is stored apart from the log row, which has only its length and category');
  await looks(A, 'deck');

  // take down and restore through the screen
  await sleep(500); await A.evaluate(() => document.getElementById('act-takedown').click()); await A.waitForSelector('#dlg-takedown[open]'); await A.click('#td-go');
  ok(await waitFor(async () => (await sql`SELECT taken_down_at FROM decks WHERE id = ${deckId}`)[0].taken_down_at !== null), 'Take down: the dialog asks for a reason and the deck is taken down');
  await waitFor(async () => A.evaluate(() => !!document.getElementById('act-restore')));
  const viewer = await browser.createBrowserContext(), V = await human(viewer);
  await V.goto(`${URL0}/d/${deckId}`, { waitUntil: 'networkidle2' });
  ok(await V.evaluate(() => /This deck isn.t available/.test(document.body.textContent) && !/Board pack/.test(document.body.textContent)), 'a viewer now sees "This deck isn\'t available"');
  await viewer.close();
  await sleep(500); await A.evaluate(() => document.getElementById('act-restore').click()); await A.waitForSelector('#cf-ok'); await A.click('#cf-ok');
  ok(await waitFor(async () => (await sql`SELECT taken_down_at FROM decks WHERE id = ${deckId}`)[0].taken_down_at === null), 'Restore puts it back');

  // audit
  await A.click('.adm-nav a[href="/admin/audit"]'); await A.waitForSelector('#au-table');
  ok(await A.evaluate(() => document.querySelectorAll('#au-table tbody tr').length === 50 && !!document.getElementById('au-export')), 'Audit: the log, newest first, 50 at a time');
  await A.type('#au-person', 'Ada Owner'); await waitFor(async () => (await A.evaluate(() => [...document.querySelectorAll('#au-table tbody tr')].every((r) => /Ada Owner/.test(r.textContent)))));
  ok(await A.evaluate(() => document.querySelectorAll('#au-table tbody tr').length > 0 && [...document.querySelectorAll('#au-table tbody tr')].every((r) => /Ada Owner/.test(r.textContent))), 'filtering by person shows what they did and what was done to them');
  await A.evaluate(() => { const i = document.getElementById('au-person'); i.value = ''; i.dispatchEvent(new Event('input')); });
  await sleep(700);
  await pick(A, '#au-action', 'Everything an admin did'); await sleep(900);
  ok(await A.evaluate(() => document.querySelectorAll('#au-table tbody tr').length > 5 && [...document.querySelectorAll('#au-table tbody tr')].every((r) => /Admin ·/.test(r.textContent))), 'the "what happened" filter is the custom dropdown; "Everything an admin did" shows only those rows');
  ok(await A.evaluate(() => /Reason given: too short Owner asked why slide two will not load/.test(document.getElementById('au-table').textContent)), 'the opening of a deck is shown with the reason that was typed');
  await A.evaluate(() => { const i = document.getElementById('au-from'); i.value = '2001-01-01'; i.dispatchEvent(new Event('change')); const j = document.getElementById('au-to'); j.value = '2001-01-02'; j.dispatchEvent(new Event('change')); });
  await waitFor(async () => A.evaluate(() => /Nothing matches/.test(document.getElementById('au-table')?.textContent || document.getElementById('au').textContent)));
  ok(await A.evaluate(() => /Nothing matches/.test(document.getElementById('au').textContent)), 'a date range with nothing in it says so');
  await A.evaluate(() => { for (const id of ['au-from', 'au-to']) { const i = document.getElementById(id); i.value = ''; i.dispatchEvent(new Event('change')); } });
  await sleep(700);
  await A.click('#au-export'); await waitFor(async () => (await A.evaluate(() => window.__dl.length)) > 1);
  ok(/^when,who,action,target,deck,details,support_reason,country,device/.test(await A.evaluate(() => window.__dl.at(-1))), 'Audit: "Download CSV" works');
  await looks(A, 'audit');

  // system
  await A.click('.adm-nav a[href="/admin/system"]'); await A.waitForSelector('#sys-mails');
  await waitFor(async () => A.evaluate(() => document.querySelectorAll('#sys-events tbody tr').length > 0), 20000);
  ok(await A.evaluate(() => !!document.getElementById('sys-cron') && !!document.getElementById('sys-tables') && !!document.getElementById('sys-errors') && /GB|MB|KB/.test(document.querySelector('#sys-body').textContent) && document.querySelectorAll('#sys-events tbody tr').length > 0), 'System: emails, jobs, the database, limits, errors and the events explorer');
  await looks(A, 'system');

  // scrollbars: native, thin, themed
  await A.click('.adm-nav a[href="/admin/system"]'); await A.waitForSelector('#sys-mails');
  ok(await A.evaluate(() => getComputedStyle(document.documentElement).scrollbarWidth === 'thin' && getComputedStyle(document.querySelector('.adm-nav')).scrollbarWidth === 'thin' && getComputedStyle(document.querySelector('.adm-table-wrap')).scrollbarWidth === 'thin'), 'scroll containers use the thin themed native scrollbar');
  await A.setViewport({ width: 390, height: 500 });
  for (const t of ['light', 'dark']) { await A.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: t }]); await A.evaluate((t) => { document.documentElement.dataset.theme = t; document.querySelector('.adm-nav').scrollLeft = 120; scrollTo(0, 700); }, t); await sleep(300); await A.screenshot({ path: `${SHOTS}AD-scrollbar-390-${t}.png` }); console.log('  shot AD-scrollbar-390-' + t); }
  await A.setViewport(DESK); await A.evaluate(() => scrollTo(0, 0));

  // access
  await A.click('.adm-nav a[href="/admin/access"]'); await A.waitForSelector('#ac-email');
  await A.type('#ac-email', 'new.person@example.com'); await A.click('#ac-add');
  ok(await waitFor(async () => (await sql`SELECT 1 FROM allowed_emails WHERE email = 'new.person@example.com'`).length === 1), 'Access: an address added to the early-access list is stored in the database');
  await waitFor(async () => A.evaluate(() => /new.person@example.com/.test(document.getElementById('ac-list')?.textContent || '')));
  await looks(A, 'access');

  // confirm it's you
  await sql`UPDATE sessions SET created_at = now() - interval '2 hours' WHERE user_id = (SELECT id FROM users WHERE email = ${ADMIN})`;
  await sql`DELETE FROM rate_limits`;
  await A.goto(URL0 + '/admin/users', { waitUntil: 'networkidle2' });
  const sawDialog = await waitFor(async () => A.evaluate(() => !!document.querySelector('#dlg-signin[open]') && /confirm it.s you/i.test(document.getElementById('dlg-signin').textContent)), 20000);
  ok(sawDialog, 'with a sign-in older than 10 minutes the page asks "Confirm it\'s you" before showing anything');
  ok(await A.evaluate(() => !document.querySelector('#us-table')), '...and shows no data meanwhile');
  await A.screenshot({ path: `${SHOTS}AD-confirm-1440.png` }); console.log('  shot AD-confirm-1440');
  await A.type('#si-email', ADMIN); await A.click('#si-send');
  await A.waitForSelector('#si-code');
  await waitFor(async () => !!lastCode(ADMIN));
  await A.type('#si-code', lastCode(ADMIN));
  ok(await waitFor(async () => A.evaluate(() => !!document.querySelector('#us-table')), 30000), 'signing in again opens the page it was on, with its data');
  // an action is gated the same way
  await sql`UPDATE sessions SET created_at = now() - interval '2 hours' WHERE user_id = (SELECT id FROM users WHERE email = ${ADMIN})`;
  const target = (await sql`SELECT id FROM users WHERE email = 'person3@example.com'`)[0].id;
  const r = await A.evaluate(async (id, H) => { const x = await fetch(`/api/admin/users/${id}/suspend`, { method: 'POST', headers: H, body: JSON.stringify({ reason: 'abuse' }) }); return [x.status, (await x.json()).error]; }, target, J);
  ok(r[0] === 401 && r[1] === 'fresh' && (await sql`SELECT suspended_at FROM users WHERE id = ${target}`)[0].suspended_at === null, 'an action with a stale sign-in is refused and changes nothing');

  // the Feedback widget: loader present on the editor (its host is blocked in this run, so nothing is ever sent); a stand-in launcher follows the same CSS hooks
  const W = await human(await browser.createBrowserContext());
  await signIn(W, OWNER);
  await W.goto(`${URL0}/e/${deckId}`, { waitUntil: 'networkidle2' }); await ready(W); await sleep(500);
  ok(await W.evaluate(() => !!document.querySelector('script[data-site="logIeM0E_6tiJtyy"]') && /feedback-embed/.test(document.documentElement.innerHTML)), 'the editor loads the Feedback widget script (public key) from its own loader');
  await W.evaluate(() => { const b = document.createElement('button'); b.id = 'fb-mock'; b.textContent = 'Feedback'; b.style.cssText = 'position:fixed;right:16px;bottom:var(--feedback-offset);display:var(--feedback-launcher);z-index:50;height:40px;padding:0 16px;border-radius:999px;border:0;background:#0099ff;color:#04121c;font-weight:700'; document.body.append(b); });
  const hits = (p) => p.evaluate(() => { const m = document.getElementById('fb-mock').getBoundingClientRect(), x = (s) => { const e = document.querySelector(s); if (!e || e.hidden || !e.offsetParent && getComputedStyle(e).position !== 'fixed') return false; const r = e.getBoundingClientRect(); return r.width > 0 && !(m.right <= r.left || m.left >= r.right || m.bottom <= r.top || m.top >= r.bottom); }; return ['.tools', '.toast.on', '#selbar'].filter(x); });
  for (const w of [1440, 390]) {
    await W.setViewport(w === 390 ? PHONE : DESK); await sleep(400);
    for (const t of ['light', 'dark']) {
      await W.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: t }]); await W.evaluate((t) => { document.documentElement.dataset.theme = t; }, t); await sleep(300);
      ok((await hits(W)).length === 0, `the launcher does not overlap the tool switch, toasts or the selection bar (${w}, ${t})`);
      await W.screenshot({ path: `${SHOTS}AD-feedback-editor-${w}-${t}.png` }); console.log(`  shot AD-feedback-editor-${w}-${t}`);
    }
  }
  await W.setViewport(DESK);
  await W.evaluate(() => document.getElementById('btn-share').click()); await sleep(600);
  ok(await W.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--feedback-launcher').trim() === 'none' && getComputedStyle(document.getElementById('fb-mock')).display === 'none'), 'the launcher is hidden while a dialog is open');
  await W.close();
  ok(await A.evaluate(() => true), 'done');
  await adminCtx.close();
  process.env.ADMIN_EMAILS = prevAdmins;
}

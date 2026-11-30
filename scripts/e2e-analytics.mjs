// Viewer analytics in real Chrome: the viewer notice and "Don't track me", the email gate, the expired-link page, the Analytics page with
// seeded data and its empty state, the visit timeline, Share -> Links, and the privacy page. Light and dark, 1440 and 390.
// Screenshots: out/shots/A-*.png.  Run alone: node scripts/e2e.mjs analytics   (set E2E_PORT to a free port)
import { createHash, randomBytes } from 'node:crypto';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';

export async function analyticsSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 }) {
  console.log('analytics: viewer notice, gate, links, analytics page');
  await (await import('../lib/db.js')).db();   // the schema is made on first use
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const EMAIL = 'bright@example.com', J = { 'Content-Type': 'application/json', Origin: URL0 };
  const DESK = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const waitFor = async (f, ms = 15000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { if (await f()) return true; await sleep(100); } return false; };
  const sha = (b) => createHash('sha256').update(b).digest('hex').slice(0, 32);
  const IMG = WEBP(64, 36), AID = sha(IMG);

  /* a browser that looks like a person's (the server drops headless user agents and webdriver on purpose) */
  const human = async (ctx, viewport = DESK) => {
    const { page } = await newPage({ ctx, viewport });
    await page.setUserAgent(UA);
    await page.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'webdriver', { get: () => false }); });
    return page;
  };
  const themed = async (page, name) => {
    for (const t of ['light', 'dark']) { await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: t }]); await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, t); await sleep(350); await shot(page, `A-${name}-${page.viewport().width}-${t}`); }
  };

  /* --- sign in as the owner, in the browser --- */
  const ownerCtx = await browser.createBrowserContext();
  const O = await human(ownerCtx);
  await O.goto(URL0, { waitUntil: 'networkidle2' }); await ready(O);
  await dev.sql`DELETE FROM rate_limits`;
  await O.evaluate(async (email, H) => { await fetch('/api/auth/request', { method: 'POST', headers: H, body: JSON.stringify({ email }) }); }, EMAIL, J);
  const code = [...dev.mails].reverse().find((m) => m.to === EMAIL)?.text.match(/Your code: (\d{6})/)?.[1];
  await O.evaluate(async (email, code, H) => { await fetch('/api/auth/code', { method: 'POST', headers: H, body: JSON.stringify({ email, code }) }); }, EMAIL, code, J);
  const cookie = (await O.cookies(URL0)).map((c) => `${c.name}=${c.value}`).join('; ');
  ok(/__Host-decks_session/.test(cookie), 'the owner is signed in');
  const api = (m, p, b) => fetch(URL0 + p, { method: m, headers: { ...J, Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
  const mkDeck = async (title, general = 'link_view') => {
    const id = (await (await api('POST', '/api/decks', {})).json()).id;
    await fetch(`${URL0}/api/decks/${id}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
    const slides = Array.from({ length: 4 }, (_, i) => i === 0 ? { id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'none', duration: 0 }, steps: [], notes: '' } : { id: 's' + i, type: 'statement', lines: ['Slide ' + (i + 1)], align: 'left', size: 'l', title: ['', 'Problem', 'Solution', 'Ask'][i], transition: { effect: 'none', duration: 0 }, steps: [] });
    const doc = new Y.Doc(); applyJson(doc, { title, theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 64, h: 36, type: 'image/webp', size: IMG.length } }, slides });
    await fetch(`${URL0}/api/decks/${id}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
    if (general !== 'restricted') await api('PATCH', `/api/decks/${id}`, { general });
    return id;
  };
  const D = await mkDeck('Series A pitch');
  const visits = (id) => dev.sql`SELECT * FROM visits WHERE deck_id = ${id} ORDER BY started_at`;

  /* --- the viewer: notice, a counted visit, time per slide, Don't track me --- */
  for (const [label, vp] of [['1440', DESK], ['390', PHONE]]) {
    const ctx = await browser.createBrowserContext();
    const V = await human(ctx, vp);
    const before = (await visits(D)).length;
    await V.goto(`${URL0}/d/${D}`, { waitUntil: 'networkidle2' }); await ready(V);
    ok(await waitFor(() => V.$('.dk-note')), `${label}: the viewer shows the notice`);
    const txt = await V.$eval('.dk-note', (n) => n.textContent);
    ok(/The owner can see how this deck is viewed/.test(txt) && /Privacy/.test(txt) && /Don.t track me/.test(txt), `${label}: it says what is recorded and offers Privacy and "Don't track me"`);
    ok(await V.$eval('.dk-note a', (a) => a.getAttribute('href') === '/privacy'), `${label}: Privacy links to /privacy`);
    ok(await waitFor(async () => (await visits(D)).length === before + 1), `${label}: the open is counted once the deck rendered`);
    if (label === '1440') {
      await V.keyboard.press('Space'); await sleep(500); await V.keyboard.press('Space'); await sleep(700);
      await V.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      ok(await waitFor(async () => (await dev.sql`SELECT count(*)::int AS n FROM visit_slides s JOIN visits v ON v.id = s.visit_id WHERE v.deck_id = ${D}`)[0].n >= 2), 'moving between slides records time per slide (flushed on pagehide)');
    }
    await shot(V, `A-viewer-notice-${label}-dark`);
    await V.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); await V.evaluate(() => { document.documentElement.dataset.theme = 'light'; }); await sleep(300);
    await shot(V, `A-viewer-notice-${label}-light`);
    ok(await waitFor(() => V.$('.dk-note.min'), 12000) && await V.evaluate(() => localStorage.getItem('decks:note') === '1'), `${label}: after a few seconds the notice folds into a small info button and remembers it was shown`);
    ok(await V.$eval('#dk-info', (b) => b.getAttribute('aria-expanded') === 'false' && b.getAttribute('aria-label') === 'About tracking on this deck' && b.offsetWidth <= 32) && await V.$eval('#dk-nb', (n) => n.hidden), `${label}: the folded notice is a 28 px button with a label (the text is hidden)`);
    await V.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await V.evaluate(() => { document.documentElement.dataset.theme = 'dark'; }); await sleep(300);
    await shot(V, `A-viewer-notice-min-${label}-dark`);
    await V.keyboard.press('Tab'); await V.focus('#dk-info'); await V.keyboard.press('Enter');
    ok(await V.$eval('#dk-info', (b) => b.getAttribute('aria-expanded') === 'true') && await V.$eval('#dk-notrack', (b) => b.offsetParent !== null) && !!(await V.$('.dk-note a[href="/privacy"]')), `${label}: the info button reopens the notice by keyboard, with Privacy and "Don't track me"`);
    await shot(V, `A-viewer-notice-reopened-${label}-dark`);
    await V.click('#dk-notrack');
    ok(await waitFor(() => V.$eval('.dk-note', (n) => /Tracking is off/.test(n.textContent))), `${label}: "Don't track me" switches tracking off and says so`);
    ok(await V.evaluate(() => localStorage.getItem('decks:notrack') === '1'), `${label}: and remembers it in this browser`);
    ok(await waitFor(async () => (await visits(D)).length === before), `${label}: the visit this browser left is deleted`);
    await V.reload({ waitUntil: 'networkidle2' }); await ready(V); await sleep(800);
    ok((await visits(D)).length === before && await V.$eval('.dk-note', (n) => /Tracking is off/.test(n.textContent)), `${label}: after a reload nothing is recorded (all decks, remembered)`);
    await V.click('#dk-notrack');
    ok(await waitFor(async () => (await visits(D)).length === before + 1), `${label}: "Turn on" is reversible`);
    await ctx.close();
  }
  {   // Do Not Track and bots: no request at all / no row
    const ctx = await browser.createBrowserContext();
    const P = await human(ctx);
    await P.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'doNotTrack', { get: () => '1' }); });
    const n0 = (await visits(D)).length, reqs = [];
    P.on('request', (r) => { if (r.url().endsWith('/api/v')) reqs.push(1); });
    await P.goto(`${URL0}/d/${D}`, { waitUntil: 'networkidle2' }); await ready(P); await sleep(800);
    ok((await visits(D)).length === n0 && reqs.length === 0 && await waitFor(() => P.$('.dk-note')) && /Your browser asked not to be tracked, so nothing is recorded/.test(await P.$eval('.dk-note', (n) => n.textContent)) && !(await P.$('#dk-notrack')) && !!(await P.$('.dk-note a[href="/privacy"]')), 'Do Not Track: no request to /api/v and no rows, and the notice says so (with Privacy, no "Don\'t track me" button)');
    await ctx.close();
    const c2 = await browser.createBrowserContext();
    const G = await human(c2);
    await G.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'globalPrivacyControl', { get: () => true }); });
    await G.goto(`${URL0}/d/${D}`, { waitUntil: 'networkidle2' }); await ready(G); await sleep(800);
    ok((await visits(D)).length === n0 && await waitFor(() => G.$('.dk-note')) && /asked not to be tracked/.test(await G.$eval('.dk-note', (n) => n.textContent)), 'Global Privacy Control: no rows, and the same notice');
    await c2.close();
  }
  {   // the owner opening their own deck is not counted
    const n0 = (await visits(D)).length;
    await O.goto(`${URL0}/d/${D}`, { waitUntil: 'networkidle2' }); await ready(O); await sleep(1000);
    ok((await visits(D)).length === n0 && await waitFor(() => O.$('.dk-note')) && /^Preview: viewers see a notice here\. Your own views aren't counted/.test(await O.$eval('.dk-note', (n) => n.textContent)) && !(await O.$('#dk-notrack')), 'the owner viewing their own deck is not counted and sees the notice as a preview');
  }

  /* --- links: the gate, an expired link --- */
  const R = await mkDeck('Restricted deck', 'restricted');
  const L = (await (await api('POST', `/api/decks/${R}/links`, { name: 'Investor, Acme', askEmail: true })).json()).link;
  const L2 = (await (await api('POST', `/api/decks/${R}/links`, { name: 'Old link' })).json()).link;
  for (const [label, vp] of [['1440', DESK], ['390', PHONE]]) {
    const ctx = await browser.createBrowserContext();
    const V = await human(ctx, vp);
    await V.goto(`${URL0}/d/${R}/${L.token}`, { waitUntil: 'networkidle2' });
    ok(!!(await V.$('#gate')) && !(await V.$('.dk-root')), `${label}: a gated link asks for an email first (no deck on the page)`);
    ok(/not verified/.test(await V.$eval('.gate-n', (n) => n.textContent)), `${label}: and says the address is not verified`);
    await themed(V, 'gate');
    await V.type('#gate-email', 'nope'); await V.click('#gate-go');
    ok(await waitFor(() => V.$eval('#gate-err', (e) => !e.hidden)), `${label}: a bad address shows an error`);
    await V.$eval('#gate-email', (i) => { i.value = ''; });
    await V.type('#gate-email', `pat${label}@acme.com`); await V.click('#gate-go');
    await V.waitForSelector('.dk-root', { timeout: 15000 }); await ready(V);
    ok(await waitFor(async () => (await visits(R)).some((v) => v.viewer_email === `pat${label}@acme.com` && v.link_id === L.id)), `${label}: after the gate the deck opens and the visit records the entered email and the link`);
    await ctx.close();
  }
  await dev.sql`UPDATE deck_links SET expires_at = now() - interval '1 day' WHERE id = ${L2.id}`;
  for (const [label, vp] of [['1440', DESK], ['390', PHONE]]) {
    const ctx = await browser.createBrowserContext();
    const V = await human(ctx, vp);
    const r = await V.goto(`${URL0}/d/${R}/${L2.token}`, { waitUntil: 'networkidle2' });
    const body = await V.evaluate(() => document.body.innerText);
    ok(r.status() === 410 && /This link has expired/.test(body) && !/Restricted deck/.test(body) && await V.$('.illo'), `${label}: an expired link shows a friendly page with the illustration and nothing about the deck`);
    ok(await V.evaluate(() => /Plus Jakarta Sans/.test(getComputedStyle(document.body).fontFamily) && /import-failed/.test(document.querySelector('.illo').getAttribute('src'))), `${label}: it uses the app font and the waiting-at-a-desk illustration (not the 404 art)`);
    await themed(V, 'expired');
    await ctx.close();
  }
  {
    const ctx = await browser.createBrowserContext();
    const V = await human(ctx);
    await V.goto(`${URL0}/d/${R}`, { waitUntil: 'networkidle2' });
    ok(/You need access/.test(await V.evaluate(() => document.body.innerText)), 'a Restricted deck without its link is still closed');
    await ctx.close();
  }

  /* --- seeded analytics --- */
  const S = await mkDeck('Seeded deck');
  const ids = ['s0', 's1', 's2', 's3'], now = Date.now();
  const mk = async (i, k, ms, max, at, o = {}) => {
    const id = 'seed' + String(i).padStart(12, '0');
    await dev.sql`INSERT INTO visits (id, deck_id, link_name, visitor_key, viewer_email, country, device, n_slides, slide_ids, active_ms, max_slide, started_at) VALUES (${id}, ${S}, ${o.link || null}, ${k.padEnd(22, 'x')}, ${o.email || null}, ${o.country || 'GH'}, ${o.device || 'desktop'}, 4, ${ids.join(' ')}, ${ms}, ${max}, ${new Date(now - at * 60000).toISOString()})`;
    for (let s = 0; s <= max; s++) await dev.sql`INSERT INTO visit_slides (visit_id, idx, slide_id, ms, ord) VALUES (${id}, ${s}, ${ids[s]}, ${Math.round(ms / (max + 1))}, ${s})`;
  };
  await mk(1, 'ka', 150000, 3, 20, { country: 'GH' }); await mk(2, 'kb', 70000, 1, 90, { country: 'NG', device: 'phone', link: 'Investor, Acme', email: 'pat@acme.com' });
  await mk(3, 'kc', 40000, 0, 300, { country: 'GB', device: 'tablet' }); await mk(4, 'ka', 95000, 2, 1500, { country: 'GH' }); await mk(5, 'kd', 180000, 3, 14400, { country: 'US' });
  for (const [label, vp] of [['1440', DESK], ['390', PHONE]]) {
    await O.setViewport(vp);
    await O.goto(`${URL0}/e/${S}/analytics`, { waitUntil: 'networkidle2' }); await ready(O);
    await O.waitForSelector('#an-tiles', { timeout: 15000 });
    const t = await O.evaluate(() => Object.fromEntries([...document.querySelectorAll('.an-tile')].map((n) => [n.id, n.querySelector('.an-v').textContent])));
    ok(t['at-opens'] === '5' && t['at-viewers'] === '4' && t['at-completion'] === '40%' && /m/.test(t['at-median']), `${label}: the tiles show opens, unique viewers, median time and completion (${JSON.stringify(t)})`);
    ok((await O.$$('.an-svg')).length === 2 && (await O.$$('.an-svg rect.an-bar')).length === 8 && (await O.$$('table.sr')).length === 2, `${label}: two SVG bar charts (one bar per slide) each with a text table`);
    ok(await O.$eval('.an-svg', (s) => s.getAttribute('role') === 'img' && /Opens that reached each slide/.test(s.getAttribute('aria-label'))), `${label}: the chart has a text alternative`);
    ok((await O.$$('#an-visits tbody tr')).length === 5 && /Pro soon/.test(await O.$eval('.pro-badge', (b) => b.textContent)), `${label}: the visit list shows 5 visits; the "Pro soon" badge is there`);
    ok((await O.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, `${label}: no horizontal scroll`);
    ok(await O.evaluate(() => { const t = document.querySelector('.top').getBoundingClientRect(); return t.height < 76; }), `${label}: the header stays on one line (logo, theme button and avatar)`);
    await themed(O, 'analytics');
    await O.evaluate(() => document.documentElement.dataset.theme = 'light');
    if (label === '1440') {
      await O.click('#an-pro'); ok(await waitFor(() => O.$eval('#an-listed', (n) => !n.hidden && n.textContent === "Thanks! We'll email you when Pro launches. Analytics stays free during the beta.")), 'Join the Pro list shows the thanks text');
      ok((await dev.sql`SELECT count(*)::int AS n FROM pro_waitlist`)[0].n === 1, 'and the account is on the list');
      await O.click('#an-range'); await sleep(200); await O.mouse.move(0, 0);
      const opt = await O.evaluateHandle(() => [...document.querySelectorAll('[role=option]')].find((o) => /Last 7 days/.test(o.textContent)));
      const box = await opt.asElement().boundingBox();
      await O.mouse.move(box.x + 20, box.y + 10); await O.mouse.down(); await sleep(120); await O.mouse.up();
      ok(await waitFor(async () => (await O.$$('#an-visits tbody tr')).length === 4), 'the range control (custom select) narrows the list to the last 7 days');
      await O.click('#an-range'); await sleep(200);
      const opt2 = await O.evaluateHandle(() => [...document.querySelectorAll('[role=option]')].find((o) => /Last 30 days/.test(o.textContent)));
      const b2 = await opt2.asElement().boundingBox(); await O.mouse.move(b2.x + 20, b2.y + 10); await O.mouse.down(); await sleep(120); await O.mouse.up();
      await waitFor(async () => (await O.$$('#an-visits tbody tr')).length === 5);
    }
    await O.click('#an-visits .an-row:nth-child(2) .an-who');
    await O.waitForSelector('#an-visit[open]');
    ok(/Slide 1/.test(await O.$eval('#an-visit', (d) => d.textContent)) && (await O.$$('#an-visit .an-steps li')).length >= 2, `${label}: a visit opens its timeline, slide by slide with seconds`);
    await themed(O, 'timeline');
    await O.click('#anv-close'); await sleep(200);
  }
  {   // empty state
    const E = await mkDeck('Nobody yet');
    for (const [label, vp] of [['1440', DESK], ['390', PHONE]]) {
      await O.setViewport(vp); await O.goto(`${URL0}/e/${E}/analytics`, { waitUntil: 'networkidle2' }); await ready(O);
      await O.waitForSelector('#an-empty', { timeout: 15000 });
      ok(/No views yet/.test(await O.$eval('#an-empty', (n) => n.textContent)) && !!(await O.$('#an-empty .illo')), `${label}: the empty state says "No views yet" with the illustration`);
      await themed(O, 'empty');
    }
  }
  {   // entry points: top bar and home menu
    await O.setViewport(DESK); await O.goto(`${URL0}/e/${S}`, { waitUntil: 'networkidle2' }); await ready(O);
    ok(await waitFor(() => O.$eval('#btn-analytics', (b) => !b.hidden)), 'the editor top bar has an Analytics button for a cloud deck');
    const errs = [], onErr = (e) => errs.push(e.message); O.on('pageerror', onErr);
    await sleep(1500);   // the live stream connects while the editor is open: leaving must not trip over it
    await O.click('#btn-analytics');
    ok(await waitFor(() => O.evaluate(() => location.pathname.endsWith('/analytics'))) && !!(await O.waitForSelector('#an-tiles', { timeout: 15000 })), 'it opens the analytics page');
    await sleep(2500); O.off('pageerror', onErr);
    ok(errs.length === 0, 'leaving the editor for analytics raises no page error (a late live-stream event used to read the closed deck)' + (errs.length ? ': ' + errs[0] : ''));
    await O.goto(URL0, { waitUntil: 'networkidle2' }); await ready(O);
    await O.waitForSelector(`.dcard[data-id="${S}"] .dc-more`);
    await O.click(`.dcard[data-id="${S}"] .dc-more`); await O.waitForSelector('.menu [role=menuitem]');
    ok(await O.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].some((m) => /Analytics/.test(m.textContent))), 'the deck card menu on the home grid has Analytics');
    await O.keyboard.press('Escape');
  }

  /* --- Share -> Links --- */
  for (const [label, vp] of [['1440', DESK], ['390', PHONE]]) {
    await O.setViewport(vp); await O.goto(`${URL0}/e/${S}`, { waitUntil: 'networkidle2' }); await ready(O);
    await O.click('#btn-share'); await O.waitForSelector('#sh-addlink', { timeout: 15000 });
    ok(!!(await O.$('#sh-notify-mode')) && await O.$eval('#sh-notify-mode', (b) => /Named links \+ daily summary/.test(b.textContent)), `${label}: Share has "Emails about views", on "Named links + daily summary" by default`);
    ok(await O.evaluate(() => document.querySelectorAll('select').length) === 0, `${label}: no native select in the dialog`);
    await O.click('#sh-addlink');
    await O.type('#lk-new input[type=text]', `Investor ${label}`);
    await O.click('#lk-new .sel-btn'); await sleep(200);
    const o7 = await O.evaluateHandle(() => [...document.querySelectorAll('[role=option]')].find((o) => /^7 days/.test(o.textContent.trim())));
    const bx = await o7.asElement().boundingBox(); await O.mouse.move(bx.x + 20, bx.y + 10); await O.mouse.down(); await sleep(120); await O.mouse.up();
    await O.click('#ask-new');
    await themed(O, 'share-links-new');
    await O.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await O.click('#lk-new .btn.primary');
    ok(await waitFor(() => O.evaluate((n) => [...document.querySelectorAll('.lk-name')].some((x) => x.textContent === n), `Investor ${label}`)), `${label}: a named link is created with a name, expiry and email gate`);
    const row = (await dev.sql`SELECT * FROM deck_links WHERE deck_id = ${S} AND name = ${'Investor ' + label}`)[0];
    ok(row && row.ask_email === true && row.expires_at && Math.abs(new Date(row.expires_at).getTime() - Date.now() - 7 * 86400_000) < 60_000, `${label}: stored with a 7 day expiry and the gate on`);
    await O.click(`.lk[data-id="${row.id}"] input[role=switch]`);
    ok(await waitFor(async () => (await dev.sql`SELECT enabled FROM deck_links WHERE id = ${row.id}`)[0].enabled === false), `${label}: the link's own switch turns it off`);
    await themed(O, 'share-links');
    await O.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await O.click('#sh-done-btn'); await sleep(300);
  }
  {
    const row = (await dev.sql`SELECT * FROM deck_links WHERE deck_id = ${S} ORDER BY created_at LIMIT 1`)[0];
    const ctx = await browser.createBrowserContext(); const V = await human(ctx);
    const r = await V.goto(`${URL0}/d/${S}/${row.id}${'A'.repeat(16)}`, { waitUntil: 'networkidle2' });
    ok(r.status() === 404, 'a link with a wrong key is "no such deck"');
    await ctx.close();
  }

  /* --- privacy --- */
  for (const [label, vp] of [['1440', DESK], ['390', PHONE]]) {
    const ctx = await browser.createBrowserContext(); const P = await human(ctx, vp);
    await P.goto(`${URL0}/privacy`, { waitUntil: 'networkidle2' });
    ok(/contact@brightkumedzro\.com/.test(await P.evaluate(() => document.body.innerText)) && (await P.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, `${label}: /privacy renders with the contact address and no horizontal scroll`);
    await themed(P, 'privacy'); await ctx.close();
  }
  const T = await human(await browser.createBrowserContext());
  await T.goto(`${URL0}/terms`, { waitUntil: 'networkidle2' });
  ok(/Terms/.test(await T.title()), '/terms renders');
  await T.close();
  ok(true, 'third-party requests are checked by the e2e runner for every page above');
}

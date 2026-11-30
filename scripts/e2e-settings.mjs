// Profile (/account), the viewer notice and the Pro list in real Chrome: the DNT notice, the owner's preview, the Pro tooltip and thanks,
// the Profile page (rename, notification default, passkeys with a CDP virtual authenticator, devices from two browsers, export, delete).
// Light and dark, 1440 and 390. Screenshots: out/shots/U-*.png.  Run alone: node scripts/e2e.mjs settings   (set E2E_PORT to a free port)
import { createHash, randomBytes } from 'node:crypto';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';

export async function settingsSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 }) {
  console.log('settings: notice, Pro list, Profile page');
  await (await import('../lib/db.js')).db();
  const sql = dev.sql;
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const UA2 = 'Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0';
  const SARA = 'sara.settings@example.com', TOM = 'tom.settings@example.com';
  const J = { 'Content-Type': 'application/json', Origin: URL0 };
  const waitFor = async (f, ms = 15000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { try { if (await f()) return true; } catch {} await sleep(100); } return false; };
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const IMG = WEBP(64, 36), AID = sha(IMG).slice(0, 32);
  const lastCode = (to) => [...dev.mails].reverse().find((m) => m.to === to)?.text.match(/Your code: (\d{6})/)?.[1];
  const DESK = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 };
  const human = async (ctx, { ua = UA, country = 'GH', viewport = DESK } = {}) => {
    const { page } = await newPage({ ctx, viewport });
    await page.setUserAgent(ua); await page.setExtraHTTPHeaders({ 'x-vercel-ip-country': country });
    await page.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'webdriver', { get: () => false }); });
    return page;
  };
  const signIn = async (page, email) => {
    await sql`DELETE FROM rate_limits`;
    await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    await page.evaluate(async (email, H) => { await fetch('/api/auth/request', { method: 'POST', headers: H, body: JSON.stringify({ email }) }); }, email, J);
    await page.evaluate(async (email, code, H) => { await fetch('/api/auth/code', { method: 'POST', headers: H, body: JSON.stringify({ email, code }) }); }, email, lastCode(email), J);
    await page.setExtraHTTPHeaders({}); await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    // a new account is asked for a name first: confirm it the way a person would
    if (await page.$('#dlg-name-required[open]')) { await page.click('#nm-save'); await waitFor(async () => !(await page.$('#dlg-name-required'))); }
  };
  const looks = async (page, name, { focus = '', full = false, after = null } = {}) => {
    for (const w of [1440, 390]) {
      const mobile = w === 390;
      await page.setViewport(mobile ? PHONE : DESK); await sleep(300);
      if (focus) await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), focus);
      for (const t of ['light', 'dark']) {
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: t }]); await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, t); await sleep(300);
        if (after) { await after(); await sleep(200); }
        if (full) { const h = await page.evaluate(() => document.documentElement.scrollHeight); await page.setViewport({ ...(mobile ? PHONE : DESK), height: Math.min(h, 4000) }); await sleep(200); }
        await shot(page, `U-${name}-${w}-${t}`);
        if (full) await page.setViewport(mobile ? PHONE : DESK);
      }
    }
    await page.setViewport(DESK);
  };
  const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const menuItem = async (page, re) => { await page.click('#btn-acct'); await page.waitForSelector('.menu [role=menuitem]'); await page.evaluate((s) => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => new RegExp(s).test(b.textContent)).click(), re); };

  /* a deck made through the API as an owner */
  const ownerCtx = await browser.createBrowserContext();
  const O = await human(ownerCtx);
  await signIn(O, SARA);
  const cookie = (await O.cookies(URL0)).map((c) => `${c.name}=${c.value}`).join('; ');
  const api = (m, p, b) => fetch(URL0 + p, { method: m, headers: { ...J, Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
  const deckId = (await (await api('POST', '/api/decks', {})).json()).id;
  await fetch(`${URL0}/api/decks/${deckId}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
  const doc = new Y.Doc(); applyJson(doc, { title: 'Settings deck', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 64, h: 36, type: 'image/webp', size: IMG.length } }, slides: [{ id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'fade', duration: 800 }, steps: [], notes: '' }] });
  await fetch(`${URL0}/api/decks/${deckId}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
  await api('PATCH', `/api/decks/${deckId}`, { general: 'link_view' });
  const visits = async () => (await sql`SELECT count(*)::int AS n FROM visits WHERE deck_id = ${deckId}`)[0].n;

  /* ---- 1. the viewer notice is never silent ---- */
  {
    const c = await browser.createBrowserContext(), P = await human(c);
    await P.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'doNotTrack', { get: () => '1' }); });
    const reqs = []; P.on('request', (r) => { if (r.url().endsWith('/api/v')) reqs.push(1); });
    await P.goto(`${URL0}/d/${deckId}`, { waitUntil: 'networkidle2' }); await ready(P);
    ok(await waitFor(() => P.$('.dk-note #dk-nb')), 'Do Not Track: the notice appears');
    ok(/^Your browser asked not to be tracked, so nothing is recorded · Privacy$/.test(await P.$eval('.dk-note', (n) => n.textContent.replace(/\s+/g, ' ').replace(/i$/, '').trim())) && !(await P.$('#dk-notrack')) && reqs.length === 0 && (await visits()) === 0, 'DNT: the sentence, a Privacy link, no "Don\'t track me" button, no request, no row');
    const pos = await P.$eval('.dk-note', (n) => { const r = n.getBoundingClientRect(); return [Math.round(innerWidth - r.right), Math.round(innerHeight - r.bottom)]; });
    await looks(P, 'dnt-pill');
    await P.setViewport(DESK);
    ok(await waitFor(() => P.$('.dk-note.min'), 14000) && await P.$eval('#dk-info', (b) => b.getAttribute('aria-label') === 'About tracking on this deck' && b.getAttribute('aria-expanded') === 'false'), 'DNT: after a few seconds it folds into the same "i" button');
    await P.focus('#dk-info'); await P.keyboard.press('Enter');
    ok(await P.$eval('#dk-nb', (n) => !n.hidden) && !!(await P.$('.dk-note a[href="/privacy"]')), 'DNT: the "i" button reopens it by keyboard, with Privacy');
    // the same place as the ordinary notice
    const c2 = await browser.createBrowserContext(), N = await human(c2);
    await N.goto(`${URL0}/d/${deckId}`, { waitUntil: 'networkidle2' }); await ready(N); await waitFor(() => N.$('.dk-note'));
    const pos2 = await N.$eval('.dk-note', (n) => { const r = n.getBoundingClientRect(); return [Math.round(innerWidth - r.right), Math.round(innerHeight - r.bottom)]; });
    ok(pos[0] === pos2[0] && pos[1] === pos2[1], `DNT notice sits where the ordinary one does (${pos} / ${pos2})`);
    await c.close(); await c2.close();
    // a robot stays silent
    const cb = await browser.createBrowserContext(), { page: B } = await newPage({ ctx: cb });
    await B.goto(`${URL0}/d/${deckId}`, { waitUntil: 'networkidle2' }); await ready(B); await sleep(800);
    ok(!(await B.$('.dk-note')), 'a webdriver browser (bot) gets no notice');
    await cb.close();
    // the owner
    const n0 = await visits();
    await O.goto(`${URL0}/d/${deckId}`, { waitUntil: 'networkidle2' }); await ready(O);
    ok(await waitFor(() => O.$('.dk-note #dk-nb')), 'the owner opening their own link: the notice appears (not nothing)');
    ok(/^Preview: viewers see a notice here\. Your own views aren't counted · Privacy/.test(await O.$eval('#dk-nb', (n) => n.textContent.replace(/\s+/g, ' '))) && !(await O.$('#dk-notrack')) && (await visits()) === n0, 'owner: the preview sentence with Privacy, nothing recorded');
    await looks(O, 'owner-preview-pill');
    await O.setViewport(DESK);
  }

  /* ---- 2. the Pro list ---- */
  {
    await O.goto(`${URL0}/e/${deckId}/analytics`, { waitUntil: 'networkidle2' }); await ready(O);
    await O.waitForSelector('.pro-badge');
    const TIP = "Pro is coming: custom branding, removing the Decks badge, named links with email gates and more. Analytics is free while we're in beta.";
    ok(await O.$eval('.pro-badge', (b) => b.tagName === 'BUTTON' && b.getAttribute('aria-expanded') === 'false' && !!b.getAttribute('aria-describedby')) && !(await O.$eval('.tip', (t) => !t.hidden)), 'the "Pro soon" badge is a button with its explanation hidden');
    await O.hover('.pro-badge'); await sleep(200);
    ok(await O.$eval('.tip', (t) => !t.hidden && t.textContent === "Pro is coming: custom branding, removing the Decks badge, named links with email gates and more. Analytics is free while we're in beta." && t.getAttribute('role') === 'tooltip'), 'hover shows the tooltip text');
    await looks(O, 'pro-tooltip', { focus: '.pro-badge', after: () => O.$eval('.pro-badge', (b) => b.click()) });
    await O.setViewport(DESK); await O.mouse.move(5, 300); await sleep(200);
    ok(await O.$eval('.tip', (t) => t.hidden), 'moving away hides it');
    await O.focus('.pro-badge'); await O.keyboard.press('Tab'); await O.keyboard.down('Shift'); await O.keyboard.press('Tab'); await O.keyboard.up('Shift');
    ok(await O.$eval('.pro-badge', (b) => document.activeElement === b && b.getAttribute('aria-expanded') === 'true'), 'keyboard focus shows it');
    await O.keyboard.press('Escape'); await sleep(100);
    ok(await O.$eval('.tip', (t) => t.hidden), 'Escape hides it');
    await O.keyboard.press('Enter'); await sleep(100);
    ok(await O.$eval('.tip', (t) => !t.hidden), 'Enter pins it open');
    await O.mouse.click(700, 500); await sleep(150);
    ok(await O.$eval('.tip', (t) => t.hidden), 'tapping elsewhere closes it');
    // a phone: a tap
    await O.setViewport(PHONE); await sleep(300);
    await O.tap('.pro-badge'); await sleep(200);
    ok(await O.$eval('.tip', (t) => { const r = t.getBoundingClientRect(); return !t.hidden && r.left >= 0 && r.right <= innerWidth; }) && await noScroll(O) <= 0, 'phone: a tap shows it, inside the window');
    await O.setViewport(DESK);
    // join
    ok(await O.$eval('#an-pro', (b) => !b.hidden), 'a normal account sees "Join the Pro list"');
    await O.click('#an-pro');
    ok(await waitFor(() => O.$eval('#an-listed', (n) => !n.hidden && n.textContent === "Thanks! We'll email you when Pro launches. Analytics stays free during the beta.")), 'joining shows the thanks text inline');
    ok(await waitFor(() => O.$eval('#toast', (t) => t.classList.contains('on') && t.textContent.includes("Thanks! We'll email you when Pro launches")).catch(() => false), 4000), '...and in the toast');
    await looks(O, 'pro-thanks', { focus: '#an-listed' });
    await O.setViewport(DESK);
    ok((await sql`SELECT 1 FROM pro_waitlist WHERE user_id = (SELECT id FROM users WHERE email = ${SARA})`).length === 1 && dev.mails.every((m) => !/Pro (list|launch)/i.test(m.subject)), 'the place is stored, and nothing is emailed');
    // an admin sees the badge and no button
    process.env.ADMIN_EMAILS = SARA;
    try {
      await sql`DELETE FROM pro_waitlist WHERE user_id = (SELECT id FROM users WHERE email = ${SARA})`;
      await O.reload({ waitUntil: 'networkidle2' }); await ready(O); await O.waitForSelector('.pro-badge'); await sleep(400);
      ok(await O.$eval('#an-pro', (b) => b.hidden) && !!(await O.$('.pro-badge')) && await O.$eval('#an-listed', (n) => n.hidden), 'an admin sees the badge and no Join button');
    } finally { process.env.ADMIN_EMAILS = 'admin.only@example.com'; }
  }

  /* ---- 3. the Profile page ---- */
  const cdp = await O.createCDPSession();
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await O.goto(URL0, { waitUntil: 'networkidle2' }); await ready(O);
  await menuItem(O, '^Profile$'); await O.waitForSelector('#acct-name');
  ok((await O.evaluate(() => [...document.querySelectorAll('#btn-acct')].length)) === 1 && /\/account$/.test(O.url()) && await O.title() === 'Profile · Decks', 'the menu\'s Profile opens /account');
  ok((await O.$$eval('.acct-card > h2', (h) => h.map((x) => x.textContent))).join('|') === 'Profile|Signing in|Devices|Notifications|Pro|Your data', 'sections: Profile, Signing in, Devices, Notifications, Pro, Your data');
  ok(await O.$eval('#acct-email', (e) => e.textContent === 'sara.settings@example.com') && await O.$eval('#acct-r-email a', (a) => a.getAttribute('href') === 'mailto:contact@brightkumedzro.com' && /contact us/.test(a.textContent)) && await O.$eval('#acct-r-email', (r) => /To change your email, contact us/.test(r.textContent)), 'the email is read only, with "To change your email, contact us"');
  ok(await O.$$eval('select', (s) => s.length) === 0 && await O.$eval('.foot, .acct-foot', (f) => !!f.querySelector('a[href="/privacy"]') && !!f.querySelector('a[href="/terms"]')), 'no native select; Privacy and Terms at the bottom');
  ok(await noScroll(O) <= 0, 'no horizontal scroll');
  // rename
  await O.click('#acct-name-edit'); await O.waitForSelector('#acn-input');
  await O.click('#acn-input', { clickCount: 3 }); await O.keyboard.type('http://evil.example'); await O.keyboard.press('Enter');
  ok(await waitFor(() => O.$eval('#acn-err', (e) => /cannot be an address or a link/.test(e.textContent))), 'rename: the same validation as the name dialog');
  await O.click('#acn-input', { clickCount: 3 }); await O.keyboard.type('Sara Settings'); await O.keyboard.press('Enter');
  ok(await waitFor(async () => (await sql`SELECT name FROM users WHERE email = ${SARA}`)[0].name === 'Sara Settings') && await waitFor(() => O.$eval('#acct-name', (n) => n.textContent === 'Sara Settings')), 'rename: saved, the page shows it');
  ok((await sql`SELECT details FROM audit_log WHERE action = 'account.renamed' ORDER BY id DESC LIMIT 1`)[0].details.source === 'account', '...recorded with the source "account"');
  // notification default
  const settle = async (sel) => { await O.$eval(sel, (e) => e.scrollIntoView({ block: 'center' })); await sleep(400); };   // scrolled into view and still, so the click lands (a scroll would also close the list)
  const pickMode = async (sel, label) => { await settle(sel); await O.click(sel); await O.waitForSelector('.sel-list [role=option]'); await O.evaluate((l) => [...document.querySelectorAll('.sel-list [role=option]')].find((o) => o.textContent.includes(l)).click(), label); await sleep(300); };
  ok(await O.$eval('#acct-notify-mode', (b) => b.getAttribute('role') === 'combobox' && /Named links \+ daily summary/.test(b.textContent)) && await O.$$eval('select', (s) => s.length) === 0, 'Notifications: a custom select (never a native one), on "Named links + daily summary" by default');
  await O.waitForSelector('#dev-list .dev-item'); await settle('#acct-notify-mode');   // the page has settled (the devices list is in)
  await O.click('#acct-notify-mode'); await O.waitForSelector('.sel-list [role=option]');
  ok((await O.$$eval('.sel-list [role=option]', (o) => o.map((x) => x.textContent.split(/(?<=[a-z])(?=An |One |No )/)[0].trim()))).length === 4, 'it offers the four modes');
  await looks(O, 'notify-select', { after: () => O.$eval('#acct-notify-mode', (b) => b.getAttribute('aria-expanded') === 'false' && b.click()) });
  await O.keyboard.press('Escape');
  await pickMode('#acct-notify-mode', 'Off');
  ok(await waitFor(async () => (await sql`SELECT notify_default FROM users WHERE email = ${SARA}`)[0].notify_default === 'off'), 'choosing Off is saved');
  const d2 = (await (await api('POST', '/api/decks', {})).json()).id;
  ok((await sql`SELECT notify_mode FROM deck_settings WHERE deck_id = ${d2}`)[0]?.notify_mode === 'off', 'a deck created afterwards starts with view emails off');
  await pickMode('#acct-notify-mode', 'Named links'); await waitFor(async () => (await sql`SELECT notify_default FROM users WHERE email = ${SARA}`)[0].notify_default === 'links');
  // passkeys
  await O.waitForSelector('#pk-add', { visible: true }); await O.$eval('#pk-add', (b) => b.click());
  ok(await waitFor(async () => (await sql`SELECT 1 FROM passkeys WHERE user_id = (SELECT id FROM users WHERE email = ${SARA})`).length === 1) && await waitFor(() => O.$$eval('#pk-list .pk-item', (l) => l.length === 1)), 'Passkeys: Add on the page registers one (the sign-in is fresh) and lists it');
  await O.evaluate(() => [...document.querySelectorAll('#pk-list button')].find((b) => /Rename/.test(b.getAttribute('aria-label'))).click());
  await O.waitForSelector('#pk-list input'); await O.$eval('#pk-list input', (i) => i.select()); await O.keyboard.type('Work laptop'); await O.keyboard.press('Enter');
  ok(await waitFor(async () => (await sql`SELECT name FROM passkeys WHERE user_id = (SELECT id FROM users WHERE email = ${SARA})`)[0]?.name === 'Work laptop'), 'a passkey is renamed in the list');
  await looks(O, 'profile', { full: true });
  await O.setViewport(DESK);
  await O.evaluate(() => [...document.querySelectorAll('#pk-list button')].find((b) => /Remove/.test(b.getAttribute('aria-label'))).click());
  await O.waitForSelector('#cf-ok'); await O.click('#cf-ok');
  ok(await waitFor(async () => (await sql`SELECT 1 FROM passkeys WHERE user_id = (SELECT id FROM users WHERE email = ${SARA})`).length === 0), 'a passkey is removed after the confirm dialog');
  await O.goto(`${URL0}/account#passkeys`, { waitUntil: 'networkidle2' }); await ready(O);
  ok(await waitFor(() => O.evaluate(() => document.activeElement?.id === 'pk-add')), '/account#passkeys opens with the Passkeys section focused');
  // devices: a second browser
  const ctx2 = await browser.createBrowserContext(), S = await human(ctx2, { ua: UA2, country: 'GB' });
  await signIn(S, SARA);
  await O.goto(`${URL0}/account`, { waitUntil: 'networkidle2' }); await ready(O);
  await O.waitForSelector('#dev-list .dev-item');
  const rows = await O.$$eval('#dev-list .dev-item', (l) => l.map((x) => ({ t: x.textContent, cur: x.classList.contains('current') })));
  ok(rows.length === 2 && rows[0].cur && /This device/.test(rows[0].t) && /Chrome on Windows/.test(rows[0].t) && /Ghana/.test(rows[0].t) && /Firefox on Linux/.test(rows[1].t) && /United Kingdom/.test(rows[1].t), `Devices: this device first and marked, then the other, with browser, system and country (${rows.map((r) => r.t.slice(0, 40)).join(' | ')})`);
  ok(!rows.some((r) => /Mozilla|203\./.test(r.t)), 'no user agent or address is shown');
  await looks(O, 'devices', { focus: '#acct-devices' });
  await O.setViewport(DESK);
  await O.click('#dev-list .dev-item:not(.current) button');
  ok(await waitFor(() => O.$$eval('#dev-list .dev-item', (l) => l.length === 1)) && await waitFor(async () => (await S.evaluate(async () => (await fetch('/api/auth/me')).json())).email === null), 'Sign out on the other device: it is signed out (checked in the other browser), the list shrinks');
  await signIn(S, SARA);
  await O.reload({ waitUntil: 'networkidle2' }); await ready(O); await O.waitForSelector('#dev-out-all:not([hidden])');
  await O.click('#dev-out-all'); await O.waitForSelector('#cf-ok'); await O.click('#cf-ok');
  ok(await waitFor(async () => (await S.evaluate(async () => (await fetch('/api/auth/me')).json())).email === null) && (await O.evaluate(async () => (await fetch('/api/auth/me')).json())).email === SARA, 'Sign out of all other devices: the other browser is out, this one stays');
  ok(await O.$('#dev-out-every') !== null && !(await O.evaluate(() => { document.querySelector('#btn-acct').click(); return [...document.querySelectorAll('.menu [role=menuitem]')].some((b) => /all devices/i.test(b.textContent)); })), '"Sign out of all devices" is on the page, not in the menu');
  await O.keyboard.press('Escape');
  await ctx2.close();
  // Pro on the page
  await sql`DELETE FROM pro_waitlist WHERE user_id = (SELECT id FROM users WHERE email = ${SARA})`;
  await O.reload({ waitUntil: 'networkidle2' }); await ready(O);
  await O.waitForSelector('#acct-pro:not([hidden])'); await O.$eval('#acct-pro', (b) => b.click()); ok(await waitFor(() => O.$eval('#acct-listed', (n) => !n.hidden && /Thanks! We'll email you when Pro launches/.test(n.textContent))), 'Pro (on the page): Join shows the thanks text');
  // export
  await O.evaluate(() => document.getElementById('acct-export').scrollIntoView({ block: 'center' }));
  await O.click('#acct-export');
  ok(await waitFor(() => O.$eval('#acct-data-status', (s) => /Downloaded decks-data\.json: \d+ decks?/.test(s.textContent))) && (await sql`SELECT 1 FROM audit_log WHERE action = 'account.exported'`).length === 1, 'Download my data: the file is made on demand and the export is logged');
  await looks(O, 'export', { focus: '#acct-data-status' });
  await O.setViewport(DESK);

  /* ---- 3b. emails about views: the Share control, and the daily summary email ---- */
  await O.goto(`${URL0}/e/${deckId}`, { waitUntil: 'networkidle2' }); await ready(O);
  await O.waitForSelector('#btn-share'); await O.click('#btn-share'); await O.waitForSelector('#sh-notify-mode');
  ok(await O.$eval('#sh-notify-mode', (b) => b.getAttribute('role') === 'combobox' && /Named links \+ daily summary/.test(b.textContent)) && await O.$$eval('select', (s) => s.length) === 0 && await O.$eval('#sh-notify-hint', (h) => /first time a named link|named link is opened for the first time/.test(h.textContent) || /named link/.test(h.textContent)), 'Share: "Emails about views" is a custom select on the default mode, with its explanation');
  await O.click('#sh-notify-mode'); await O.waitForSelector('.sel-list [role=option]');
  ok((await O.$$eval('.sel-list [role=option]', (o) => o.length)) === 4, 'Share: four modes (Named links + daily summary, Every new viewer, Daily summary only, Off)');
  await O.evaluate(() => [...document.querySelectorAll('.sel-list [role=option]')].find((o) => o.textContent.includes('Daily summary only')).click()); await sleep(400);
  ok(await waitFor(async () => (await sql`SELECT notify_mode FROM deck_settings WHERE deck_id = ${deckId}`)[0]?.notify_mode === 'daily'), 'choosing "Daily summary only" is saved for the deck');
  await looks(O, 'share-notify', { focus: '#sh-notify-mode' });
  await O.setViewport(DESK); await O.keyboard.press('Escape'); await sleep(300);
  { // the daily summary email, rendered as a mail client would show it
    const { digestEmail } = await import('../lib/emails.js');
    const mail = digestEmail({ person: 'Sara Settings', day: new Date('2026-12-02T00:00:00Z'), profileUrl: URL0 + '/account', decks: [
      { id: 'a', title: 'Series A pitch', opens: 14, viewers: 9, medianMs: 187000, completed: 6, topSlide: { n: 7, title: 'Pricing' }, links: ['For Acme', 'Northwind'], url: URL0 + '/e/a/analytics', unsubUrl: URL0 + '/api/v?u=x' },
      { id: 'b', title: 'Board update, Q4', opens: 3, viewers: 3, medianMs: 64000, completed: 1, topSlide: { n: 2, title: '' }, links: [], url: URL0 + '/e/b/analytics', unsubUrl: URL0 + '/api/v?u=y' }] });
    ok(/^17 views of your decks yesterday$/.test(mail.subject), 'the summary subject counts the views');
    const M = await human(await browser.createBrowserContext());
    await M.setContent(mail.html, { waitUntil: 'load' });
    for (const w of [1440, 390]) {
      await M.setViewport({ width: w, height: w > 500 ? 1000 : 844 }); await sleep(250);
      for (const t of ['light', 'dark']) { await M.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: t }]); await sleep(250); await shot(M, `U-digest-email-${w}-${t}`); }
    }
    await M.close();
  }

  /* ---- 4. delete my account (a second account, so the first can be looked at afterwards) ---- */
  const ctxT = await browser.createBrowserContext(), T = await human(ctxT);
  await signIn(T, TOM);
  const cookieT = (await T.cookies(URL0)).map((c) => `${c.name}=${c.value}`).join('; ');
  const td = (await (await fetch(URL0 + '/api/decks', { method: 'POST', headers: { ...J, Cookie: cookieT }, body: '{}' })).json()).id;
  await fetch(`${URL0}/api/decks/${td}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: cookieT, 'Content-Type': 'application/octet-stream' }, body: IMG });
  ok([...dev.priv.files.keys()].some((k) => k.startsWith(`decks/${td}/`)), '(setup: the second account has a deck with an image)');
  await T.goto(`${URL0}/account`, { waitUntil: 'networkidle2' }); await ready(T);
  await T.click('#acct-delete'); await T.waitForSelector('#dlg-delete[open]');
  ok(await T.$eval('#del-go', (b) => b.disabled) && /Type your email address to confirm/.test(await T.$eval('label[for=del-email]', (l) => l.textContent)) && /decks/i.test(await T.$eval('#del-p', (p) => p.textContent)) && /stay with their owners/.test(await T.$eval('#del-p', (p) => p.textContent)), 'the dialog explains what goes and what stays, and Delete is disabled');
  await T.type('#del-email', 'someone.else@example.com');
  ok(await T.$eval('#del-go', (b) => b.disabled), 'a different address keeps it disabled');
  await looks(T, 'delete-dialog');
  await T.setViewport(DESK);
  await T.click('#del-email', { clickCount: 3 }); await T.type('#del-email', TOM);
  ok(await T.$eval('#del-go', (b) => !b.disabled), 'the account\'s own address enables it');
  await sql`UPDATE sessions SET created_at = now() - interval '2 hours' WHERE user_id = (SELECT id FROM users WHERE email = ${TOM})`;
  await T.click('#del-go');
  ok(await waitFor(() => T.$('#dlg-signin[open]')) && /confirm it.s you/i.test(await T.$eval('#dlg-signin', (d) => d.textContent)), 'an older sign-in: "confirm it\'s you" runs the normal sign-in first');
  await sql`DELETE FROM rate_limits`;
  await T.type('#si-email', TOM); await T.click('#si-send'); await T.waitForSelector('#si-code'); await T.type('#si-code', lastCode(TOM));
  ok(await waitFor(() => T.$('#dlg-delete[open]')), 'after signing in again the delete dialog is back');
  await T.type('#del-email', TOM); await T.click('#del-go');
  ok(await waitFor(() => T.$('#acct-done')), 'the account is deleted: a calm confirmation');
  ok((await sql`SELECT 1 FROM users WHERE email = ${TOM}`).length === 0 && (await sql`SELECT 1 FROM decks WHERE id = ${td}`).length === 0 && ![...dev.priv.files.keys()].some((k) => k.startsWith(`decks/${td}/`)), 'the account, its deck and the deck\'s files are gone');
  ok((await T.evaluate(async () => (await fetch('/api/auth/me')).json())).email === null && await T.$('#btn-signin') !== null, 'this browser is signed out');
  await looks(T, 'deleted');
  await ctxT.close(); await ownerCtx.close();
}

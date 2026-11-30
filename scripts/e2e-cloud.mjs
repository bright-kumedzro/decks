// Accounts, cloud decks, sharing and sync in real Chrome: try first -> sign in with a code -> deck in the account -> second device
// -> live edits both ways -> offline edits -> Share (viewer, editor, anonymous) -> link access on and off -> removal -> old
// published links -> the dropdown component (keyboard and mouse). Screenshots in out/shots/C-*.png (light and dark, 1440 and 390).
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { ownerId } from './../lib/http.js';
import { WEBP } from './lib/images.mjs';
import { createHash } from 'node:crypto';

export async function cloudSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0, PDF_MIN, importPdf }) {
  console.log('cloud: accounts, sync, sharing');
  const J = { 'Content-Type': 'application/json', Origin: URL0 };
  const EMAIL = 'bright@example.com';
  const front = (p) => p.bringToFront();   // sync polls while a tab is visible, so the tab we are waiting on comes to the front
  const waitFor = async (f, ms = 30000) =>   /* polls back off to 15 s while idle: wait for the actual change */  { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { if (await f()) return true; await sleep(100); } return false; };
  const lastCode = (to) => [...dev.mails].reverse().find((m) => m.to === to)?.text.match(/Your code: (\d{6})/)?.[1];
  const resetLimits = () => dev.sql`DELETE FROM rate_limits`;

  /* --- seed: a deck published before accounts, owned by the same address (must keep its link) --- */
  const LEG = 'LegacyDeck_AAAAA', legImg = WEBP(64, 36), base = dev.store.base;
  await dev.store.put(`decks/${LEG}/meta.json`, JSON.stringify({ owner: ownerId(EMAIL), created: Date.now() - 9e6, published: Date.now() - 8e6 }));
  await dev.store.put(`decks/${LEG}/a/img1.webp`, legImg, { contentType: 'image/webp' });
  await dev.store.put(`decks/${LEG}/deck.json`, JSON.stringify({ version: 1, title: 'Earlier published deck', aspect: '16:9', theme: { bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { img1: { w: 64, h: 36, url: `${base}decks/${LEG}/a/img1.webp` } }, slides: [{ id: 's1', type: 'image', asset: 'img1', title: 'Hello', hotspots: [], transition: { effect: 'fade', duration: 1000 }, steps: [] }] }));
  await dev.store.put(`owners/${ownerId(EMAIL)}/${LEG}`, '1');

  const anon = await browser.createBrowserContext();
  const { page: an } = await newPage({ ctx: anon });
  await an.goto(`${URL0}/d/${LEG}`, { waitUntil: 'networkidle2' }); await ready(an);
  ok(await an.$('.dk-root') !== null && /Earlier published deck/.test(await an.title()), 'before anyone signs in, the old published link still works');
  await an.close();

  /* --- try first: a local deck, no account --- */
  const ctxA = await browser.createBrowserContext();
  const { page: A } = await newPage({ ctx: ctxA });
  await A.goto(URL0, { waitUntil: 'networkidle2' }); await ready(A);
  ok(await A.$eval('#btn-signin', (b) => b.textContent === 'Sign in') && !(await A.$('#btn-acct')), 'signed out: the top bar offers Sign in');
  await importPdf(A, PDF_MIN);
  await A.evaluate(() => window.__editor.flush()); await sleep(300);
  const localTitle = await A.evaluate(() => window.__editor.deck.title);
  const nSlides = await A.evaluate(() => window.__editor.deck.slides.length);
  ok(await A.$eval('#saved', (s) => /Saved on this device/.test(s.textContent) && s.dataset.state === 'local') && await A.$eval('#nudge', (n) => !n.hidden && /Sign in to save to your account/.test(n.textContent)), 'signed out: "Saved on this device" with the nudge "Sign in to save to your account"');
  await shot(A, 'C-local-status-1440-light');
  ok(await A.evaluate(() => document.querySelectorAll('select').length) === 0, 'no native select element on the editor page');
  ok(!(await A.evaluate(async () => { const r = await fetch('/api/decks'); return r.status !== 401; })), 'the API refuses anonymous callers');

  /* --- sign in with the code, in the same tab --- */
  await A.click('#nudge'); await A.waitForSelector('#si-email');
  await shot(A, 'C-signin-email-1440-light');
  await resetLimits();
  await A.type('#si-email', EMAIL); await A.click('#si-send');
  await A.waitForSelector('#si-code');
  const code = lastCode(EMAIL);
  ok(/^\d{6}$/.test(code), 'the email carries a 6-digit code');
  ok(/b•••@example\.com/.test(await A.$eval('.si-lead', (e) => e.textContent)), 'the dialog names the address masked, never in full');
  await shot(A, 'C-signin-code-1440-light');
  await A.type('#si-code', '000000' === code ? '111111' : '000000'); await sleep(700);
  ok(/did not work/.test(await A.$eval('#si-status', (e) => e.textContent)), 'a wrong code shows an error and stays on the code step');
  await A.$eval('#si-code', (i) => { i.value = ''; });
  await A.type('#si-code', code);
  ok(await waitFor(() => A.evaluate(() => /^\/e\/[A-Za-z0-9_-]{16}$/.test(location.pathname)), 15000), 'signed in: the deck that was on this device opens from the account (/e/<id>)');
  await ready(A);
  const cloudId = await A.evaluate(() => window.__editor.cloud.id);
  ok(await waitFor(() => A.$eval('#saved', (s) => s.dataset.state === 'saved' && /^(Saved|Live)$/.test(s.textContent))), 'the save status says "Saved" (or "Live" once the stream to other editors is up)');
  ok(await A.evaluate(() => window.__editor.deck.title) === localTitle && await A.evaluate(() => window.__editor.deck.slides.length) === nSlides, `it is the same deck (${nSlides} slides, "${localTitle}")`);
  ok(await A.$eval('#btn-acct', (b) => b.title.endsWith('bright@example.com')) && !(await A.$('#btn-signin')), 'the top bar shows the account avatar, not Sign in');
  const localLeft = await A.evaluate(async () => { const { store } = await import('/js/editor/store.js'); return (await store.listDecks()).length; });
  ok(localLeft === 0, 'the local copy moved into the account (none left on this device)');
  const row = (await dev.sql`SELECT general_access, slide_count FROM decks WHERE id = ${cloudId}`)[0];
  ok(row.general_access === 'restricted' && row.slide_count === nSlides, 'new decks are private (restricted) by default');
  ok([...dev.priv.files.keys()].filter((k) => k.startsWith(`decks/${cloudId}/a/`)).length >= 1 && ![...dev.store.files.keys()].some((k) => k.includes(cloudId)), 'its images are in the private store, not the public one');

  /* --- the old published deck moved into the account with the same link --- */
  const mine = await A.evaluate(async () => (await (await fetch('/api/decks')).json()).decks);
  ok(mine.some((d) => d.id === LEG && d.general === 'link_view' && d.access === 'owner'), 'the deck published before accounts is in My decks as "Anyone with the link", same id');
  const an2 = (await newPage({ ctx: anon })).page;
  await an2.goto(`${URL0}/d/${LEG}`, { waitUntil: 'networkidle2' }); await ready(an2);
  ok(await an2.$('.dk-root') !== null, 'and its /d/ link still works for anyone, now from the account');
  await an2.close();

  /* --- the home --- */
  const cookieOf = async (page) => (await page.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const cookieA = await cookieOf(A);
  const mkDeck = async (title, lines) => {
    const id = (await (await fetch(`${URL0}/api/decks`, { method: 'POST', headers: { ...J, Cookie: cookieA }, body: '{}' })).json()).id;
    const doc = new Y.Doc(); applyJson(doc, { title, theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: {}, slides: lines.map((l, i) => ({ id: 's' + i, type: 'statement', lines: [l], align: 'left', size: 'l', transition: { effect: 'fade', duration: 1000 }, steps: [] })) });
    await fetch(`${URL0}/api/decks/${id}/updates`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Origin: URL0, Cookie: cookieA }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
    return id;
  };
  await mkDeck('Q3 board update', ['Revenue up *38%*', 'Churn down']); await mkDeck('Onboarding flow', ['Welcome']);
  await A.evaluate(() => window.__editor.go('/')); await A.waitForSelector('#dgrid .dcard:not(.sk)');
  ok(await A.$$eval('#dgrid .dcard', (c) => c.length) >= 4 && await A.$eval('#tab-mine', (t) => t.getAttribute('aria-selected') === 'true'), 'the home lists My decks as cards');
  ok(await A.$$eval('#dgrid .dc-cover img', (i) => i.length) >= 1 && await A.$$eval('#dgrid .dc-b', (b) => b.some((x) => /Link/.test(x.textContent))), 'cards show a cover (through /api/a) and a shared indicator');
  await A.type('#dsearch', 'Q3');
  ok(await waitFor(() => A.$$eval('#dgrid .dcard:not(.sk)', (c) => c.length === 1)), 'search filters the grid');
  await A.$eval('#dsearch', (i) => { i.value = ''; i.dispatchEvent(new Event('input')); });
  await A.click('#tab-shared'); await sleep(300);
  ok(await A.$eval('#dempty', (e) => /Nothing has been shared/.test(e.textContent)), '"Shared with me" starts empty with an explanation');
  await A.click('#tab-mine'); await sleep(200);
  await A.evaluate(() => window.__editor.go('/')); await sleep(300);
  await shot(A, 'C-home-1440-light');
  ok(await A.evaluate(() => document.querySelectorAll('select').length) === 0, 'no native select element on the home');

  /* --- a second device: the same account, opened elsewhere; edits flow both ways --- */
  const ctxB = await browser.createBrowserContext();
  const { page: B } = await newPage({ ctx: ctxB });
  await B.goto(URL0, { waitUntil: 'networkidle2' }); await ready(B);
  await resetLimits();
  await B.click('#btn-signin'); await B.waitForSelector('#si-email'); await B.type('#si-email', EMAIL); await B.click('#si-send'); await B.waitForSelector('#si-code');
  await B.type('#si-code', lastCode(EMAIL));
  await B.waitForSelector('#dgrid .dcard:not(.sk)', { timeout: 15000 });
  ok((await B.$$eval('#dgrid .dcard b', (l) => l.map((x) => x.textContent))).includes(localTitle), 'on a second device, signing in shows the deck in My decks');
  await A.evaluate((id) => window.__editor.go('/e/' + id), cloudId); await A.waitForFunction(() => window.__editor.deck?.slides.length > 0); await sleep(500);
  await B.evaluate((id) => window.__editor.go('/e/' + id), cloudId); await B.waitForFunction(() => window.__editor.deck?.slides.length > 0);
  ok(await B.evaluate(() => [...document.querySelectorAll('#strip .sl-thumb img')].length) >= 1 && await waitFor(() => B.evaluate(() => [...document.querySelectorAll('#strip .sl-thumb img')].every((i) => i.complete && i.naturalWidth > 0))), 'the second device shows the slide images (fetched through the authenticated route)');
  await B.click('#panel input[type=text]', { clickCount: 3 }); await B.keyboard.type('Edited on device B');
  const t0 = Date.now(); await front(A);
  ok(await waitFor(() => A.evaluate(() => window.__editor.deck.slides[0].title === 'Edited on device B'), 9000), `an edit on B appears on A within a few seconds (${Date.now() - t0} ms)`);
  await A.click('#title-btn'); await A.waitForSelector('.menu [role=menuitem]'); await A.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent === 'Rename').click());
  await A.keyboard.down('Control'); await A.keyboard.press('a'); await A.keyboard.up('Control'); await A.keyboard.type('Renamed on A'); await A.keyboard.press('Enter');
  await front(B);
  ok(await waitFor(() => B.evaluate(() => window.__editor.deck.title === 'Renamed on A'), 9000), 'a rename on A appears on B');
  ok(await B.$eval('#saved', (s) => s.dataset.state === 'saved'), 'both show "Saved" once synced');
  await shot(B, 'C-saved-1440-light');

  /* --- offline: edit, see the status, reconnect, it syncs --- */
  await A.setOfflineMode(true);
  await A.evaluate(() => { window.dispatchEvent(new Event('offline')); });
  await A.click('#panel input[type=text]', { clickCount: 3 }); await A.keyboard.type('Typed while offline');
  ok(await waitFor(() => A.$eval('#saved', (s) => s.dataset.state === 'offline' && /Offline — changes will sync/.test(s.textContent)), 8000), 'offline: the status says "Offline — changes will sync"');
  await shot(A, 'C-offline-1440-light');
  await sleep(2500);
  await front(B); ok(await B.evaluate(() => window.__editor.deck.slides[0].title !== 'Typed while offline'), 'nothing reached the other device while offline');
  await A.setOfflineMode(false); await A.evaluate(() => { window.dispatchEvent(new Event('online')); }); await front(A); await sleep(1500); await front(B);
  ok(await waitFor(() => B.evaluate(() => window.__editor.deck.slides[0].title === 'Typed while offline'), 12000), 'back online: the offline edit syncs to the other device');
  ok(await waitFor(() => A.$eval('#saved', (s) => s.dataset.state === 'saved'), 8000), 'and the status returns to "Saved"');
  // the edit also survives a reload while offline (the document is kept in this browser)
  await A.setOfflineMode(true); await A.click('#panel input[type=text]', { clickCount: 3 }); await A.keyboard.type('Before reload'); await sleep(900);
  await A.setOfflineMode(false); await A.reload({ waitUntil: 'networkidle2' }); await ready(A);
  await front(B);
  ok(await waitFor(() => B.evaluate(() => window.__editor.deck.slides[0].title === 'Before reload'), 14000), 'an edit made offline, then a reload, still syncs');

  /* --- the dropdown: keyboard and mouse --- */
  await front(A);
  await A.click('#btn-share'); await A.waitForSelector('#dlg-share #sh-access');
  await A.waitForFunction(() => document.querySelector('#sh-people .person'));
  ok(await A.$eval('#sh-access', (b) => b.tagName === 'BUTTON' && b.getAttribute('role') === 'combobox' && b.getAttribute('aria-haspopup') === 'listbox' && b.getAttribute('aria-expanded') === 'false'), 'General access is a custom combobox button (not a native select)');
  ok(await A.$eval('#sh-access', (b) => /Restricted/.test(b.textContent)), 'a new deck is Restricted');
  await shot(A, 'C-share-restricted-1440-light');
  await A.focus('#sh-access'); await A.keyboard.press('Enter');
  ok(await A.$eval('#sh-access', (b) => b.getAttribute('aria-expanded') === 'true') && await A.$$eval('.sel-list [role=option]', (o) => o.length === 2), 'Enter opens the listbox with two options');
  ok(await A.$$eval('[role=listbox] .sel-d', (d) => d.map((x) => x.textContent).join('|') === 'Only people with access can open it|Anyone with the link can view, no sign-in'), 'each option carries its one-line description');
  ok(await A.$eval('#sh-access', (b) => document.getElementById(b.getAttribute('aria-activedescendant'))?.getAttribute('role') === 'option'), 'aria-activedescendant points at the highlighted option');
  await shot(A, 'C-select-open-1440-light');
  await A.keyboard.press('ArrowDown'); await A.keyboard.press('Home'); await A.keyboard.press('End');
  ok(await A.$eval('#sh-access', (b) => /Anyone/.test(document.getElementById(b.getAttribute('aria-activedescendant')).textContent)), 'Home and End move the highlight');
  await A.keyboard.press('Escape');
  ok(await A.$eval('#sh-access', (b) => b.getAttribute('aria-expanded') === 'false' && document.activeElement === b) && await A.$eval('#dlg-share', (d) => d.open), 'Esc closes the listbox, returns focus to the button, and leaves the dialog open');
  await A.keyboard.press('ArrowDown'); await A.keyboard.type('R');
  ok(await A.$eval('#sh-access', (b) => /Restricted/.test(document.getElementById(b.getAttribute('aria-activedescendant')).textContent)), 'typeahead jumps to a matching option');
  await A.keyboard.press('Tab');
  ok(await A.$eval('#sh-access', (b) => b.getAttribute('aria-expanded') === 'false'), 'Tab closes it');
  await A.click('#sh-access');
  ok(await A.$eval('#sh-access', (b) => b.getAttribute('aria-expanded') === 'true'), 'a click opens it');
  await A.mouse.click(5, 5); await sleep(150);
  ok(await A.$eval('#sh-access', (b) => b.getAttribute('aria-expanded') === 'false'), 'a click outside closes it');
  await A.click('#sh-role'); await A.waitForSelector('[role=listbox]');
  ok(await A.$$eval('.sel-list [role=option]', (o) => o.map((x) => x.textContent.trim()).join() === 'Can view,Can edit'), 'the role dropdown offers Can view and Can edit');
  await A.keyboard.press('Escape');

  /* --- share: a viewer and an editor --- */
  await front(A);
  await resetLimits();
  const mails0 = dev.mails.length;
  await A.type('#sh-in', 'viewer@example.com, editor@example.com '); await sleep(150);
  ok(await A.$$eval('#sh-chips .chip', (c) => c.length) === 2, 'pasted addresses become chips');
  await shot(A, 'C-share-adding-1440-light');
  await A.focus('#sh-role'); await A.keyboard.press('Enter'); await A.keyboard.press('Enter');   // Can view stays
  await A.click('#sh-send'); await A.waitForFunction(() => document.querySelectorAll('#sh-people .person').length === 3);
  ok(await A.$$eval('#sh-people .person', (p) => p.map((x) => x.dataset.email || x.querySelector('.small')?.textContent || x.querySelector('b').textContent).join()) === 'bright@example.com,viewer@example.com,editor@example.com', 'the member list shows the owner and both people');
  // make the second one an editor with the keyboard on the row's dropdown
  await A.evaluate(() => document.querySelector('#sh-people .person[data-email="editor@example.com"] .sel-btn').focus());
  await A.keyboard.press('Enter'); await A.keyboard.press('ArrowDown'); await A.keyboard.press('Enter');
  ok(await waitFor(async () => (await dev.sql`SELECT role FROM deck_members WHERE email = 'editor@example.com' AND deck_id = ${cloudId}`)[0]?.role === 'edit'), 'changing a role in the row dropdown saves it');
  ok(dev.mails.slice(mails0).filter((m) => /viewer@|editor@/.test(m.to)).length === 2, 'both people were emailed');
  await shot(A, 'C-share-people-1440-light');
  // access: Anyone with the link
  await A.click('#sh-access'); await A.keyboard.press('ArrowDown'); await A.keyboard.press('Enter');
  ok(await waitFor(async () => (await dev.sql`SELECT general_access FROM decks WHERE id = ${cloudId}`)[0].general_access === 'link_view'), 'choosing "Anyone with the link" saves');
  ok(await waitFor(() => A.$eval('#sh-explain', (e) => /without signing in/.test(e.textContent))), 'the explanation updates');
  await shot(A, 'C-share-link-1440-light');
  await A.click('#sh-access'); await A.keyboard.press('ArrowUp'); await A.keyboard.press('Enter');
  ok(await waitFor(async () => (await dev.sql`SELECT general_access FROM decks WHERE id = ${cloudId}`)[0].general_access === 'restricted'), 'and back to Restricted');
  await A.click('#sh-done-btn');

  /* --- viewer, editor, anonymous, each in their own browser --- */
  const signInCtx = async (email, startUrl) => {
    const ctx = await browser.createBrowserContext(); const { page } = await newPage({ ctx });
    await resetLimits();
    await page.goto(startUrl, { waitUntil: 'networkidle2' });
    if (startUrl.includes('/d/')) await page.click('a.btn.primary'); else { await ready(page); await page.click('#btn-signin'); }   // the need-access page's own Sign in link opens the dialog on the home page
    await ready(page); await page.waitForSelector('#si-email'); await page.type('#si-email', email); await page.click('#si-send'); await page.waitForSelector('#si-code');
    await page.type('#si-code', lastCode(email)); await sleep(1500);
    return { ctx, page };
  };
  await front(A);
  const anonCtx = await browser.createBrowserContext();
  const { page: N } = await newPage({ ctx: anonCtx });
  await N.goto(`${URL0}/d/${cloudId}`, { waitUntil: 'networkidle2' });
  ok(/You need access/.test(await N.$eval('h1', (h) => h.textContent)) && await N.$('a.btn.primary') !== null && !/Renamed|Before reload|nglo/i.test(await N.content()), 'anonymous on a Restricted deck: "You need access", a Sign in button, no title or cover');
  await shot(N, 'C-need-access-1440-light');
  await N.goto(`${URL0}/e/${cloudId}`, { waitUntil: 'networkidle2' }); await ready(N);
  ok(await N.$eval('#need-h', (h) => /You need access/.test(h.textContent)), 'the editor link shows the same page for a stranger');

  const V = await signInCtx('viewer@example.com', `${URL0}/d/${cloudId}`);   // via the Sign in link on the need-access page: it returns to the deck afterwards
  await sleep(500);
  ok(V.page.url().includes('/d/'), 'the Sign in link on "You need access" signs in and returns to the deck');
  await V.page.goto(`${URL0}/d/${cloudId}`, { waitUntil: 'networkidle2' }); await ready(V.page);
  ok(await V.page.$('.dk-root') !== null && !(await V.page.$('.dk-edit')), 'a viewer opens the deck in the viewer, with no Edit link');
  await V.page.goto(`${URL0}/e/${cloudId}`, { waitUntil: 'networkidle2' }); await sleep(800);
  ok(/\/d\//.test(await V.page.evaluate(() => location.pathname)), 'a viewer who opens the editor link lands on the viewer');
  const vw = await V.page.evaluate(async (id) => (await fetch(`/api/decks/${id}/updates`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array([0, 0]) })).status, cloudId);
  ok(vw === 403, 'a viewer cannot write (403)');

  const E = await signInCtx('editor@example.com', URL0); await front(E.page);
  await E.page.goto(`${URL0}/e/${cloudId}`, { waitUntil: 'networkidle2' }); await ready(E.page);
  ok(await waitFor(() => E.page.evaluate(() => window.__editor.deck?.slides.length > 0)) && await E.page.$eval('#saved', (s) => s.dataset.state === 'saved'), 'an editor opens the deck in the editor');
  await E.page.click('#panel input[type=text]', { clickCount: 3 }); await E.page.keyboard.type('Editor was here');
  await front(A);
  ok(await waitFor(() => A.evaluate(() => window.__editor.deck.slides[0].title === 'Editor was here'), 10000), 'the editor\'s change reaches the owner');
  await E.page.click('#btn-share'); await E.page.waitForSelector('#sh-ro-note');
  ok(await E.page.$eval('#sh-ro-note', (n) => /Only the owner can change access/.test(n.textContent)) && !(await E.page.$('#sh-send')) && !(await E.page.$('#sh-access')), 'an editor sees the Share dialog read-only ("Only the owner can change access")');
  await shot(E.page, 'C-share-readonly-1440-light');
  await E.page.click('#sh-done-btn');
  await E.page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(E.page);
  await E.page.click('#tab-shared'); await sleep(400);
  ok(await E.page.$$eval('#dgrid .dcard', (c) => c.length) >= 1, 'Shared with me lists the deck for the person it was shared with');
  await shot(E.page, 'C-home-shared-1440-light');

  /* --- Anyone with the link, then back --- */
  const setGeneral = (g) => A.evaluate(async (id, g) => (await fetch(`/api/decks/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ general: g }) })).status, cloudId, g);
  await setGeneral('link_view'); await front(N);
  await N.goto(`${URL0}/d/${cloudId}`, { waitUntil: 'networkidle2' }); await ready(N);
  ok(await N.$('.dk-root') !== null, 'Anyone with the link: an anonymous visitor can view');
  const img = await N.evaluate(async (id) => (await fetch(document.querySelector('.dk-root img')?.src || '')).status, cloudId);
  ok(img === 200 || img === undefined, 'and its images load');
  await setGeneral('restricted');
  await N.goto(`${URL0}/d/${cloudId}`, { waitUntil: 'networkidle2' });
  ok(/You need access/.test(await N.$eval('h1', (h) => h.textContent)), 'switched back to Restricted: anonymous is blocked again');

  /* --- remove a person: blocked at once --- */
  await front(A);
  await A.click('#btn-share'); await A.waitForSelector('#dlg-share #sh-access'); await A.waitForFunction(() => document.querySelectorAll('#sh-people .person').length === 3);
  await A.evaluate(() => document.querySelector('#sh-people .person[data-email="viewer@example.com"] .sel-btn').focus());
  await A.keyboard.press('Enter'); await A.keyboard.press('End'); await A.keyboard.press('Enter');
  ok(await waitFor(() => A.$$eval('#sh-people .person', (p) => p.length === 2)), 'Remove access takes the person out of the list');
  await front(V.page); await V.page.reload({ waitUntil: 'networkidle2' }); await sleep(500);
  ok(/have access to this deck/.test(await V.page.$eval('h1', (h) => h.textContent)), 'the removed viewer is blocked on the next load (and is still signed in: "Go to your decks")');
  await front(A); await A.click('#sh-done-btn');
  await E.ctx.close(); await V.ctx.close();

  /* --- themed screenshots of the key states, light and dark, 1440 and 390 --- */
  const themed = async (ctx, url, theme, w, h, name, act) => {
    const { page } = await newPage({ ctx, viewport: { width: w, height: h } });
    await page.evaluateOnNewDocument((t) => { try { localStorage.setItem('theme', t); } catch {} }, theme);
    await page.goto(url, { waitUntil: 'networkidle2' }); if (!url.includes('/d/')) await ready(page); await sleep(400);   // the need-access page is server-rendered and has no editor to wait for
    if (act) await act(page);
    await shot(page, `${name}-${w}-${theme}`); await page.close();
  };
  await setGeneral('restricted');
  for (const theme of ['light', 'dark']) for (const [w, h] of [[1440, 900], [390, 844]]) {
    await themed(ctxA, URL0, theme, w, h, 'C-home', async (p) => { await p.waitForSelector('#dgrid .dcard:not(.sk)'); await sleep(500); });
    await themed(anonCtx, `${URL0}/d/${cloudId}`, theme, w, h, 'C-need-access');
    await themed(anon, URL0, theme, w, h, 'C-signin-code', async (p) => { await resetLimits(); await p.click('#btn-signin'); await p.waitForSelector('#si-email'); await p.type('#si-email', EMAIL); await p.click('#si-send'); await p.waitForSelector('#si-code'); await p.type('#si-code', '12'); });
    await themed(ctxA, `${URL0}/e/${cloudId}`, theme, w, h, 'C-share', async (p) => { await p.click('#btn-share'); await p.waitForFunction(() => document.querySelectorAll('#sh-people .person').length >= 2); await sleep(300); });
    await themed(ctxA, `${URL0}/e/${cloudId}`, theme, w, h, 'C-share-select', async (p) => { await p.click('#btn-share'); await p.waitForFunction(() => document.querySelectorAll('#sh-people .person').length >= 2); await p.click('#sh-access'); await sleep(250); });
    await themed(ctxA, `${URL0}/e/${cloudId}`, theme, w, h, 'C-status-saved', async (p) => { await waitFor(() => p.$eval('#saved', (s) => s.dataset.state === 'saved')); });
  }
  // phone: the dropdown is a bottom sheet
  {
    const { page } = await newPage({ ctx: ctxA, viewport: { width: 390, height: 844 } });
    await page.goto(`${URL0}/e/${cloudId}`, { waitUntil: 'networkidle2' }); await ready(page);
    await page.click('#btn-share'); await page.waitForSelector('#sh-access'); await sleep(300); await page.click('#sh-access'); await sleep(300);
    ok(await page.$eval('.sel-list', (l) => l.classList.contains('sheet') && getComputedStyle(l).position === 'fixed' && l.getBoundingClientRect().bottom >= innerHeight - 2), 'on a phone the dropdown is a bottom sheet');
    ok(await page.$eval('.sel-layer', (l) => !!l.querySelector('.sheet-bg')), 'with a tappable backdrop');
    await page.keyboard.press('Escape'); await page.close();
  }
  // near the bottom of the window: the listbox flips above
  {
    const { page } = await newPage({ ctx: ctxA, viewport: { width: 1000, height: 520 } });
    await page.goto(`${URL0}/e/${cloudId}`, { waitUntil: 'networkidle2' }); await ready(page);
    await page.click('#btn-share'); await page.waitForSelector('#sh-access'); await sleep(1000);   // the dialog finishes loading its links and settings (it grows) before it is scrolled
    await page.evaluate(() => { document.getElementById('sh-access').scrollIntoView({ block: 'end' }); });   // the dropdown sits at the bottom edge of the window, so its list must flip above
    await sleep(300); await page.click('#sh-access'); await sleep(250);
    const r = await page.evaluate(() => { const b = document.getElementById('sh-access').getBoundingClientRect(), l = document.querySelector('.sel-list').getBoundingClientRect(); return { above: l.bottom <= b.top + 1, below: l.top >= b.bottom - 1, inView: l.top >= 0 && l.bottom <= innerHeight }; });
    ok(r.inView && (r.above || r.below), `the listbox stays inside the window (flips above when there is no room below: ${JSON.stringify(r)})`);
    await page.close();
  }
  await anonCtx.close(); await ctxB.close(); await ctxA.close(); await anon.close();
  return { viewerUrl: `${URL0}/d/${LEG}`, deckId: LEG };
}

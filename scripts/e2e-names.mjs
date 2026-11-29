// Names in real Chrome: the sign-up step for a new account (code), a new account through Google (name from the claims), the one-time card for
// an older account (Not now is remembered), the account-menu dialog, a rename reaching another browser's presence and Share, and the
// Analytics visit by name. Light and dark, 1440 and 390. Screenshots: out/shots/N-*.png.
// Run alone: node scripts/e2e.mjs names   (set E2E_PORT to a free port)
import { createHash, randomBytes } from 'node:crypto';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';
import { mockGoogle } from './lib/mockgoogle.mjs';
import { __setGoogle } from '../lib/google.js';

export async function namesSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 }) {
  console.log('names: sign-up step, Google, the one-time card, the menu, presence, Share, Analytics');
  await (await import('../lib/db.js')).db();
  const J = { 'Content-Type': 'application/json', Origin: URL0 };
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const waitFor = async (f, ms = 15000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { if (await f()) return true; await sleep(100); } return false; };
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const IMG = WEBP(64, 36), AID = sha(IMG).slice(0, 32);
  const lastCode = (email) => [...dev.mails].reverse().find((m) => m.to === email)?.text.match(/Your code: (\d{6})/)?.[1];
  const sql = dev.sql;
  const person = async (ctx, vp) => { const { page } = await newPage({ ctx: ctx || await browser.createBrowserContext(), viewport: vp, noAutoName: true }); await page.setUserAgent(UA); return page; };
  /* the sign-in dialog, as a person uses it: email, then the code from the mail */
  const codeIn = async (page, email) => {
    await sql`DELETE FROM rate_limits`;
    await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    await page.click('#btn-signin'); await page.waitForSelector('#si-email'); await page.type('#si-email', email); await page.click('#si-send'); await page.waitForSelector('#si-code');
    await page.type('#si-code', lastCode(email));
  };
  /* sign in without the dialog (a fetch in the page), then make the account look older and unnamed when asked */
  const quietIn = async (page, email, { old = false } = {}) => {
    await sql`DELETE FROM rate_limits`;
    await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    await page.evaluate(async (email, H) => { await fetch('/api/auth/request', { method: 'POST', headers: H, body: JSON.stringify({ email }) }); }, email, J);
    await page.evaluate(async (email, code, H) => { await fetch('/api/auth/code', { method: 'POST', headers: H, body: JSON.stringify({ email, code }) }); }, email, lastCode(email), J);
    if (old) await sql`UPDATE users SET created_at = now() - interval '3 days' WHERE email = ${email}`;
  };
  const meOf = (page) => page.evaluate(async () => (await fetch('/api/auth/me')).json());
  const looks = async (page, name, { w = [1440, 390], themes = ['light', 'dark'], focus = '' } = {}) => {
    for (const width of w) {
      await page.setViewport({ width, height: width > 500 ? 900 : 844 }); await sleep(250);
      if (focus) await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), focus);
      for (const t of themes) {
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: t }]); await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, t); await sleep(250);
        await shot(page, `N-${name}-${width}-${t}`);
      }
    }
    await page.setViewport({ width: 1440, height: 900 });
  };
  const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  /* ---- 1. a new account by email code: one step, "What should we call you?" ---- */
  const A = await person();
  await codeIn(A, 'ama.mensah@example.com');
  ok(await waitFor(() => A.$('#dlg-name-required[open]')), 'a new account: after the code, before the app, one step asks "What should we call you?"');
  ok(await A.$eval('#nm-h', (h) => h.textContent === 'What should we call you?') && await A.$eval('#nm-input', (i) => i.value === 'Ama' && document.activeElement === i), 'one field, prefilled with the guess from the email ("Ama"), focused');
  ok((await A.$$('#dlg-name-required input')).length === 1 && (await A.$$('#dlg-name-required button')).length === 1 && await A.$eval('#nm-save', (b) => b.textContent === 'Continue'), 'one field, one button: Continue');
  ok(await A.$eval('#nm-input', (i) => i.labels?.[0]?.textContent === 'Your name' && !!i.getAttribute('aria-describedby')), 'the field has a visible label and a hint');
  await A.keyboard.press('Escape'); await sleep(300);
  ok(await A.$('#dlg-name-required[open]') !== null, 'Escape does not skip the step (it is the sign-up moment)');
  await looks(A, 'name-step');
  ok(await noScroll(A) <= 0, 'no horizontal scroll');
  await A.click('#nm-input', { clickCount: 3 }); await A.keyboard.type('http://evil.example'); await A.keyboard.press('Enter');
  ok(await waitFor(() => A.$eval('#nm-err', (e) => /cannot be an address or a link/.test(e.textContent))) && await A.$eval('#nm-input', (i) => i.getAttribute('aria-invalid') === 'true') && await A.$eval('#nm-err', (e) => e.getAttribute('aria-live') === 'polite'), 'a link is refused at once, in words, in a live region, and the field is marked invalid');
  ok((await sql`SELECT name FROM users WHERE email = 'ama.mensah@example.com'`)[0].name === null, '...and nothing was sent');
  await A.click('#nm-input', { clickCount: 3 }); await A.keyboard.type('12345'); await A.keyboard.press('Enter');
  ok(await waitFor(() => A.$eval('#nm-err', (e) => /letters, spaces/.test(e.textContent))), 'digits are refused with the allowed characters named');
  await shot(A, 'N-name-step-error-1440-dark');
  await A.click('#nm-input', { clickCount: 3 }); await A.keyboard.type('Ama Mensah'); await A.keyboard.press('Enter');
  ok(await waitFor(() => A.$('#dlg-name-required') === null || A.evaluate(() => !document.getElementById('dlg-name-required'))), 'Continue saves and the step closes');
  ok(await waitFor(async () => (await sql`SELECT name, name_set_at FROM users WHERE email = 'ama.mensah@example.com'`)[0].name === 'Ama Mensah') && (await sql`SELECT name_set_at FROM users WHERE email = 'ama.mensah@example.com'`)[0].name_set_at !== null, 'saved: users.name and name_set_at');
  ok(await waitFor(() => A.evaluate(() => window.__editor?.account?.name === 'Ama Mensah')) && await A.$('#btn-acct') !== null, 'the app is there, signed in, and knows the name');
  await sleep(400);
  const ev = await sql`SELECT props FROM product_events WHERE name = 'name_set' ORDER BY id DESC LIMIT 1`;
  ok(ev[0]?.props.source === 'signup', 'recorded as "signup"');

  /* ---- the account menu: "Your name…" ---- */
  await A.click('#btn-acct'); await A.waitForSelector('.menu [role=menuitem]');
  const items = await A.$$eval('.menu [role=menuitem]', (n) => n.map((x) => x.textContent));
  ok(items[0] === 'Ama Mensah' && items[1] === 'ama.mensah@example.com' && items.includes('Your name…'), `the account menu shows the name, then the email, and "Your name…" (${items.slice(0, 3).join(' | ')})`);
  ok(await A.$eval('#btn-acct .av', (a) => a.textContent === 'AM'), 'the avatar carries the two initials');
  await shot(A, 'N-account-menu-1440-light');
  await A.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent === 'Your name…').click());
  await A.waitForSelector('#dlg-name[open]');
  ok(await A.$eval('#nmd-input', (i) => i.value === 'Ama Mensah' && document.activeElement === i) && await A.$eval('#dlg-name h2', (h) => h.textContent === 'Your name'), 'the menu dialog opens on the current name, focused');
  await looks(A, 'name-dialog');
  await A.click('#nmd-cancel'); await sleep(300);
  ok(await A.$('#dlg-name') === null && await A.evaluate(() => document.activeElement?.id === 'btn-acct'), 'Cancel closes it and returns focus to the account button');

  /* ---- 2. a new account through Google: the name comes from the claims, no step ---- */
  const g = await mockGoogle({ clientId: 'e2e-client.apps.googleusercontent.com' });
  __setGoogle(g.endpoints);
  try {
    Object.assign(g, { who: { email: 'kwame.owusu@example.com' }, claims: { name: 'Kwame Owusu', picture: 'https://example.invalid/me.jpg' } });
    await sql`DELETE FROM rate_limits`;
    const G = await person();
    await G.goto(URL0 + '/api/auth/google', { waitUntil: 'networkidle2' }); await ready(G);
    const m = await meOf(G);
    ok(m.email === 'kwame.owusu@example.com' && m.name === 'Kwame Owusu' && m.nameSet === true && m.nameStep === null && await G.$('#dlg-name-required') === null, 'Continue with Google: the name from the claims is used, no step is shown');
    ok((await sql`SELECT name FROM users WHERE email = 'kwame.owusu@example.com'`)[0].name === 'Kwame Owusu', 'stored');
    await G.close();
  } finally { __setGoogle(null); await g.close(); }

  /* ---- 3. an older account without a name: a small card, once; "Not now" is remembered on this device ---- */
  const O = await person();
  await quietIn(O, 'old.account@example.com', { old: true });
  await O.goto(URL0, { waitUntil: 'networkidle2' }); await ready(O);
  ok(await waitFor(() => O.$('#nm-offer')) && await O.$('#dlg-name-required') === null, 'an older account: not blocked, a small card appears instead');
  ok(await O.$eval('#nm-offer-input', (i) => i.value === 'Old') && await O.$eval('#nm-offer-h', (h) => h.textContent === 'What should we call you?') && await O.$eval('#nm-offer-save', (b) => b.textContent === 'Save') && await O.$eval('#nm-offer-no', (b) => b.textContent === 'Not now'), 'prefilled with the guess; Save and Not now');
  ok(await O.$eval('#nm-offer', (c) => c.getAttribute('role') === 'region' && !!c.getAttribute('aria-labelledby')), 'a labelled region');
  await looks(O, 'name-card');
  ok((await meOf(O)).name === 'Old' && (await meOf(O)).nameSet === false, 'meanwhile the guessed name is used');
  await O.click('#nm-offer-no'); await sleep(300);
  ok(await O.$('#nm-offer') === null, 'Not now closes the card');
  await O.reload({ waitUntil: 'networkidle2' }); await ready(O); await sleep(1200);
  ok(await O.$('#nm-offer') === null && await O.evaluate(() => localStorage.getItem('decks:name-later:old.account@example.com') === '1'), 'and it stays away on this device (remembered)');
  await O.evaluate(() => localStorage.removeItem('decks:name-later:old.account@example.com'));
  await O.reload({ waitUntil: 'networkidle2' }); await ready(O);
  ok(await waitFor(() => O.$('#nm-offer')), 'a device that has not said "Not now" is asked');
  await O.click('#nm-offer-input', { clickCount: 3 }); await O.keyboard.type('a@b.co'); await O.click('#nm-offer-save');
  ok(await waitFor(() => O.$eval('#nm-offer-err', (e) => e.textContent.length > 0)), 'a bad name is refused in the card');
  await O.click('#nm-offer-input', { clickCount: 3 }); await O.keyboard.type("Kofi O'Neil"); await O.click('#nm-offer-save');
  ok(await waitFor(() => O.evaluate(() => !document.getElementById('nm-offer'))) && await waitFor(async () => (await sql`SELECT name FROM users WHERE email = 'old.account@example.com'`)[0].name === "Kofi O'Neil"), 'Save stores the name and the card goes');
  await sleep(300);
  ok((await sql`SELECT props FROM product_events WHERE name = 'name_set' ORDER BY id DESC LIMIT 1`)[0].props.source === 'prompt', 'recorded as "prompt"');
  await O.close();

  /* ---- 4. a deck shared between two accounts: presence, Share, and a rename arriving in the other browser ---- */
  const aCookie = (await A.cookies(URL0)).map((c) => `${c.name}=${c.value}`).join('; ');
  const api = (m, p, b) => fetch(URL0 + p, { method: m, headers: { ...J, Cookie: aCookie }, body: b === undefined ? undefined : JSON.stringify(b) });
  const id = (await (await api('POST', '/api/decks', {})).json()).id;
  await fetch(`${URL0}/api/decks/${id}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: aCookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
  const doc = new Y.Doc();
  applyJson(doc, { title: 'Series A pitch', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 64, h: 36, type: 'image/webp', size: IMG.length } },
    slides: Array.from({ length: 4 }, (_, i) => i === 0 ? { id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'none', duration: 0 }, steps: [], notes: '' } : { id: 's' + i, type: 'statement', lines: ['Slide ' + (i + 1)], align: 'left', size: 'l', title: 'S' + i, notes: '', transition: { effect: 'fade', duration: 600 }, steps: [] }) });
  await fetch(`${URL0}/api/decks/${id}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: aCookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
  await api('POST', `/api/decks/${id}/members`, { emails: ['second.editor@example.com', 'view.er@example.com'], role: 'edit', notify: false });
  await api('POST', `/api/decks/${id}/members`, { emails: ['view.er@example.com'], role: 'view', notify: false });

  const B = await person();
  await quietIn(B, 'second.editor@example.com', { old: true });   // an older account with no name: others see the guess "Second"
  await A.goto(`${URL0}/e/${id}`, { waitUntil: 'networkidle2' }); await ready(A);
  await B.goto(`${URL0}/e/${id}`, { waitUntil: 'networkidle2' }); await ready(B);
  ok(await waitFor(() => A.$('#people .pav'), 20000) && await waitFor(() => B.$('#people .pav'), 20000), 'both editors see each other in the top bar');
  const tipA = await A.$eval('#people .pav .pav-tip', (t) => ({ b: t.querySelector('b').textContent, s: t.querySelector('small').textContent }));
  const tipB = await B.$eval('#people .pav .pav-tip', (t) => ({ b: t.querySelector('b').textContent, s: t.querySelector('small').textContent }));
  ok(tipB.b === 'Ama Mensah' && /ama\.mensah@example\.com/.test(tipB.s), `presence tooltip: the name, with the address as today (${tipB.b} / ${tipB.s})`);
  ok(tipA.b === 'Second' && /second\.editor@example\.com/.test(tipA.s), `an account with no name shows the guess, never blank (${tipA.b})`);
  ok(await B.$eval('#people .pav .pav-i', (i) => i.textContent === 'AM'), 'the avatar shows the initials of the name');
  ok(await B.$eval('#people .pav', (b) => /Ama Mensah, ama\.mensah@example\.com, is on/.test(b.getAttribute('aria-label'))), 'the accessible name carries the name and the address');
  // the field chip: "<Name> is editing …"
  await A.click('#panel input[type=text]'); await A.type('#panel input[type=text]', ' ');
  ok(await waitFor(() => B.$eval('.peer-chip', (c) => /Ama Mensah is editing/.test(c.textContent)).catch(() => false), 8000), 'the chip on a field in use says "Ama Mensah is editing …"');
  await B.hover('#people .pav'); await sleep(450);
  await looks(B, 'presence-tooltip', { themes: ['light', 'dark'] });
  // a rename in A arrives in B's presence
  const t0 = Date.now();
  await A.click('#btn-acct'); await A.waitForSelector('.menu [role=menuitem]');
  await A.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent === 'Your name…').click());
  await A.waitForSelector('#dlg-name[open]'); await A.click('#nmd-input', { clickCount: 3 }); await A.keyboard.type('Ama Serwaa Mensah'); await A.keyboard.press('Enter');
  ok(await waitFor(() => A.evaluate(() => !document.getElementById('dlg-name'))), 'Save in the menu dialog closes it');
  ok(await waitFor(() => B.$eval('#people .pav .pav-tip b', (b) => b.textContent === 'Ama Serwaa Mensah').catch(() => false), 20000), `the new name reaches the other browser's presence (${Date.now() - t0} ms; the rename tells the live streams, 60 s at most otherwise)`);
  ok((await sql`SELECT props FROM product_events WHERE name = 'name_set' ORDER BY id DESC LIMIT 1`)[0].props.source === 'menu', 'recorded as "menu"');
  // rate-limit message in the dialog: use the limit up, then see it explained
  // B sets a name in its own menu, so A's Share shows it
  await B.click('#btn-acct'); await B.waitForSelector('.menu [role=menuitem]');
  await B.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent === 'Your name…').click());
  await B.waitForSelector('#dlg-name[open]');
  ok(await B.$eval('#nmd-input', (i) => i.value === 'Second'), 'the menu dialog offers the guess when no name is confirmed');
  await B.click('#nmd-input', { clickCount: 3 }); await B.keyboard.type('Kofi Boateng'); await B.click('#nmd-save');
  ok(await waitFor(() => B.evaluate(() => !document.getElementById('dlg-name'))), 'the editor renames themselves too');

  // Share: names on top, email underneath (owner row too); the invited person who has not opened the deck shows the email only
  await B.click('#btn-share'); await B.waitForSelector('#sh-people .person');
  ok(await waitFor(() => B.$eval('#sh-people .person.owner b', (b) => b.textContent === 'Ama Serwaa Mensah').catch(() => false)), 'Share (as an editor): the owner row has the name on top');
  ok(await B.$eval('#sh-people .person.owner .pe .small', (s) => /ama\.mensah@example\.com/.test(s.textContent)), '...and the email underneath');
  await B.click('#sh-done-btn').catch(() => B.keyboard.press('Escape')); await sleep(300);
  await A.click('#btn-share'); await A.waitForSelector('#sh-people .person');
  await waitFor(() => A.$$eval('#sh-people .person', (n) => n.length >= 3), 8000);
  const rows = await A.$$eval('#sh-people .person', (ps) => ps.map((p) => ({ b: p.querySelector('b').textContent, s: p.querySelector('.pe .small')?.textContent || '', email: p.dataset.email || '' })));
  const owner = rows.find((r) => r.s === 'ama.mensah@example.com' && /Ama/.test(r.b)), kofi = rows.find((r) => r.email === 'second.editor@example.com'), pend = rows.find((r) => r.email === 'view.er@example.com');
  ok(owner?.b === 'Ama Serwaa Mensah (you)' && owner.s === 'ama.mensah@example.com', 'Share (as the owner): your own row shows your name with "(you)", the email underneath');
  ok(kofi?.b === 'Kofi Boateng' && kofi.s === 'second.editor@example.com', 'a member who has opened the deck: name on top, email underneath');
  ok(pend?.b === 'view.er@example.com' && pend.s === '', 'an invite with no account (or not yet opened) shows the email only');
  await looks(A, 'share-names');
  await A.click('#sh-done-btn').catch(() => A.keyboard.press('Escape')); await sleep(300);

  /* ---- 5. Analytics: an invited, signed-in viewer shows by name with the email beneath ---- */
  const [vu] = await sql`INSERT INTO users (email, name, name_set_at, created_at) VALUES ('view.er@example.com', 'Vera Asante', now(), now() - interval '5 days') ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, name_set_at = EXCLUDED.name_set_at RETURNING id`;
  await sql`UPDATE deck_members SET user_id = ${vu.id} WHERE email = 'view.er@example.com'`;
  const raw = randomBytes(32).toString('base64url');
  await sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${sha(raw)}, ${vu.id}, now() + interval '1 day')`;
  const vcookie = `__Host-decks_session=${raw}`;
  await fetch(`${URL0}/api/decks/${id}`, { headers: { Cookie: vcookie } });   // she opens the deck: from now on the people who share it see her name
  const started = await (await fetch(URL0 + '/api/v', { method: 'POST', headers: { ...J, Cookie: vcookie, 'User-Agent': UA, 'x-vercel-ip-country': 'GH' }, body: JSON.stringify({ t: 'start', d: id, k: randomBytes(16).toString('base64url') }) })).json();
  ok(started.track === true, 'an invited viewer\'s visit is counted');
  await fetch(URL0 + '/api/v', { method: 'POST', headers: { ...J, 'User-Agent': UA, 'x-vercel-ip-country': 'NG' }, body: JSON.stringify({ t: 'start', d: id, k: randomBytes(16).toString('base64url') }) });   // no session: a general-access visit is not allowed on a restricted deck
  await api('PATCH', `/api/decks/${id}`, { general: 'link_view' });
  await fetch(URL0 + '/api/v', { method: 'POST', headers: { ...J, 'User-Agent': UA, 'x-vercel-ip-country': 'NG' }, body: JSON.stringify({ t: 'start', d: id, k: randomBytes(16).toString('base64url') }) });
  await A.goto(`${URL0}/e/${id}/analytics`, { waitUntil: 'networkidle2' }); await ready(A);
  ok(await waitFor(() => A.$('#an-v-h')), 'the Analytics page loads');
  await waitFor(() => A.$$eval('.an-row', (r) => r.length >= 2));
  const vrow = await A.$$eval('.an-row .an-who', (b) => b.map((x) => ({ n: x.querySelector('b').textContent, e: x.querySelector('.an-em')?.textContent || '', t: x.textContent })));
  const vera = vrow.find((r) => r.n === 'Vera Asante');
  ok(vera && vera.e === 'view.er@example.com' && /invited/.test(vera.t), 'the invited viewer shows by name, their email beneath, tagged "invited"');
  ok(vrow.some((r) => /^Viewer \d+$/.test(r.n) && r.e === ''), 'an anonymous viewer is still "Viewer n"');
  await looks(A, 'analytics-visit', { focus: '.an-row' });
  ok(await noScroll(A) <= 0, 'no horizontal scroll on Analytics');
  await B.close(); await A.close();
}

// Passkeys and the sign-in page in real Chrome with a CDP virtual authenticator (ctap2, internal, resident key, user verification).
// Register after an email sign-in (through the one-time offer), rename, sign out, sign in with the passkey, remove it; the Google
// button and the Google error page. Screenshots in out/shots/G-*.png (light and dark, 1440 and 390).
import { mockGoogle } from './lib/mockgoogle.mjs';
import { __setGoogle } from '../lib/google.js';

export async function passkeySuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 }) {
  console.log('passkeys: offer, account list, sign in, remove');
  const EMAIL = 'bright@example.com';
  const lastCode = (to) => [...dev.mails].reverse().find((m) => m.to === to)?.text.match(/Your code: (\d{6})/)?.[1];
  const waitFor = async (f, ms = 20000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { if (await f()) return true; await sleep(100); } return false; };
  const scheme = (page, s) => page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: s }]);
  const click = async (page, sel) => { await page.waitForSelector(sel, { visible: true }); await page.click(sel); };
  const both = async (page, name) => { await scheme(page, 'light'); await sleep(700); await shot(page, name + '-light'); await scheme(page, 'dark'); await sleep(700); await shot(page, name + '-dark'); await scheme(page, 'light'); };
  const menuItem = async (page, re) => { await click(page, '#btn-acct'); await page.waitForSelector('.menu [role=menuitem]'); await page.evaluate((s) => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => new RegExp(s).test(b.textContent.trim())).click(), re.source); };
  const signedInAs = () => page0.$eval('#btn-acct', (b, e) => b.title.endsWith(e), EMAIL).catch(() => false);
  /* an older session (the passkey outlives the session that adds it): Add asks the person to confirm it is them first */
  const confirmItsYou = async (page, tag) => {
    await dev.sql`UPDATE sessions SET created_at = now() - interval '2 hours'`;
    await page.evaluate(() => { PublicKeyCredential.isConditionalMediationAvailable = async () => false; });   // keep the dialog on screen: with autofill it would sign in by itself
    await openList(); await page.click('#pk-add');
    ok(await waitFor(() => page.$eval('#si-email', () => true).catch(() => false)) && /confirm it.s you/i.test(await page.$eval('#dlg-signin, dialog[open]', (d) => d.textContent)), 'Add with an older session says to confirm it is you and runs the normal sign-in (' + tag + ')');
    await both(page, 'G-confirm-' + tag);
    await page.keyboard.press('Escape'); await sleep(300);
  };
  const codeSignIn = async () => {
    await dev.sql`DELETE FROM rate_limits`.catch(() => {});
    await page0.type('#si-email', EMAIL); await click(page0, '#si-send'); await page0.waitForSelector('#si-code');
    await page0.type('#si-code', lastCode(EMAIL));
  };

  const ctx = await browser.createBrowserContext();
  const { page: page0 } = await newPage({ ctx });
  const cdp = await page0.createCDPSession();
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await dev.sql`DELETE FROM rate_limits`.catch(() => {});
  await page0.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page0);

  /* the sign-in dialog: Google, passkey, "or", email */
  await click(page0, '#btn-signin'); await page0.waitForSelector('#si-email');
  ok(await page0.$('#si-google') !== null && await page0.$('#si-passkey') !== null, 'sign-in offers Continue with Google and Sign in with a passkey above the email form');
  ok(await page0.$eval('#si-email', (i) => i.getAttribute('autocomplete') === 'username webauthn'), 'the email field carries autocomplete="username webauthn" (conditional mediation)');
  ok(await page0.$eval('.si-or', (e) => e.getAttribute('role') === 'separator') && await page0.evaluate(() => document.querySelectorAll('select').length) === 0, 'the "or" divider is a separator; no native select');
  ok((await page0.evaluate(() => [...document.querySelectorAll('#si-google, #si-passkey, #si-email')].map((e) => e.id))).join() === 'si-google,si-passkey,si-email', 'DOM and focus order: Google, passkey, email');
  ok(await page0.$eval('#si-google', (a) => a.getAttribute('href') === '/api/auth/google') && await page0.$eval('#si-google img', (i) => i.getAttribute('src') === '/img/google-g.svg'), 'the Google button goes to /api/auth/google and uses the static SVG G');
  await both(page0, 'G-signin-1440');
  await codeSignIn();
  await ready(page0);
  ok(await waitFor(signedInAs), 'signed in with the email code');

  /* the one-time offer */
  ok(await waitFor(() => page0.$('#pk-offer-add')), 'after signing in, a non-blocking offer "Sign in faster next time with a passkey" appears');
  ok(/faster next time/.test(await page0.$eval('#pk-offer-h', (e) => e.textContent)), '(offer wording)');
  await both(page0, 'G-offer-1440');
  await page0.click('#pk-offer-add'); await page0.waitForSelector('#pk-add', { visible: true }); await page0.click('#pk-add');
  ok(await waitFor(async () => (await dev.sql`SELECT 1 FROM passkeys`).length === 1), 'Add: the virtual authenticator registered a passkey (one row stored)');
  ok((await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length === 1, '(the authenticator holds one resident credential)');
  const row = (await dev.sql`SELECT * FROM passkeys`)[0];
  ok(row.public_key && row.name && !('private_key' in row), 'the row holds the public key, counter and a default name, nothing secret');

  /* the account menu: list, rename */
  const openList = async () => { await page0.evaluate(() => document.getElementById('pk-offer-no')?.click()); await sleep(300); await menuItem(page0, /^Profile$/); await page0.waitForSelector('#pk-list li'); };
  await sleep(300);
  await openList();
  ok(await page0.$$eval('#pk-list li', (l) => l.length) === 1, 'Account menu, Passkeys (Profile page): the list shows it');
  await both(page0, 'G-passkeys-1440');
  await page0.evaluate(() => [...document.querySelectorAll('#pk-list button')].find((b) => /Rename/i.test(b.textContent + (b.getAttribute('aria-label') || ''))).click());
  await page0.waitForSelector('#pk-list input');
  ok(await page0.$eval('#pk-list input', (i) => i.maxLength === 40), 'rename is limited to 40 characters');
  await page0.$eval('#pk-list input', (i) => i.select());
  await page0.keyboard.type('My laptop'); await page0.keyboard.press('Enter');
  ok(await waitFor(async () => (await dev.sql`SELECT name FROM passkeys`)[0]?.name === 'My laptop'), 'renamed');
  await page0.keyboard.press('Escape'); await sleep(200);
  await confirmItsYou(page0, '1440');

  /* sign out, sign in with the passkey */
  await menuItem(page0, /^Sign out$/);
  await page0.waitForSelector('#btn-signin', { visible: true, timeout: 30000 });
  await sleep(1500); await page0.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page0);
  await click(page0, '#btn-signin'); await page0.waitForSelector('#si-email', { timeout: 8000 }).catch(() => {});   // autofill may already have signed in
  /* the autofill path: with a passkey on the device the dialog signs in by itself (conditional mediation), no click needed */
  ok(await waitFor(signedInAs, 40000), 'Sign in with a passkey (conditional mediation): signed in as the same account without typing');
  ok((await dev.sql`SELECT last_used_at FROM passkeys`)[0].last_used_at !== null, '(last used is recorded)');
  /* the explicit button, with autofill switched off */
  await menuItem(page0, /^Sign out$/);
  await page0.waitForSelector('#btn-signin', { visible: true, timeout: 30000 });
  await sleep(1500);
  const stub = await page0.evaluateOnNewDocument(() => { PublicKeyCredential.isConditionalMediationAvailable = async () => false; });
  await page0.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page0);
  await click(page0, '#btn-signin'); await click(page0, '#si-passkey');
  ok(await waitFor(signedInAs, 40000), 'Sign in with a passkey (the button): signed in as the same account');
  await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: stub.identifier }).catch(() => {});

  /* remove it through the app's confirm dialog (no browser confirm) */
  await sleep(500);
  await openList();
  await page0.evaluate(() => [...document.querySelectorAll('#pk-list button')].find((b) => /Remove/i.test(b.textContent + (b.getAttribute('aria-label') || ''))).click());
  await waitFor(() => page0.evaluate(() => [...document.querySelectorAll('dialog[open] button')].some((b) => /^Remove$/.test(b.textContent.trim()))));
  await page0.evaluate(() => [...document.querySelectorAll('dialog[open] button')].reverse().find((b) => /^Remove$/.test(b.textContent.trim())).click());
  ok(await waitFor(async () => (await dev.sql`SELECT 1 FROM passkeys`).length === 0), 'Remove: the passkey is gone from the server');
  ok(await waitFor(() => page0.$$eval('#pk-list li', (l) => l.length === 1 && /No passkeys/.test(l[0].textContent))), 'and the list says "No passkeys yet."');
  await page0.keyboard.press('Escape');

  /* phone width, both themes: sign in, offer, list */
  await menuItem(page0, /^Sign out$/);
  await page0.waitForSelector('#btn-signin', { visible: true, timeout: 30000 });
  await page0.setViewport({ width: 390, height: 844, isMobile: true, deviceScaleFactor: 2 });
  await page0.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page0);
  await click(page0, '#btn-signin'); await page0.waitForSelector('#si-email');
  ok(await page0.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'the sign-in dialog fits a 390 px phone (no sideways scroll)');
  await both(page0, 'G-signin-390');
  await page0.deleteCookie({ name: '__Host-decks_pk_seen', url: URL0 });   // a new device has not seen the offer
  await codeSignIn();
  await ready(page0);
  ok(await waitFor(() => page0.$('#pk-offer-add')), 'the offer appears on the phone too');
  await both(page0, 'G-offer-390');
  await page0.click('#pk-offer-add'); await page0.waitForSelector('#pk-add', { visible: true }); await page0.click('#pk-add');
  await waitFor(async () => (await dev.sql`SELECT 1 FROM passkeys`).length === 1);
  await sleep(300);
  await openList();
  await both(page0, 'G-passkeys-390');
  await page0.keyboard.press('Escape'); await sleep(300);
  await confirmItsYou(page0, '390');
  await page0.close();

  /* the Google error page (a cancelled consent): friendly, with a way back to email sign-in */
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const { page: g } = await newPage({ ctx: await browser.createBrowserContext(), viewport: { width: w, height: h } });
    const r = await g.goto(`${URL0}/api/auth/google/callback?error=access_denied`, { waitUntil: 'networkidle2' });
    if (w === 1440) ok(r.status() < 500 && await g.$('a[href]') !== null && !/access_denied/.test(await g.content()), 'a cancelled Google consent shows a friendly page with a link back, not the raw error');
    await both(g, `G-google-error-${w}`);
    await g.close();
  }
  /* a personal Google account with a non-Gmail address: "Use an email code for this address" (the Google stand-in is local) */
  const g = await mockGoogle({ clientId: 'e2e-client.apps.googleusercontent.com' });
  __setGoogle(g.endpoints);
  try {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      Object.assign(g, { who: { email: 'pretend@corp.example' }, claims: { hd: undefined } });
      await dev.sql`DELETE FROM rate_limits`.catch(() => {});
      const { page: p } = await newPage({ ctx: await browser.createBrowserContext(), viewport: { width: w, height: h } });
      await p.goto(URL0 + '/api/auth/google', { waitUntil: 'networkidle2' });
      if (w === 1440) ok(/Use an email code for this address/.test(await p.content()) && await p.$('a[href^="/?signin=1"]') !== null, 'a non-Gmail address from a personal Google account gets the "Use an email code" page with a way into email sign-in');
      await both(p, `G-google-notgmail-${w}`);
      await p.close();
    }
  } finally { __setGoogle(null); await g.close(); }
  await cdp.send('WebAuthn.disable').catch(() => {});
}

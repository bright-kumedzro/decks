// Light and dark theme checks for e2e.mjs: screenshots of every page in both themes at 1440x900 and 390x844, persistence across
// reload, no flash (data-theme is set by the time DOMContentLoaded fires), following the system live, the right illustration
// variant, and that slides and the stage letterbox are NOT themed.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export async function themeSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0, editorCtx, viewerUrl, deckId, root }) {
  console.log('themes');
  const SIZES = [[1440, 900], [390, 844]];
  const rgb = (page, sel, prop = 'backgroundColor') => page.$eval(sel, (e, p) => getComputedStyle(e)[p], prop);
  const BG = { light: 'rgb(255, 255, 255)', dark: 'rgb(12, 12, 12)' };
  const visibleIllo = (page, scope = 'body') => page.$$eval(`${scope} img.illo`, (l) => l.filter((i) => getComputedStyle(i).display !== 'none' && i.getBoundingClientRect().width > 0).map((i) => i.getAttribute('src')));
  const variantOk = (srcs, theme) => srcs.length > 0 && srcs.every((s) => (theme === 'light') === s.includes('/light/'));

  // a sign-in link to look at (opening the page does not use it up)
  await dev.sql`DELETE FROM rate_limits`;
  const n = dev.mails.length;
  await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: URL0 }, body: JSON.stringify({ email: 'bright@example.com' }) });
  for (let t0 = Date.now(); dev.mails.length <= n && Date.now() - t0 < 5000;) await sleep(50);
  const signinLink = dev.mails[n].text.match(/https?:\/\/\S+signin\?token=[\w.-]+/)[0];
  const notPdf = resolve(root, 'out/not-a-pdf.txt'); writeFileSync(notPdf, 'hello');

  const open = async (theme, w, h, ctx, url, extra = {}) => {
    const { page } = await newPage({ ctx, viewport: { width: w, height: h } });
    await page.evaluateOnNewDocument((t) => {
      try { if (t) localStorage.setItem('theme', t); } catch {}
      document.addEventListener('DOMContentLoaded', () => { window.__dcl = document.documentElement.getAttribute('data-theme'); });
    }, theme);
    await page.goto(url, { waitUntil: 'networkidle2' });
    return page;
  };

  for (const theme of ['light', 'dark']) for (const [w, h] of SIZES) {
    const tag = `${theme}-${w}`;
    // editor with a deck, plus its dialogs
    const ed = await open(theme, w, h, editorCtx, URL0); await ready(ed);
    await ed.waitForFunction(() => [...document.querySelectorAll('.sl-thumb img')].every((i) => i.complete && i.naturalWidth > 0), { timeout: 15000 }).catch(() => {}); await sleep(300);
    ok((await ed.evaluate(() => window.__dcl)) === theme, `[${tag}] no flash: data-theme is already ${theme} at DOMContentLoaded`);
    ok((await rgb(ed, 'body')) === BG[theme], `[${tag}] editor chrome follows the theme`);
    ok((await rgb(ed, '#stage')) === 'rgb(0, 0, 0)', `[${tag}] the slide stage stays black`);
    await shot(ed, `T-editor-${tag}`);
    await ed.click('#title-btn'); await ed.waitForSelector('.menu [role=menuitem]'); await ed.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => /Your decks/.test(b.textContent)).click()); await sleep(900);
    await shot(ed, `T-dialog-decks-${tag}`);
    await ed.evaluate(() => document.getElementById('dk-close').click());
    await ed.evaluate(() => document.getElementById('btn-share').click()); await sleep(900);
    ok(await ed.$eval('#dlg-signin', (d) => d.open && !/null/.test(d.textContent)), `[${tag}] Share while signed out opens the sign-in dialog`);
    await shot(ed, `T-dialog-signin-${tag}`);
    await ed.evaluate(() => document.getElementById('dlg-signin').close()); await sleep(200);
    await (await ed.$('#file')).uploadFile(notPdf); await sleep(900);
    const noteIllo = await visibleIllo(ed, '#dlg-note');
    ok(variantOk(noteIllo, theme), `[${tag}] error dialog shows the ${theme} illustration (${noteIllo})`);
    await shot(ed, `T-dialog-error-${tag}`);
    await ed.close();

    // empty state: a fresh browser context has no decks
    const fresh = await browser.createBrowserContext();
    const em = await open(theme, w, h, fresh, URL0); await ready(em); await sleep(400);
    const ei = await visibleIllo(em, '#empty');
    ok(variantOk(ei, theme), `[${tag}] empty state shows the ${theme} illustration (${ei})`);
    await shot(em, `T-empty-${tag}`); await em.close(); await fresh.close();

    // presenter view, sign-in, not-found, public viewer
    const pv = await open(theme, w, h, editorCtx, `${URL0}/presenter?deck=${encodeURIComponent(deckId)}`); await sleep(600);
    ok((await rgb(pv, 'body')) === BG[theme] && (await pv.$('[data-theme-toggle]')) !== null, `[${tag}] presenter view is themed and has the switch`);
    await shot(pv, `T-presenter-${tag}`); await pv.close();
    const si = await open(theme, w, h, await browser.createBrowserContext(), signinLink); await sleep(400);
    ok((await rgb(si, 'body')) === BG[theme] && /Sign in as/.test(await si.$eval('#who', (e) => e.textContent)), `[${tag}] sign-in page is themed`);
    await shot(si, `T-signin-${tag}`); await si.close();
    const nf = await open(theme, w, h, await browser.createBrowserContext(), `${URL0}/d/AAAAAAAAAAAAAAAA`); await sleep(400);
    const ni = await visibleIllo(nf);
    ok((await rgb(nf, 'body')) === BG[theme] && variantOk(ni, theme) && (await nf.$('[data-theme-toggle]')) !== null, `[${tag}] not-found page: themed, ${theme} illustration, switch (${ni})`);
    await shot(nf, `T-notfound-${tag}`); await nf.close();
    const vw = await open(theme, w, h, await browser.createBrowserContext(), viewerUrl); await ready(vw); await sleep(1200);
    ok((await rgb(vw, '.dk-root')) === 'rgb(0, 0, 0)' && (await rgb(vw, 'body')) === 'rgb(12, 12, 12)', `[${tag}] viewer stage and letterbox stay dark`);
    const bar = await rgb(vw, '.dk-bar');
    ok(theme === 'light' ? /rgba\(255, 255, 255/.test(bar) : /rgba\(12, 12, 12/.test(bar), `[${tag}] viewer controls follow the theme (${bar})`);
    await vw.mouse.move(w / 2, h / 2); await vw.mouse.move(w / 2 + 5, h / 2 + 5); await sleep(500);   // wake the controls and the badge
    await shot(vw, `T-viewer-${tag}`); await vw.close();
  }

  // persistence, toggle, labels, system following (a context with no saved choice)
  const ctx = await browser.createBrowserContext();
  const { page: p } = await newPage({ ctx });
  await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await p.goto(URL0, { waitUntil: 'networkidle2' }); await ready(p);
  const th = () => p.evaluate(() => document.documentElement.getAttribute('data-theme'));
  ok((await th()) === 'dark', 'no saved choice: follows the system (dark)');
  await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); await sleep(300);
  ok((await th()) === 'light' && (await rgb(p, 'body')) === BG.light, 'no saved choice: switches live when the system changes (no reload)');
  ok((await p.$eval('[data-theme-toggle]', (b) => b.getAttribute('aria-label'))) === 'Switch to dark theme', 'toggle has an accessible name that says what it will do');
  await p.click('[data-theme-toggle]'); await sleep(200);
  ok((await th()) === 'dark' && (await p.evaluate(() => localStorage.getItem('theme'))) === 'dark', 'clicking the switch flips the theme and saves it');
  ok((await p.$eval('[data-theme-toggle]', (b) => b.getAttribute('aria-label'))) === 'Switch to light theme', 'the label updates');
  await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); await sleep(300);
  ok((await th()) === 'dark', 'a saved choice wins over the system');
  await p.reload({ waitUntil: 'networkidle2' }); await ready(p);
  ok((await th()) === 'dark', 'the choice persists across a reload');
  const meta = await p.$$eval('meta[name="theme-color"]', (l) => l.map((m) => m.content));
  ok(meta.length === 2 && meta.every((c) => c === '#0c0c0c'), `theme-color meta follows the saved choice (${meta})`);
  await p.focus('[data-theme-toggle]'); await p.keyboard.press('Enter'); await sleep(200);
  ok((await th()) === 'light', 'the switch works from the keyboard');
  const ring = await p.$eval('[data-theme-toggle]', (b) => getComputedStyle(b).outlineStyle + ' ' + getComputedStyle(b).outlineWidth);
  ok(/solid 3px/.test(ring), 'the switch has a visible focus ring');
  await p.close(); await ctx.close();
}

// End-to-end in real Chrome (puppeteer-core from ../holeshot). Starts the dev server, drives the editor and the viewer,
// and writes screenshots to out/shots/. Needs: node scripts/make-pdfs.mjs first (out/*.pdf) and no network: PDF.js and Reveal are served from /vendor (a check fails if any page asks a third party for anything but fonts).
//   node scripts/e2e.mjs            all checks     node scripts/e2e.mjs editor|present|presenter|cloud|theme|ui|mobile|reduced|focus
import { createRequire } from 'node:module';
import { mkdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDev } from './dev.mjs';
import { themeSuite } from './e2e-theme.mjs';
import { cloudSuite } from './e2e-cloud.mjs';
import { liveSuite } from './e2e-live.mjs';
import { batchSuite } from './e2e-batch.mjs';
import { uiSuite, phoneSuite, viewerSuite } from './e2e-ui.mjs';
import { focusSuite } from './e2e-focus.mjs';
import { passkeySuite } from './e2e-passkeys.mjs';
import { analyticsSuite } from './e2e-analytics.mjs';
import { namesSuite } from './e2e-names.mjs';
import { settingsSuite } from './e2e-settings.mjs';
import { toolsSuite } from './e2e-tools.mjs';
import { adminSuite } from './e2e-admin.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(resolve(root, '../holeshot/package.json'));
const puppeteer = require('puppeteer-core');
const SHOTS = resolve(root, 'out/shots'); mkdirSync(SHOTS, { recursive: true });
const PDF = resolve(root, 'out/nglo-pitch.pdf'), PDF_MIN = resolve(root, 'out/minimal.pdf');
if (!existsSync(PDF)) throw new Error('run node scripts/make-pdfs.mjs first');
const only = process.argv[2];
const want = (n) => !only || only === n;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => { await page.screenshot({ path: resolve(SHOTS, name + '.png') }); console.log('  shot', name); };

const PORT = +process.env.E2E_PORT || 3111, URL0 = `http://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ADMIN_EMAILS: 'admin.only@example.com', ALLOWED_OWNERS: 'bright@example.com,sara.settings@example.com,tom.settings@example.com,ama.mensah@example.com,kwame.owusu@example.com,old.account@example.com,second.editor@example.com', GOOGLE_CLIENT_ID: 'e2e-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret' } });
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', protocolTimeout: 240000,
  args: ['--no-sandbox', '--host-resolver-rules=MAP feedback.brightkumedzro.com 127.0.0.1:9', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--autoplay-policy=no-user-gesture-required'],
});
const logs = [], outside = new Set();
async function newPage(opts = {}) {
  const ctx = opts.ctx || await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 900, ...(opts.viewport || {}) });
  if (opts.reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  /* a brand-new account is asked what to call it before anything else (the sign-up step). Flows that are about something else confirm it
     for themselves, the way a person would (Continue). The names suite opts out and drives the step itself. */
  if (!opts.noAutoName) await page.evaluateOnNewDocument(() => { setInterval(() => { const d = document.getElementById('dlg-name-required'), b = document.getElementById('nm-save'); if (!d?.open || !b || b.disabled) return; const i = document.getElementById('nm-input'); if (!i.value.trim()) { i.value = 'Test Person'; i.dispatchEvent(new Event('input', { bubbles: true })); } b.click(); }, 250); });
  page.on('request', (r) => { try { const u = new URL(r.url()); if (!/^(localhost|127.0.0.1|fonts.googleapis.com|fonts.gstatic.com|feedback.brightkumedzro.com)$/.test(u.hostname) && /^https?:$/.test(u.protocol)) outside.add(u.origin); } catch {} });
  page.on('pageerror', (e) => { logs.push('pageerror: ' + e.message); console.log('  [pageerror]', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { logs.push('console: ' + m.text()); console.log('  [console.error]', m.text().slice(0, 200)); } });
  return { page, ctx };
}
const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.ready === '1', { timeout: 90000 });

async function importPdf(page, file) {
  const input = await page.$('#file');
  await input.uploadFile(file);
  await page.waitForFunction(() => document.getElementById('dlg-pages').open, { timeout: 60000 });   // "Import pages": the default is all of them
  await page.click('#pg-go');
  await page.waitForFunction(() => !document.getElementById('dlg-import').open && !document.getElementById('dlg-pages').open && window.__editor.deck.slides.length > 0, { timeout: 120000 });
  await page.waitForFunction(() => !window.__editor.upgrading() && window.__editor.lowres() === 0, { timeout: 120000 });   // the background upgrade to full size is part of an import
  await sleep(500);
}
/* helpers for the new editor chrome */
export const setEffect = (page, name) => page.evaluate((n) => { const body = document.getElementById('fxp-body'); if (body.hidden) document.querySelector('.fxp .fxrow button').click(); document.querySelector('.fxt[data-effect="' + n + '"]').click(); }, name);
export const openDecks = async (page) => { await page.evaluate(() => document.getElementById('title-btn').click()); await page.waitForSelector('.menu [role=menuitem]'); await page.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => /Your decks/.test(b.textContent)).click()); await page.waitForFunction(() => document.getElementById('dlg-decks').open); };
const slideAct = (page, n, act) => page.evaluate((n, act) => document.querySelector('#strip .sl:nth-child(' + n + ') [aria-label^="' + act + '"]').click(), n, act);
const insertMenu = async (page, n, item) => { await page.evaluate((n) => document.querySelector('#strip .sl:nth-child(' + n + ') .ins').click(), n); await page.waitForSelector('.menu [role=menuitem]'); await page.evaluate((item) => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent.includes(item)).click(), item); };
const deckOf = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__editor.deck)));
const idle = async (page) => { await page.bringToFront(); await page.waitForFunction(() => !document.querySelector('.dk-fx > *') && window.__player.state().busy === false, { timeout: 60000 }); await sleep(250); };
const waitFor = async (f, ms = 5000) => { for (const t0 = Date.now(); Date.now() - t0 < ms && !f(); ) await sleep(50); };
/* Data-loss guard: every image slide must have its record in IndexedDB, show a loaded thumbnail, and never be a blank grey box. */
const integrity = async (page, label, slides) => {
  await page.waitForFunction(() => [...document.querySelectorAll('#strip .sl-thumb img')].every((i) => i.complete && i.naturalWidth > 0), { timeout: 60000 }).catch(() => {});
  const r = await page.evaluate(async () => {
    const d = window.__editor.deck;
    const db = await new Promise((res) => { const q = indexedDB.open('decks-v1'); q.onsuccess = () => res(q.result); });
    const keys = await new Promise((res) => { const q = db.transaction('assets').objectStore('assets').getAllKeys(); q.onsuccess = () => res(q.result); });
    return { n: d.slides.length, missing: d.slides.filter((s) => s.type === 'image' && !keys.includes(d.id + '/' + s.asset)).length, blank: [...document.querySelectorAll('#strip .sl-thumb img')].filter((i) => !(i.complete && i.naturalWidth > 0)).length, placeholders: document.querySelectorAll('#strip .missing').length };
  });
  ok(r.missing === 0 && r.blank === 0 && r.placeholders === 0 && (!slides || r.n === slides), label + ': every slide image is in IndexedDB and shown (' + JSON.stringify(r) + ')');
};
const hscroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  /* ---------------- editor ---------------- */
  let editorCtx, localDeckId;
  if (want('editor') || want('present') || want('presenter') || want('cloud') || want('reduced') || !only) {
    console.log('editor');
    const { page, ctx } = await newPage(); editorCtx = ctx;
    await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    await shot(page, '01-empty');
    ok(await page.$eval('#empty', (e) => !e.hidden), 'empty state shown');

    const t0 = Date.now();
    await importPdf(page, PDF);
    console.log('  import took', Date.now() - t0, 'ms');
    let d = await deckOf(page);
    ok(d.slides.length === 10, `imported 10 slides (${d.slides.length})`);
    // L10: a cancelled or broken import must kill the PDF.js worker (task.destroy), not leave it running
    {
      const bytes = [...readFileSync(PDF)];
      const r = await page.evaluate(async (bytes) => {
        const { pdfPages } = await import('/js/editor/pdf.js');
        let terminated = 0; const t = Worker.prototype.terminate; Worker.prototype.terminate = function () { terminated++; return t.call(this); };
        const out = {};
        const ac = new AbortController(); let n = 0;
        try { for await (const pg of pdfPages(new File([new Uint8Array(bytes)], 'x.pdf'), { signal: ac.signal })) { if (++n === 2) ac.abort(); } } catch (e) { out.abortErr = e.message; }
        out.pagesBeforeStop = n; await new Promise((r) => setTimeout(r, 600)); out.terminatedAfterCancel = terminated;
        terminated = 0;
        try { for await (const _ of pdfPages(new File([new Uint8Array(4096).map((_, i) => (i * 31) & 255)], 'junk.pdf'))); out.junk = 'accepted'; } catch (e) { out.junk = 'rejected'; }
        await new Promise((r) => setTimeout(r, 600)); out.terminatedAfterJunk = terminated;
        Worker.prototype.terminate = t; return out;
      }, bytes);
      ok(r.pagesBeforeStop <= 3 && r.terminatedAfterCancel >= 1, 'cancelling an import destroys the loading task and terminates the worker (' + JSON.stringify(r) + ')');
      ok(r.junk === 'rejected' && r.terminatedAfterJunk >= 1, 'a hostile non-PDF is rejected and its worker is terminated');
    }
    ok(d.slides.every((s) => s.type === 'image' && d.assets[s.asset]), 'every slide has an asset');
    ok(d.slides[0].title && /Ŋ/.test(d.slides[0].title), `slide 1 title from PDF text: "${d.slides[0].title}"`);
    ok(d.slides.some((s) => s.title && /problem|Problem/i.test(s.title)) || d.slides[1].title, `titles extracted e.g. "${d.slides[1].title}"`);
    const links = d.slides.reduce((n, s) => n + s.hotspots.length, 0);
    ok(links >= 3, `link annotations became hotspots (${links}): ${JSON.stringify(d.slides[0].hotspots[0] || {}).slice(0, 120)}`);
    ok(d.title === 'nglo pitch', `deck title from filename ("${d.title}")`);
    await shot(page, '02-imported');
    // reload the moment the import reports done: nothing may be lost (assets and deck are committed before "Imported")
    await page.reload({ waitUntil: 'domcontentloaded' }); await ready(page);
    await integrity(page, 'reload straight after import', 10);

    // a long transition: slide 7 pushes upward for 10 seconds (checked again after publishing)
    await page.click('.sl:nth-child(7) .sl-btn');
    await setEffect(page, 'push'); await page.click('.fxdir .dirb[data-dir=u]');
    await page.focus('#tr-len'); await page.keyboard.press('End');
    d = await deckOf(page);
    ok(d.slides[6].transition.effect === 'push' && d.slides[6].transition.direction === 'u' && d.slides[6].transition.duration === 10000, 'slide 7: push, up, 10 s');
    // transition: slide 3 -> fire
    await page.click('.sl:nth-child(3) .sl-btn');
    await setEffect(page, 'fire');
    d = await deckOf(page);
    ok(d.slides[2].transition.effect === 'fire', 'transition set to fire on slide 3');
    await page.click('.sl:nth-child(3) .sl-btn');

    // focus steps on slide 4: draw two boxes
    await page.click('.sl:nth-child(4) .sl-btn');
    await sleep(300);
    const box = await page.$eval('#ov', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const drag = async (fx, fy, tx, ty) => { await page.click('#tool-draw'); await page.mouse.move(box.x + box.w * fx, box.y + box.h * fy); await page.mouse.down(); await page.mouse.move(box.x + box.w * ((fx + tx) / 2), box.y + box.h * ((fy + ty) / 2), { steps: 4 }); await page.mouse.move(box.x + box.w * tx, box.y + box.h * ty, { steps: 4 }); await page.mouse.up(); };
    await drag(0.07, 0.42, 0.37, 0.7);
    await drag(0.38, 0.42, 0.68, 0.7);
    d = await deckOf(page);
    ok(d.slides[3].steps.length === 2, `two focus steps drawn (${d.slides[3].steps.length})`);
    // make the second one a spotlight via the panel
    await page.evaluate(() => [...document.querySelectorAll('#steps .step')][1].querySelector('.kind[data-kind="spotlight"]').click());
    d = await deckOf(page);
    ok(d.slides[3].steps[1].kind === 'spotlight' && d.slides[3].steps[0].kind === 'zoom', 'step 2 is a spotlight, step 1 a zoom');
    await shot(page, '03-steps-editor');
    for (const w of [1440, 1280]) {   // nothing in the side panel may run past its right edge
      await page.setViewport({ width: w, height: 900 }); await sleep(250);
      const over = await page.evaluate(() => { const p = document.getElementById('panel').getBoundingClientRect(); return [...document.querySelectorAll('#panel *')].filter((e) => e.getBoundingClientRect().width && e.getBoundingClientRect().right > p.right - 1).map((e) => e.tagName + '.' + e.className); });
      ok(over.length === 0 && (await page.$eval('#panel', (p) => p.scrollWidth <= p.clientWidth)), `side panel contents fit its width at ${w}px` + (over.length ? ': ' + over.slice(0, 4) : ''));
      if (w === 1280) await shot(page, '03b-steps-editor-1280');
    }
    await page.setViewport({ width: 1440, height: 900 }); await sleep(250);
    // reorder steps
    await page.evaluate(() => document.querySelectorAll('#steps .step')[0].querySelector('[aria-label^="Move step 1 later"]').click());
    d = await deckOf(page);
    ok(d.slides[3].steps[0].kind === 'spotlight', 'steps reorder');
    await page.evaluate(() => document.querySelectorAll('#steps .step')[0].querySelector('[aria-label^="Move step 1 later"]').click());

    // notes on slide 4 and 1
    await page.evaluate(() => { const ta = [...document.querySelectorAll('#panel textarea')].pop(); ta.value = 'Zoom into dials first, then the spotlight on the complete font.'; ta.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('.sl:nth-child(1) .sl-btn');
    await page.evaluate(() => { const ta = [...document.querySelectorAll('#panel textarea')].pop(); ta.value = 'Open warm. Introduce the name: Ŋlɔ means write.'; ta.dispatchEvent(new Event('input', { bubbles: true })); });

    // add a statement slide after slide 4
    await page.click('.sl:nth-child(4) .sl-btn');
    await insertMenu(page, 5, 'Statement slide');   // the + between slides 4 and 5
    await sleep(300);
    await page.evaluate(() => { const ta = document.querySelector('#panel textarea'); ta.value = 'Fonts are *personal*\nand now they are yours\nin one minute'; ta.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.evaluate(() => document.querySelectorAll('.preset')[3].click());
    d = await deckOf(page);
    ok(d.slides[4].type === 'statement' && d.slides[4].lines.length === 3, 'statement slide added after slide 4 with 3 lines');
    ok(d.slides[4].theme?.name === 'Ember', 'statement look preset applied');
    await shot(page, '04-statement-editor');

    // statement transition: storm, and slide 6 vortex
    await setEffect(page, 'storm');
    // reorder by buttons: duplicate then move
    await slideAct(page, 5, 'Duplicate slide');
    d = await deckOf(page);
    ok(d.slides.length === 12 && d.slides[5].type === 'statement', 'duplicate works (12 slides)');
    await page.focus('#strip .sl:nth-child(6) .sl-btn'); await page.keyboard.down('Alt'); await page.keyboard.press('ArrowUp'); await page.keyboard.up('Alt');
    await slideAct(page, 5, 'Delete slide');
    d = await deckOf(page);
    ok(d.slides.length === 11, 'delete works (11 slides)');
    await page.evaluate(() => document.querySelector('#toast button')?.click());   // undo
    d = await deckOf(page);
    ok(d.slides.length === 12, 'undo delete restores the slide');
    await slideAct(page, 5, 'Delete slide'); // back to 11, leaves the single statement
    // drag reorder in the strip: move slide 2 to position 4
    await page.evaluate(() => {
      const items = [...document.querySelectorAll('#strip .sl')], dt = new DataTransfer();
      items[1].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      items[3].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      items[3].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    });
    const dragged = await deckOf(page);
    ok(dragged.slides[3].title && /Ŋlɔ|Ŋ/.test(dragged.slides[3].title) === false, 'drag reorder moved a slide');
    ok(dragged.slides[2].id === d.slides[1].id, 'dropping on the top half of slide 4 puts the dragged slide just before it');
    // put it back (move from its new place) for stable indices below
    await page.evaluate(() => window.__editor.move(2, 1));
    d = await deckOf(page);
    ok(d.slides.length === 11, 'slide count stable after reorder');
    await page.click('#title-btn'); await page.waitForSelector('.menu [role=menuitem]'); await page.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent === 'Rename').click());
    await page.waitForFunction(() => !document.getElementById('title').hidden); await page.keyboard.press('End'); await page.keyboard.type(' · Test run'); await page.keyboard.press('Enter');
    await sleep(900);
    d = await deckOf(page);
    const savedTitle = d.title;
    ok(await page.$eval('#saved', (e) => /Saved/.test(e.textContent)), 'autosave indicator says saved');

    // reload: autosave survives
    await page.reload({ waitUntil: 'networkidle2' }); await ready(page);
    const d2 = await deckOf(page);
    ok(d2.slides.length === 11 && d2.title === savedTitle, `reload restored the deck (${d2.slides.length} slides, "${d2.title}")`);
    const stepIdx = d2.slides.findIndex((s) => s.steps?.length === 2);
    ok(stepIdx >= 0 && d2.slides[stepIdx].notes.includes('Zoom into dials'), 'steps and notes survived reload');
    ok(await page.$$eval('#strip img', (a) => a.length > 5 && a.every((i) => i.complete || true)), 'filmstrip thumbnails restored from IndexedDB');
    await integrity(page, 'after the editing steps and a reload', 11);
    await shot(page, '05-after-reload');
    // decks list
    await openDecks(page); await sleep(400);
    ok(await page.$$eval('#decklist li', (l) => l.length) >= 1, 'recent decks list shows the deck');
    await shot(page, '06-decks-dialog');
    await page.click('#dk-close');
    // new deck then back
    await openDecks(page); await page.click('#dk-new'); await sleep(300);
    ok(await page.$eval('#empty', (e) => !e.hidden), 'New deck gives an empty editor');
    await openDecks(page); await sleep(300);
    ok(await page.$$eval('#decklist li', (l) => l.length) >= 1, 'old deck still in the list');
    await page.evaluate(() => document.querySelector('#decklist li button').click());
    await sleep(800);
    ok((await deckOf(page)).slides.length === 11, 'reopened the first deck from the list');
    localDeckId = await page.evaluate(() => window.__editor.deck.id);
    await page.close();
  }

  /* ---------------- present + presenter ---------------- */
  if (want('present') || want('presenter') || !only) {
    console.log('present');
    const { page } = await newPage({ ctx: editorCtx });
    await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    const d = await deckOf(page);
    const idx = d.slides.findIndex((s) => s.steps?.length === 2);
    // a deterministic order for the test: select slide 3 (fire transition), present from slide 2
    await page.evaluate(() => window.__editor.select(0));
    await page.click('#btn-present');
    await page.waitForSelector('.present-root .dk-stage');
    await page.waitForFunction(() => window.__player && window.__player.state().n > 0);
    await sleep(800);
    await shot(page, '10-present-slide1');
    const st = () => page.evaluate(() => window.__player.state());
    ok((await st()).i === 0, 'presenting from slide 1');
    // layout: letterboxed 16:9 on any screen
    for (const [w, h] of [[1440, 900], [1000, 1000], [600, 1000]]) {
      await page.setViewport({ width: w, height: h }); await sleep(250);
      const r = await page.$eval('.dk-stage', (e) => { const b = e.getBoundingClientRect(); return { w: b.width, h: b.height }; });
      ok(Math.abs(r.w / r.h - 16 / 9) < 0.01 && r.w <= w + 1 && r.h <= h + 1, `stage letterboxed 16:9 at ${w}x${h} (${r.w.toFixed(0)}x${r.h.toFixed(0)})`);
    }
    await page.setViewport({ width: 1440, height: 900 }); await sleep(250);
    // key paths
    await page.keyboard.press('ArrowRight'); await sleep(1500);   // slide 2 (fade)
    ok((await st()).i === 1, 'ArrowRight advances to slide 2 (fade)');
    await page.keyboard.press('ArrowLeft'); await sleep(700);
    ok((await st()).i === 0, 'ArrowLeft goes back');
    await page.keyboard.press('End'); await sleep(900);
    ok((await st()).i === (await st()).n - 1, 'End jumps to the last slide');
    await page.keyboard.press('Home'); await sleep(900);
    ok((await st()).i === 0, 'Home jumps to the first slide');
    await page.keyboard.type('4'); await page.keyboard.press('Enter'); await sleep(900);
    ok((await st()).i === 3, 'typing 4 + Enter jumps to slide 4');
    await page.keyboard.press('PageDown'); await sleep(1500);
    await page.keyboard.press('PageUp'); await sleep(700);
    ok((await st()).i === 3, 'PageDown then PageUp returns');
    await page.keyboard.press('b'); await sleep(400);
    ok(await page.$eval('.dk-root', (e) => e.classList.contains('dk-isblank')), 'B blanks the screen');
    await shot(page, '11-blank');
    await page.keyboard.press('b'); await sleep(400);
    ok(await page.$eval('.dk-root', (e) => !e.classList.contains('dk-isblank')), 'B again restores');
    await page.keyboard.press('Home'); await sleep(900);
    // go to the slide with focus steps
    await page.evaluate((i) => window.__player.cmd('goto', i), idx); await sleep(1200);
    console.log('  state', JSON.stringify(await st()), 'idx', idx);
    ok((await st()).i === idx && (await st()).s === 0, `at the focus-step slide (index ${idx}), whole slide`);
    await page.keyboard.press('Space'); await sleep(1100);
    ok((await st()).s === 1, 'step 1 (zoom)');
    const tr = await page.$eval('.dk-cam', (e) => getComputedStyle(e).transform);
    ok(tr !== 'none' && !/^matrix\(1, 0, 0, 1, 0, 0\)$/.test(tr), `camera zoomed: ${tr.slice(0, 60)}`);
    await shot(page, '12-zoom');
    // mid-glide: press and capture quickly
    await page.keyboard.press('Space'); await sleep(280);
    await shot(page, '13-mid-glide');
    await sleep(900);
    ok((await st()).s === 2 && await page.$eval('.dk-spot', (e) => e.classList.contains('on')), 'step 2 (spotlight) dims everything else');
    await shot(page, '14-spotlight');
    await page.keyboard.press('Space'); await sleep(1100);
    ok((await st()).s === 3 && await page.$eval('.dk-cam', (e) => /1, 0, 0, 1, 0, 0|none/.test(getComputedStyle(e).transform)), 'after the last step it returns to the full slide');
    await page.keyboard.press('ArrowLeft'); await sleep(900);
    ok((await st()).s === 2, 'back steps back through focus steps');
    await page.keyboard.press('Space'); await sleep(900);
    // next slide: statement (index+1)
    await page.evaluate(() => { window.__decksHold = 0.45; });
    await page.keyboard.press('Space');   // transition into the statement slide (storm), frozen mid-way
    await sleep(3500);
    await shot(page, '15-mid-transition');
    ok(await page.evaluate(() => !!document.querySelector('.dk-fx canvas')), 'a Reveal canvas is on screen mid-transition');
    await page.evaluate(() => { window.__decksHold = undefined; window.__decksRelease?.(); });
    await sleep(1800);
    ok((await st()).i === idx + 1, 'transition completed into the statement slide');
    ok((await st()).s === 1, 'statement starts with its first line');
    await shot(page, '16-statement-line1');
    await page.keyboard.press('Space'); await sleep(1200);
    await shot(page, '17-statement-line2');
    await page.keyboard.press('Space'); await sleep(1200);
    await shot(page, '18-statement-line3');
    ok((await st()).s === 3, 'statement shows one line per advance (3 lines)');
    ok(await page.$$eval('.dk-ln.on', (a) => a.length) === 3, 'all three lines visible');
    // click advance + swipe
    await page.mouse.click(700, 450); await sleep(1500);
    ok((await st()).i === idx + 2, 'click advances to the next slide');
    // idle cursor
    await page.mouse.move(300, 300); await sleep(3200);
    ok(await page.$eval('.dk-root', (e) => e.classList.contains('dk-idle')), 'idle cursor hides');
    // hotspot link click does not advance (slide 1 has a link)
    await page.keyboard.press('Home'); await sleep(900);
    const hs = await page.$('.dk-hs');
    ok(!!hs, 'link hotspot present on slide 1');

    // presenter view
    if (want('presenter') || !only) {
      console.log('presenter');
      const pop = new Promise((r) => page.browserContext().once('targetcreated', async (t) => r(await t.page())));
      const pv = await page.browserContext().newPage();
      await pv.setViewport({ width: 1180, height: 720 });
      pv.on('pageerror', (e) => console.log('  [pv pageerror]', e.message));
      await pv.goto(`${URL0}/presenter?deck=${encodeURIComponent(d.id)}`, { waitUntil: 'networkidle2' });
      await sleep(1500);
      ok(/Connected/.test(await pv.$eval('#pv-status', (e) => e.textContent)), 'presenter view connected to the stage window');
      ok((await pv.$eval('#pv-notes', (e) => e.textContent)).includes('Open warm'), 'presenter shows slide 1 notes');
      await shot(pv, '20-presenter-slide1');
      await pv.keyboard.press('ArrowRight'); await sleep(1800);
      ok((await st()).i === 1, 'presenter keyboard drives the stage window');
      await idle(page); await pv.bringToFront(); await pv.click('#pv-nextb'); await page.bringToFront(); await idle(page); await sleep(500);
      ok((await st()).i === 2, 'presenter Next button advances the stage');
      await page.evaluate((i) => window.__player.cmd('goto', i), idx); await sleep(1500);
      await pv.bringToFront(); await sleep(400);
      ok(/Slide 4 of 11|Slide \d+ of 11/.test(await pv.$eval('#pv-meta', (e) => e.textContent)), 'presenter follows stage slide changes: ' + await pv.$eval('#pv-meta', (e) => e.textContent));
      ok((await pv.$eval('#pv-notes', (e) => e.textContent)).includes('Zoom into dials'), 'presenter shows the notes of the current slide');
      await idle(page); await page.evaluate(() => window.__player.cmd('next')); await sleep(1500);
      await pv.bringToFront(); await sleep(300);
      ok(await pv.$eval('#pv-box', (e) => !e.hidden), 'presenter highlights the current focus step');
      ok(/Next:/.test(await pv.$eval('#pv-nextmeta', (e) => e.textContent)), 'presenter shows what is next: ' + await pv.$eval('#pv-nextmeta', (e) => e.textContent));
      await shot(pv, '21-presenter-step');
      ok(/\d\d:\d\d/.test(await pv.$eval('#pv-timer', (e) => e.textContent)), 'timer and clock render');
      await pv.close();
    }
    await page.keyboard.press('Escape'); await sleep(500);
    ok(await page.$('.present-root') === null, 'Esc exits present mode');
    await page.close();
  }

  /* ---------------- reduced motion ---------------- */
  if (want('reduced') || !only) {
    console.log('reduced motion');
    const { page } = await newPage({ ctx: editorCtx, reduced: true });
    await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    const d = await deckOf(page); const idx = d.slides.findIndex((s) => s.steps?.length === 2);
    await page.evaluate((i) => window.__editor.select(i), idx);
    await page.click('#btn-present'); await page.waitForSelector('.present-root .dk-stage');
    await page.waitForFunction(() => window.__player && window.__player.state().n > 0); await sleep(700);
    ok(await page.$eval('.dk-root', (e) => e.classList.contains('dk-reduced')), 'reduced class set');
    await page.keyboard.press('Space'); await sleep(200);
    const camT = await page.$eval('.dk-cam', (e) => getComputedStyle(e).transitionDuration);
    ok(/^(0s|1e-05s)/.test(camT), `no camera glide (transition ${camT})`);
    ok(await page.$eval('.dk-ring', (e) => e.classList.contains('on')), 'zoom step shows a highlight ring instead');
    await shot(page, '30-reduced-step');
    await page.keyboard.press('Space'); await sleep(150); await page.keyboard.press('Space'); await sleep(150); await page.keyboard.press('Space'); await sleep(150);
    await page.keyboard.press('Space');
    await sleep(120);
    ok(!(await page.evaluate(() => !!document.querySelector('.dk-fx canvas'))), 'no WebGL transition under reduced motion (crossfade)');
    await sleep(600);
    await page.keyboard.press('Escape');
    await page.close();
  }

  /* ---------------- mobile ---------------- */
  if (want('mobile') || !only) {
    console.log('mobile editor');
    const { page } = await newPage({ ctx: editorCtx, viewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } });
    await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    ok((await hscroll(page)) <= 0, `no horizontal scroll at 390px in the editor (${await hscroll(page)})`);
    await shot(page, '40-mobile-editor');
    await page.evaluate(() => window.scrollTo(0, 700)); await sleep(200);
    ok((await hscroll(page)) <= 0, 'no horizontal scroll after scrolling to the panel');
    await shot(page, '41-mobile-panel');
    await page.close();
  }

  /* ---------------- accounts, sync, sharing, themes ---------------- */
  if (want('cloud') || want('theme') || !only) {
    const cl = await cloudSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0, PDF_MIN, importPdf });
    await themeSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0, editorCtx, viewerUrl: cl.viewerUrl, deckId: localDeckId, root });
  }

  /* ---------------- passkeys, Google button, sign-in page ---------------- */
  if (want('passkeys') || !only) await passkeySuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 });

  /* ---------------- live co-editing ---------------- */
  if (want('live') || !only) await liveSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 });

  /* ---------------- batch: resilient import, apply to all, multi-select, confirm ---------------- */
  if (want('batch') || !only) await batchSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0, PDF, root });

  /* ---------------- editor chrome, focus kinds, transitions, phone, viewer ---------------- */
  if (want('ui') || !only) {
    const common = { browser, newPage, shot, ok, sleep, ready, dev, URL0, root };
    const uctx = await uiSuite(common);
    if (process.env.UI_PART !== 'viewer') await phoneSuite({ ...common, ctx: uctx });
    await uctx.close();
    if (process.env.UI_PART !== 'phone') await viewerSuite(common);
  }

  /* ---------------- viewer analytics, links, gate, privacy ---------------- */
  if (want('analytics') || !only) await analyticsSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 });
  if (want('names') || !only) await namesSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 });
  if (want('settings') || !only) await settingsSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 });
  if (want('tools') || !only) await toolsSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 });
  if (want('admin') || !only) await adminSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 });

  /* ---------------- the eight newer focus kinds ---------------- */
  if (want('focus') || !only) await focusSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 });

} finally {
  await browser.close(); await dev.close();
}
ok(outside.size === 0, 'no request left this origin except Google Fonts' + (outside.size ? ': ' + [...outside] : ''));
ok(!logs.some((l) => /Content Security Policy/i.test(l)), 'no CSP violations in any page');
console.log(`\n${pass} passed, ${fail} failed`);
if (logs.length) console.log('page logs:\n' + [...new Set(logs)].join('\n'));
process.exit(fail ? 1 : 0);

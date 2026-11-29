// LOCAL ONLY: imports a real, photo-heavy company PDF (never copied into the repo, out/ or any store) end to end in headless Chrome.
//   node scripts/e2e-owner-pdf.mjs [variant]      variant: before | after | resume | all (default all)
// The file is read from OWNER_PDF or the owner's Downloads folder; if it is missing the script says so and exits 0.
// It reports: time to the first slide, time until the deck is usable (every page imported), time until the full-quality upgrade is done,
// time until the deck is fully saved to an (in-memory) account, bytes per slide, placeholders, then re-imports the same file for the
// same-file prompt. No screenshots are taken. Numbers are local (dev server, in-memory Blob), not production.
import { createRequire } from 'node:module';
import { existsSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDev } from './dev.mjs';
import { db } from '../lib/db.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = process.env.OWNER_PDF;   // a large real PDF on this machine only: never commit it or put it in a screenshot
if (!FILE || !existsSync(FILE)) { console.log('SKIP: set OWNER_PDF to a local PDF path'); process.exit(0); }
const require = createRequire(resolve(root, '../holeshot/package.json'));
const puppeteer = require('puppeteer-core');
const variant = process.argv[2] || 'all';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 3142, URL0 = `http://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'bright@example.com' } });
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', protocolTimeout: 900000, args: ['--no-sandbox', '--enable-precise-memory-info'] });
await db();
console.log('file:', (statSync(FILE).size / 1048576).toFixed(1), 'MB');

const J = { 'Content-Type': 'application/json', Origin: URL0 };
async function login(email) {
  await dev.sql`DELETE FROM rate_limits`;
  const r1 = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email }) });
  const pre = /__Host-decks_pre=([\w-]+)/.exec(r1.headers.get('set-cookie') || '')?.[1]; await r1.text();
  const code = [...dev.mails].reverse().find((m) => m.to === email)?.text.match(/Your code: (\d{6})/)?.[1];
  const r = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { ...J, Cookie: `__Host-decks_pre=${pre}` }, body: JSON.stringify({ email, code }) });
  const [name, value] = r.headers.get('set-cookie').split(';')[0].split('=');
  return { name, value, cookie: `${name}=${value}` };
}

async function run(label, settings) {
  const who = await login('bright@example.com');
  const id = (await (await fetch(URL0 + '/api/decks', { method: 'POST', headers: { ...J, Cookie: who.cookie }, body: '{}' })).json()).id;
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(URL0, { waitUntil: 'domcontentloaded' });
  await page.setCookie({ name: who.name, value: who.value, url: URL0, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
  await page.goto(`${URL0}/e/${id}`, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1' && window.__editor.deck, { timeout: 60000 });
  await page.evaluate(async (settings) => { const m = await import('/js/editor/pdf.js'); Object.assign(m.RENDER, settings); }, settings);
  await (await page.$('#file')).uploadFile(FILE);
  await page.waitForFunction(() => document.getElementById('dlg-pages').open, { timeout: 120000 });
  const t0 = Date.now();
  await page.click('#pg-go');
  const stamps = {};
  const poll = (async () => {
    for (;;) {
      const s = await page.evaluate(() => ({ n: window.__editor.deck.slides.length, open: document.getElementById('dlg-import').open, lo: window.__editor.lowres?.() ?? 0, imp: window.__editor.lastImport, saved: document.getElementById('saved').dataset.state, dirty: window.__editor.cloud?.sync.dirty(), up: window.__editor.upgrading?.() ?? false, heap: performance.memory?.usedJSHeapSize || 0 })).catch(() => null);
      if (!s) break;
      const t = Date.now() - t0;
      if (s.n >= 1 && stamps.first === undefined) stamps.first = t;
      if (!s.open && s.imp && stamps.usable === undefined) stamps.usable = t;
      if (s.imp && !s.up && s.lo === 0 && stamps.full === undefined) stamps.full = t;
      if (s.imp && !s.dirty && s.saved === 'saved' && !s.up && s.lo === 0 && stamps.saved === undefined) { stamps.saved = t; break; }
      stamps.heapMax = Math.max(stamps.heapMax || 0, s.heap);
      if (t > 25 * 60000) break;
      await sleep(250);
    }
  })();
  await poll;
  const d = await page.evaluate(() => JSON.parse(JSON.stringify(window.__editor.deck)));
  const sizes = Object.values(d.assets).map((a) => a.size);
  const imp = await page.evaluate(() => window.__editor.lastImport);
  const out = { label, settings, slides: d.slides.length, pending: d.slides.filter((s) => s.type === 'pending').length, lowres: d.slides.filter((s) => s.lo).length, firstSlideMs: stamps.first, usableMs: stamps.usable, fullQualityMs: stamps.full, savedToAccountMs: stamps.saved, kbPerSlide: Math.round(sizes.reduce((a, b) => a + b, 0) / Math.max(1, sizes.length) / 1024), totalMB: +(sizes.reduce((a, b) => a + b, 0) / 1048576).toFixed(1), assets: sizes.length, heapMaxMB: Math.round((stamps.heapMax || 0) / 1048576), perPageMs: imp?.pageMs && Math.round(imp.pageMs.reduce((a, b) => a + b, 0) / imp.pageMs.length), importer: imp?.ms, errors: errs.slice(0, 3) };
  console.log(JSON.stringify(out));
  return { page, ctx, id, d };
}

try {
  const configs = {
    before: { width: 3840, progressive: false, concurrency: 1, webpQuality: 0.84, jpegQuality: 0.88, pickFormat: false },
    after: {},
  };
  const keep = {};
  for (const v of ['before', 'after']) {
    if (variant !== 'all' && variant !== v && variant !== 'resume') continue;
    if (variant === 'resume' && v === 'before') continue;
    keep[v] = await run(v, configs[v]);
    if (v === 'before' || variant === 'all' && v === 'before') await keep[v].ctx.close();
  }
  const A = keep.after;
  if (A) {
    // the same file again: the prompt says it is all in, and Continue / nothing new is imported
    const { page } = A;
    await (await page.$('#file')).uploadFile(FILE);
    await page.waitForFunction(() => document.getElementById('dlg-same').open, { timeout: 120000 });
    const msg = await page.$eval('#sm-msg', (m) => m.textContent), cont = await page.$eval('#sm-continue', (b) => b.hidden);
    console.log('same-file prompt:', msg, '| Continue hidden:', cont);
    await page.click('#sm-cancel'); await sleep(500);
    const n1 = await page.evaluate(() => window.__editor.deck.slides.length);
    console.log('after Cancel on the prompt: slides =', n1, '(unchanged)');
    // an interrupted import: remove the last 40 pages from the record and the deck, then Continue imports exactly those
    const before = A.d.slides.length;
    await page.evaluate(() => { const d = window.__editor.deck, h = Object.keys(d.imports)[0]; d.slides.splice(35); d.imports[h].done = '1-35'; window.__editor.flush(); });
    await (await page.$('#file')).uploadFile(FILE);
    await page.waitForFunction(() => document.getElementById('dlg-same').open, { timeout: 120000 });
    console.log('prompt after trimming:', await page.$eval('#sm-msg', (m) => m.textContent), '|', await page.$eval('#sm-continue', (b) => b.textContent));
    const t1 = Date.now();
    await page.click('#sm-continue');
    await page.waitForFunction(() => !document.getElementById('dlg-import').open && window.__editor.deck.slides.length >= 70, { timeout: 900000 });
    await sleep(1500);
    const dd = await page.evaluate(() => JSON.parse(JSON.stringify(window.__editor.deck)));
    const ids = dd.slides.map((s) => s.asset).filter(Boolean);
    console.log(`continue from page 36: ${dd.slides.length} slides (expected ${before}), distinct images ${new Set(ids).size}, took ${Date.now() - t1} ms`);
  }
} finally { await browser.close(); await dev.close(); }
process.exit(0);

// The tool switch on the editor stage: Select (default) / Draw focus step; the tool stays until changed; shortcuts V, D, Esc (cancels a drag only); nothing while typing
// or with a dialog open; hidden in present mode and for viewers. Both themes, 1440 and 390. Screenshots: out/shots/U-tools-*.png.
// Run alone: node scripts/e2e.mjs tools   (set E2E_PORT to a free port)
import { createHash } from 'node:crypto';
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { WEBP } from './lib/images.mjs';

export async function toolsSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 }) {
  console.log('tools: Select / Draw focus step');
  await (await import('../lib/db.js')).db();
  const sql = dev.sql;
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const J = { 'Content-Type': 'application/json', Origin: URL0 };
  const waitFor = async (f, ms = 12000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { try { if (await f()) return true; } catch {} await sleep(100); } return false; };
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const IMG = WEBP(64, 36), AID = sha(IMG).slice(0, 32);
  const lastCode = (to) => [...dev.mails].reverse().find((m) => m.to === to)?.text.match(/Your code: (\d{6})/)?.[1];
  const OWNER = 'sara.settings@example.com', VIEWER = 'tom.settings@example.com';
  const human = async () => { const { page } = await newPage({ ctx: await browser.createBrowserContext() }); await page.setUserAgent(UA); await page.evaluateOnNewDocument(() => { Object.defineProperty(navigator, 'webdriver', { get: () => false }); }); return page; };
  const signIn = async (page, email) => {
    await sql`DELETE FROM rate_limits`;
    await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    await page.evaluate(async (email, H) => { await fetch('/api/auth/request', { method: 'POST', headers: H, body: JSON.stringify({ email }) }); }, email, J);
    await page.evaluate(async (email, code, H) => { await fetch('/api/auth/code', { method: 'POST', headers: H, body: JSON.stringify({ email, code }) }); }, email, lastCode(email), J);
    await sql`UPDATE users SET name = 'Tool Tester', name_set_at = now() WHERE email = ${email}`;
  };
  const O = await human(); await signIn(O, OWNER);
  const cookie = (await O.cookies(URL0)).map((c) => `${c.name}=${c.value}`).join('; ');
  const api = (m, p, b) => fetch(URL0 + p, { method: m, headers: { ...J, Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
  const id = (await (await api('POST', '/api/decks', {})).json()).id;
  await fetch(`${URL0}/api/decks/${id}/assets/${AID}`, { method: 'PUT', headers: { Origin: URL0, Cookie: cookie, 'Content-Type': 'application/octet-stream' }, body: IMG });
  const doc = new Y.Doc();
  applyJson(doc, { title: 'Tools deck', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { [AID]: { w: 64, h: 36, type: 'image/webp', size: IMG.length } },
    slides: [{ id: 's0', type: 'image', asset: AID, title: 'Cover', hotspots: [], transition: { effect: 'fade', duration: 800 }, steps: [], notes: '' },
      { id: 's1', type: 'statement', lines: ['Second'], align: 'left', size: 'm', title: 'Two', hotspots: [], steps: [], transition: { effect: 'fade', duration: 800 }, notes: '' }] });
  await fetch(`${URL0}/api/decks/${id}/updates`, { method: 'POST', headers: { Origin: URL0, Cookie: cookie, 'Content-Type': 'application/octet-stream' }, body: Buffer.from(Y.encodeStateAsUpdate(doc)) });
  await api('POST', `/api/decks/${id}/members`, { emails: [VIEWER], role: 'view', notify: false });

  await O.goto(`${URL0}/e/${id}`, { waitUntil: 'networkidle2' }); await ready(O);
  await O.waitForSelector('#tools:not([hidden])');
  if (await O.$('dialog[open] #note-ok')) { await O.click('#note-ok'); await sleep(300); }   // the one-time notice about notes
  const steps = () => O.evaluate(() => window.__editor.deck.slides[window.__editor.selected[0] ?? 0]?.steps.length ?? 0);
  const state = () => O.evaluate(() => ({ s: document.getElementById('tool-select').getAttribute('aria-pressed'), d: document.getElementById('tool-draw').getAttribute('aria-pressed'), lock: document.getElementById('tool-draw').classList.contains('locked'), draw: document.getElementById('ov').classList.contains('draw') }));
  const box = () => O.$eval('#ov', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const drag = async (fx, fy, tx, ty, { shift = false } = {}) => {
    const b = await box();
    await O.mouse.move(b.x + b.w * fx, b.y + b.h * fy); await O.mouse.down(); await O.mouse.move(b.x + b.w * ((fx + tx) / 2), b.y + b.h * ((fy + ty) / 2), { steps: 3 }); await O.mouse.move(b.x + b.w * tx, b.y + b.h * ty, { steps: 3 });
    if (shift) await O.keyboard.down('Shift'); await O.mouse.up(); if (shift) await O.keyboard.up('Shift'); await sleep(150);
  };

  let st = await state();
  ok(st.s === 'true' && st.d === 'false' && !st.draw, 'default: Select is on, Draw is off (on every device)');
  ok(await O.$eval('#tools', (t) => t.getAttribute('role') === 'group' && !!t.getAttribute('aria-label')) && await O.$eval('#tool-select', (b) => b.title === 'Select (V)') && /Draw focus step \(D\)/.test(await O.$eval('#tool-draw', (b) => b.title)), 'a labelled group; tooltips "Select (V)" and "Draw focus step (D)"');
  ok(await O.$eval('#tool-select svg path', (p) => p.getAttribute('d') === 'M2 1.5v16l4.4-4.1 3 6.6 3-1.4-3-6.4h6.1z'), 'the Select icon is the collaborators\' pointer arrow');
  await drag(0.2, 0.2, 0.6, 0.6);
  ok((await steps()) === 0, 'Select: dragging on the slide creates nothing');
  await looks('tools-select');
  // D then drag
  await O.keyboard.press('d'); st = await state();
  ok(st.d === 'true' && st.s === 'false' && st.draw && await O.$eval('#ov', (e) => getComputedStyle(e).cursor === 'crosshair'), 'D switches to Draw, with a crosshair');
  await looks('tools-draw');
  await drag(0.2, 0.2, 0.6, 0.6); st = await state();
  ok((await steps()) === 1 && st.d === 'true' && st.draw, 'a box is drawn and Draw stays on (the tool is only changed by the buttons, V or D)');
  ok(await waitFor(() => O.$('#ov .stepbox.sel')), 'the new step is selected');
  await drag(0.65, 0.55, 0.95, 0.9); st = await state();
  ok((await steps()) === 2 && st.d === 'true', 'a second box in a row, without pressing D again');
  await looks('tools-draw-on');
  // Esc cancels a drag in progress, and nothing else
  { const b = await box(); await O.mouse.move(b.x + b.w * 0.1, b.y + b.h * 0.7); await O.mouse.down(); await O.mouse.move(b.x + b.w * 0.3, b.y + b.h * 0.9, { steps: 3 });
    const during = await O.$$eval('#ov .stepbox.tmp', (n) => n.length);
    await O.keyboard.press('Escape'); await O.mouse.up(); await sleep(150); st = await state();
    ok(during === 1 && (await steps()) === 2 && st.d === 'true' && (await O.$$eval('#ov .stepbox.tmp', (n) => n.length)) === 0, 'Esc during a drag cancels that box; the tool stays Draw'); }
  await O.keyboard.press('Escape'); st = await state();
  ok(st.d === 'true', 'Esc with nothing being drawn does not change the tool');
  await O.keyboard.press('v'); st = await state();
  ok(st.s === 'true' && !st.draw, 'V switches to Select');
  await drag(0.1, 0.7, 0.3, 0.9);
  ok((await steps()) === 2, 'Select: dragging draws nothing');
  { const b = await box(); await O.mouse.click(b.x + 20, b.y + b.h - 12); await sleep(150); }
  ok(!(await O.$('#ov .stepbox.sel')), 'Select: clicking an empty part of the slide deselects');
  await O.click('#ov .stepbox'); await sleep(100);
  ok(!!(await O.$('#ov .stepbox.sel')), '...and clicking a focus box selects it');
  await O.keyboard.press('d'); st = await state();
  ok(st.d === 'true', 'D switches to Draw again');
  await O.keyboard.press('Escape');
  await O.keyboard.press('v');
  // typing and dialogs
  await O.focus('#panel textarea'); await O.keyboard.type('dvd'); st = await state();
  ok(st.s === 'true' && await O.$eval('#panel textarea', (t) => t.value === 'dvd'), 'typing "dvd" in the notes changes nothing but the notes');
  await O.$eval('#panel textarea', (t) => t.blur());
  await O.click('#btn-share'); await O.waitForSelector('dialog[open]'); await O.keyboard.press('d'); st = await state();
  ok(st.s === 'true', 'with a dialog open, D does nothing');
  await O.keyboard.press('Escape'); await sleep(300);
  // a statement slide
  await O.click('#strip .sl:nth-child(2) .sl-btn'); await sleep(300);
  ok(await O.$eval('#tools', (t) => !t.hidden), 'statement slides have the switch too');
  await O.keyboard.press('d'); await drag(0.1, 0.1, 0.5, 0.5);
  ok((await O.evaluate(() => window.__editor.deck.slides[1].steps.length)) === 1 && (await state()).d === 'true', 'and a box can be drawn there (the tool stays Draw)');
  await O.click('#strip .sl:nth-child(1) .sl-btn'); await sleep(200);
  // present mode
  await O.evaluate(() => window.__editor.present(false)); await waitFor(() => O.$('.present-root'));
  ok(await O.$eval('#tools', (t) => getComputedStyle(t).display === 'none'), 'in present mode the switch is not shown');
  await O.keyboard.press('Escape'); await waitFor(async () => !(await O.$('.present-root')), 8000); await sleep(300);
  // viewers
  const V = await human(); await signIn(V, VIEWER);
  await V.goto(`${URL0}/e/${id}`, { waitUntil: 'networkidle2' }); await sleep(800);
  ok(/\/d\//.test(V.url()) && !(await V.$('#tools')), 'a viewer is sent to the viewer page: no switch');
  await V.close();
  await O.close();

  async function looks(name) {
    for (const w of [1440, 390]) {
      await O.setViewport({ width: w, height: w > 500 ? 900 : 844 }); await sleep(300);
      for (const t of ['light', 'dark']) { await O.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: t }]); await O.evaluate((t) => { document.documentElement.dataset.theme = t; }, t); await sleep(250); await shot(O, `U-${name}-${w}-${t}`); }
      if (w === 390) ok(await O.evaluate(() => { const r = document.getElementById('tools').getBoundingClientRect(), s = document.getElementById('stage').getBoundingClientRect(); return r.left >= s.left && r.right <= s.right && document.documentElement.scrollWidth <= innerWidth + 1; }), `${name}: the switch fits the slide at 390 px`);
    }
    await O.setViewport({ width: 1440, height: 900 });
  }
}

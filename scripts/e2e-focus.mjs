// The eight newer focus kinds (click, pulse, underline, strike, box, note, stamp, countup) for e2e.mjs:  node scripts/e2e.mjs focus
// 1. the editor, by mouse: draw a box, pick the kind, fill its fields, see the preview on the stage
// 2. present mode: step forward and back, the mark appears and goes, jumping slides mid-animation leaves nothing behind, resizing re-lays out
// 3. the presenter view (current and next picture), 4. reduced motion (finished pictures, no motion, the count-up shows its final number),
// 5. the public viewer at 1440 and 390 wide in light and dark (screenshots out/shots/S-<kind>-<theme>-<width>.png)
import { resolve } from 'node:path';

export const KINDS = ['click', 'pulse', 'underline', 'strike', 'box', 'note', 'stamp', 'countup'];
/* where each kind goes on the demo slide (fractions of the slide), and the text or numbers it carries */
export const SPEC = {
  click: { rect: { x: 0.586, y: 0.585, w: 0.215, h: 0.1 } },
  pulse: { rect: { x: 0.0625, y: 0.3, w: 0.44, h: 0.4 } },
  underline: { rect: { x: 0.0625, y: 0.085, w: 0.5, h: 0.12 } },
  strike: { rect: { x: 0.8, y: 0.335, w: 0.135, h: 0.1 } },
  box: { rect: { x: 0.58, y: 0.27, w: 0.21, h: 0.175 } },
  note: { rect: { x: 0.58, y: 0.27, w: 0.21, h: 0.175 }, label: 'Our best plan, and the one most people pick.' },
  stamp: { rect: { x: 0.0625, y: 0.3, w: 0.44, h: 0.4 }, label: 'Approved' },
  countup: { rect: { x: 0.0625, y: 0.3, w: 0.44, h: 0.4 }, count: { from: 0, to: 12400, decimals: 0, prefix: '$', suffix: '+' }, label: 'Revenue this quarter' },
};
/* a selector that matches while the kind's mark is showing, and the element that carries it */
const ON = { click: '.dk-ck.on', pulse: '.dk-pl.on', underline: '.dk-mk.on', strike: '.dk-mk.dk-red.on', box: '.dk-svg.on:not(.dk-mk):not(.dk-arrow)', note: '.dk-nt-w.on', stamp: '.dk-stamp.on', countup: '.dk-cu.on' };
const ITEM = { click: '.dk-ck', pulse: '.dk-pl', underline: '.dk-mk', strike: '.dk-mk.dk-red', box: '.dk-svg:not(.dk-mk):not(.dk-arrow)', note: '.dk-nt-w', stamp: '.dk-stamp', countup: '.dk-cu' };
const SETTLE = { click: 2300, pulse: 1700, underline: 1500, strike: 1300, box: 1500, note: 1400, stamp: 1100, countup: 2900 };

/* the demo slide: a headline, a revenue card, a price with its old price, a button */
export const SLIDE_HTML = `<body style="margin:0;width:1280px;height:720px;background:linear-gradient(135deg,#f6f4ff,#e4ecff);color:#14142b;font-family:system-ui,sans-serif;position:relative;overflow:hidden">
<div style="position:absolute;left:80px;top:62px;font:800 76px/1 system-ui">Q3 launch review</div>
<div style="position:absolute;left:80px;top:215px;width:560px;height:290px;border-radius:26px;background:#fff;box-shadow:0 10px 40px rgba(60,60,140,.18);padding:30px;box-sizing:border-box">
<div style="font:700 26px system-ui;color:#6b6b88">Revenue</div>
<div style="display:flex;align-items:flex-end;gap:22px;height:170px;margin-top:26px">${[40, 62, 55, 90, 120, 150].map((h, i) => `<div style="flex:1;height:${h}px;border-radius:10px 10px 0 0;background:${i === 5 ? '#4f46e5' : '#c7c9f5'}"></div>`).join('')}</div></div>
<div style="position:absolute;left:750px;top:200px;font:700 26px system-ui;color:#6b6b88">Pro plan</div>
<div style="position:absolute;left:750px;top:236px;font:800 76px/1 system-ui;color:#14142b">$129</div>
<div style="position:absolute;left:1030px;top:250px;font:600 50px/1 system-ui;color:#9a9ab0">$199</div>
<div style="position:absolute;left:750px;top:420px;width:276px;height:72px;border-radius:16px;background:#4f46e5;color:#fff;font:700 28px/72px system-ui;text-align:center">Start free trial</div>
<div style="position:absolute;left:750px;top:540px;font:500 26px/1.4 system-ui;color:#55557a">Everything in Team, plus<br>priority support and SSO.</div>
</body>`;

export async function focusSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 }) {
  console.log('focus: the eight newer kinds');
  const pngOf = async () => { const { page } = await newPage({ viewport: { width: 1280, height: 720 } }); await page.setContent(SLIDE_HTML); const b = await page.screenshot({ type: 'png' }); await page.close(); return b; };
  const png = await pngOf();
  const deckOf = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__editor.deck)));
  const st = (page) => page.evaluate(() => window.__player.state());
  const idleP = (page) => page.waitForFunction(() => window.__player.state().busy === false, { timeout: 20000 });
  /* a real press: move, down, a beat, up (instant clicks have hidden real bugs before) */
  const press = async (page, sel) => {
    const h = await page.waitForSelector(sel, { visible: true }); await h.evaluate((e) => e.scrollIntoView({ block: 'center' })); const b = await h.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await sleep(120); await page.mouse.up(); await sleep(60);
  };
  const drag = async (page, r) => {
    await page.click('#tool-draw');   // Select is the default tool: Draw focus step for one box
    const b = await (await page.$('#ov')).boundingBox(), x0 = b.x + r.x * b.width, y0 = b.y + r.y * b.height, x1 = x0 + r.w * b.width, y1 = y0 + r.h * b.height;
    await page.mouse.move(x0, y0); await page.mouse.down(); await sleep(60); await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 }); await page.mouse.move(x1, y1, { steps: 4 }); await sleep(60); await page.mouse.up(); await sleep(150);
  };
  const typeInto = async (page, sel, text) => { await page.click(sel, { clickCount: 3 }); await page.keyboard.press('Backspace'); if (text) await page.keyboard.type(text); await sleep(80); };

  /* ---------------- 1. the editor, by mouse ---------------- */
  console.log('  editor: add each kind by mouse');
  const ctx = await browser.createBrowserContext();
  const { page } = await newPage({ ctx });
  await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page); await page.evaluate(() => window.__editor.flush());
  await page.evaluate(async (b64, n) => {
    const { store, rid } = await import('/js/editor/store.js'); const d = window.__editor.deck;
    const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' });
    for (let i = 0; i < n; i++) {
      const aid = rid(); await store.putAsset(d.id, aid, { blob, w: 1280, h: 720 }); d.assets[aid] = { w: 1280, h: 720, type: 'image/png', size: blob.size };
      d.slides.push({ id: rid(), type: 'image', asset: aid, title: 'Slide ' + (i + 1), hotspots: [], transition: { effect: i ? 'none' : 'none', duration: 1000 }, steps: [], notes: '' });
    }
    d.title = 'Focus kinds'; await window.__editor.flush();
  }, png.toString('base64'), KINDS.length);
  await page.reload({ waitUntil: 'networkidle2' }); await ready(page);
  await page.waitForFunction(() => [...document.querySelectorAll('#strip .sl-thumb img')].every((i) => i.complete && i.naturalWidth > 0), { timeout: 20000 }).catch(() => {});
  ok((await deckOf(page)).slides.length === 8, 'a deck of eight slides to put the kinds on');

  for (let i = 0; i < KINDS.length; i++) {
    const kind = KINDS[i], sp = SPEC[kind];
    await page.evaluate((i) => window.__editor.select(i), i); await sleep(200);
    await drag(page, sp.rect);
    let step = (await deckOf(page)).slides[i].steps[0];
    ok(!!step && step.kind === 'zoom' && Math.abs(step.rect.x - sp.rect.x) < 0.02 && Math.abs(step.rect.w - sp.rect.w) < 0.03, `${kind}: dragging a box on the slide adds a step`);
    await press(page, `#steps .step.sel .kind[data-kind=${kind}]`);
    step = (await deckOf(page)).slides[i].steps[0];
    ok(step.kind === kind, `${kind}: picking it in the panel sets the kind`);
    ok(await page.$eval(`#steps .step.sel .kind[data-kind=${kind}] .kn`, (b) => b.textContent === 'New').catch(() => false), `${kind}: carries a "New" badge in the picker`);
    await page.waitForSelector(`#edfs ${ITEM[kind]}`, { timeout: 5000 }); ok(true, `${kind}: the stage previews it`);
    await sleep(400); if (i === 0 || kind === 'note' || kind === 'countup') await shot(page, `S-editor-${kind}`);
    if (sp.label !== undefined) {
      const inp = '#steps .step.sel input[data-fid^=step]', max = await page.$eval(inp, (e) => e.maxLength);
      ok(max === (kind === 'stamp' ? 24 : 80), `${kind}: the text field allows ${kind === 'stamp' ? 24 : 80} characters (${max})`);
      await typeInto(page, inp, kind === 'stamp' ? 'A stamp that says far too much text' : sp.label);
      step = (await deckOf(page)).slides[i].steps[0];
      ok(kind === 'stamp' ? step.label === 'A stamp that says far to' : step.label === sp.label, `${kind}: the text is stored (${JSON.stringify(step.label)})`);
      if (kind === 'stamp') await typeInto(page, inp, sp.label);
      ok(await page.$eval(inp, (e) => /for step/.test(e.getAttribute('aria-label')) && /(Note|Stamp|Caption)/.test(e.getAttribute('aria-label'))), `${kind}: the field is labelled`);
    }
    if (kind === 'countup') {
      const c = (n) => `#steps .step.sel .count input[aria-label^="Count ${n}"]`;
      ok(await page.$$eval('#steps .step.sel .count input', (a) => a.length) === 5, 'countup: five inline fields (from, to, decimals, before, after), no select');
      ok(JSON.stringify((await deckOf(page)).slides[i].steps[0].count) === JSON.stringify({ from: 0, to: 100, decimals: 0, prefix: '', suffix: '' }), 'countup: starts at 0 to 100');
      await typeInto(page, c('from'), '0'); await typeInto(page, c('to'), '12400'); await typeInto(page, c('decimals'), '1'); await typeInto(page, c('before'), '$'); await typeInto(page, c('after'), '+');
      let cc = (await deckOf(page)).slides[i].steps[0].count;
      ok(cc.from === 0 && cc.to === 12400 && cc.decimals === 1 && cc.prefix === '$' && cc.suffix === '+', `countup: the fields write the numbers (${JSON.stringify(cc)})`);
      await typeInto(page, c('to'), '99999999999999'); cc = (await deckOf(page)).slides[i].steps[0].count; ok(cc.to === 1e12, 'countup: a number beyond 1e12 is held at 1e12');
      await typeInto(page, c('decimals'), '9'); cc = (await deckOf(page)).slides[i].steps[0].count; ok(cc.decimals === 3, 'countup: decimals are held at 3');
      await typeInto(page, c('before'), '123456789'); cc = (await deckOf(page)).slides[i].steps[0].count; ok(cc.prefix.length === 8, 'countup: a prefix keeps 8 characters');
      await typeInto(page, c('to'), '12400'); await typeInto(page, c('decimals'), '0'); await typeInto(page, c('before'), '$');
      cc = (await deckOf(page)).slides[i].steps[0].count; ok(cc.to === 12400 && cc.decimals === 0 && cc.prefix === '$', 'countup: back to the intended numbers');
      await page.$eval('#steps .step.sel .kind[data-kind=countup]', (b) => b.blur()); await page.keyboard.press('Tab');
    }
    await page.evaluate(() => window.__editor.flush());
    // the author's own text on a kind that has none: switching the kind away from the stamp drops its starter text
  }
  const finalDeck = await deckOf(page);
  ok(KINDS.every((k, i) => finalDeck.slides[i].steps.length === 1 && finalDeck.slides[i].steps[0].kind === k), 'every slide has its kind');
  ok(await page.$$eval('select', (a) => a.length) === 0, 'no native select anywhere in the editor');
  // the picker is grouped
  await page.evaluate(() => window.__editor.select(0)); await sleep(200); await press(page, '#steps .step .kname');
  ok(await page.$$eval('#steps .step.sel .kgroup', (g) => g.map((x) => x.getAttribute('aria-label') + ':' + [...x.querySelectorAll('.kind')].map((b) => b.dataset.kind).join('/')).join(' | ')) === 'Camera:zoom/magnify | Attention:spotlight/blur/pulse/click | Draw:highlight/circle/box/underline/strike/arrow | Content:reveal/note/stamp/countup', 'the picker groups the sixteen kinds: Camera, Attention, Draw, Content');
  ok(await page.$$eval('#steps .step.sel .kind', (b) => b.length === 16 && b.every((x) => x.querySelector('svg') && x.querySelector('.kl').textContent && x.title)), 'sixteen kinds, each with icon, label and tooltip');
  ok(await page.$$eval('#steps .step.sel .kn', (b) => b.length === 8), 'exactly the eight new kinds are marked New');
  await shot(page, 'S-editor-picker-1440');
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light')); await sleep(200); await shot(page, 'S-editor-picker-light-1440');
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light')); await sleep(400);
  await page.$eval('#steps', (e) => e.scrollIntoView({ block: 'start' })); await sleep(200); await press(page, '#steps .step .kname'); await page.$eval('#steps', (e) => e.scrollIntoView({ block: 'start' })); await sleep(300); await shot(page, 'S-editor-picker-light-390');
  ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0 && await page.$$eval('#steps .step.sel .kind', (b) => b.every((x) => x.getBoundingClientRect().right <= innerWidth)), 'the grouped picker fits a 390 px phone (no sideways scroll)');
  await page.setViewport({ width: 1440, height: 900, isMobile: false, hasTouch: false, deviceScaleFactor: 1 }); await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark')); await sleep(400);
  // switching kind: the stamp's starter text does not stay on as a caption, the count-up's numbers go when the kind changes
  await page.evaluate(() => window.__editor.select(6)); await sleep(150); await press(page, '#steps .step .kname');
  await press(page, '#steps .step.sel .kind[data-kind=arrow]');
  ok(!!(await deckOf(page)).slides[6].steps[0].label && (await deckOf(page)).slides[6].steps[0].kind === 'arrow', 'switching a stamp (with its own text) to an arrow keeps the text as its caption');
  await press(page, '#steps .step.sel .kind[data-kind=stamp]');
  await page.evaluate(() => window.__editor.select(7)); await sleep(150); await press(page, '#steps .step .kname');
  await press(page, '#steps .step.sel .kind[data-kind=blur]');
  ok((await deckOf(page)).slides[7].steps[0].count === undefined, 'switching a count-up to another kind drops its numbers');
  await press(page, '#steps .step.sel .kind[data-kind=countup]');
  ok(JSON.stringify((await deckOf(page)).slides[7].steps[0].count) === JSON.stringify({ from: 0, to: 100, decimals: 0, prefix: '', suffix: '' }), 'and switching back starts at 0 to 100');
  // restore the intended spec on slide 7 and 8 for the rest
  await page.evaluate((c) => { const d = window.__editor.deck; d.slides[7].steps[0].count = c; d.slides[7].steps[0].label = 'Revenue this quarter'; d.slides[6].steps[0].label = 'Approved'; }, SPEC.countup.count);
  await page.evaluate(() => window.__editor.flush());

  /* ---------------- 2. present mode ---------------- */
  console.log('  present mode: forward, back, jumps, resize');
  await page.evaluate(() => window.__editor.select(0)); await press(page, '#btn-present');
  await page.waitForSelector('.present-root .dk-stage'); await page.waitForFunction(() => window.__player && window.__player.state().n > 0 && window.__player.state().busy === false, { timeout: 30000 }); await sleep(700);
  const root = '.present-root';
  const q = (sel, fn, ...a) => page.$eval(root + ' ' + sel, fn, ...a).catch(() => null);
  const count = (sel) => page.$$eval(root + ' ' + sel, (a) => a.length);
  for (let i = 0; i < KINDS.length; i++) {
    const kind = KINDS[i];
    await page.evaluate((i) => window.__player.cmd('goto', i), i); await page.waitForFunction((i) => window.__player.state().i === i && window.__player.state().busy === false, {}, i); await sleep(500);
    ok(await count(`.dk-fs ${ON[kind]}`) === 0 && await count(`.dk-fs ${ITEM[kind]}`) === 1, `${kind}: present mode: the slide arrives with the mark built and not showing`);
    await page.keyboard.press('ArrowRight'); await page.waitForFunction(() => window.__player.state().s === 1); await sleep(300);
    ok(await count(`.dk-fs ${ON[kind]}`) === 1, `${kind}: step forward shows it`);
    await sleep(SETTLE[kind]);
    if (kind === 'countup') ok(await q('.dk-cu-n', (e) => e.textContent) === '12,400' && await q('.dk-cu-p', (e) => e.textContent) === '$' && await q('.dk-cu-s', (e) => e.textContent) === '+', 'countup: it ends on $12,400+');
    if (kind === 'note') ok(await q('.dk-note', (e) => e.textContent) === SPEC.note.label, 'note: shows the note text');
    if (kind === 'stamp') ok(await q('.dk-stamp-t', (e) => e.textContent) === 'Approved' && await q('.dk-stamp-t', (e) => getComputedStyle(e).textTransform) === 'uppercase', 'stamp: shows the stamp text (set in capitals)');
    if (i === 0 || kind === 'stamp') await shot(page, `S-present-${kind}`);
    await page.keyboard.press('ArrowLeft'); await page.waitForFunction(() => window.__player.state().s === 0); await sleep(700);
    ok(await count(`.dk-fs ${ON[kind]}`) === 0, `${kind}: stepping back removes it`);
    await page.keyboard.press('ArrowRight'); await page.waitForFunction(() => window.__player.state().s === 1); await sleep(300);
    await page.keyboard.press('ArrowRight'); await page.waitForFunction(() => window.__player.state().s === 2); await sleep(700);
    ok(await count(`.dk-fs .on`) === 0, `${kind}: the next advance returns to the whole slide with nothing left on it`);
  }
  // live region: a note, a stamp and a count-up announce their text once
  await page.evaluate(() => window.__player.cmd('goto', 5)); await page.waitForFunction(() => window.__player.state().i === 5 && window.__player.state().busy === false); await sleep(300);
  await page.keyboard.press('ArrowRight'); await sleep(300);
  ok((await q('.dk-live', (e) => e.textContent)).includes(SPEC.note.label) && await q('.dk-cap', (e) => e.textContent === '') && await q('.dk-cap', (e) => !e.classList.contains('on')), 'note: its text is announced in the live region, and the caption bar stays out of the way');
  await page.evaluate(() => window.__player.cmd('goto', 7)); await page.waitForFunction(() => window.__player.state().i === 7 && window.__player.state().busy === false); await sleep(300);
  await page.keyboard.press('ArrowRight'); await sleep(250);
  const mid = await q('.dk-cu-n', (e) => e.textContent);
  ok((await q('.dk-live', (e) => e.textContent)).includes('$12,400+') && await q('.dk-cu', (e) => e.getAttribute('aria-hidden') === 'true'), `countup: the live region announces only the final value, not the counting (the number on screen was ${mid})`);
  ok(await q('.dk-cap', (e) => e.textContent === 'Revenue this quarter' && e.classList.contains('on')), 'countup: its caption (the step text) shows in the caption bar');
  // a jump in the middle of the count leaves nothing behind
  await page.evaluate(() => window.__player.cmd('goto', 0)); await page.waitForFunction(() => window.__player.state().i === 0 && window.__player.state().busy === false); await sleep(500);
  ok(await count('.dk-fs .on') === 0 && await count('.dk-fs > *') === 1 && await count('.dk-cu') === 0, 'jumping slides mid-count: the new slide starts clean (one mark, none showing, no stray number)');
  // resize: the note stays on the slide and re-lays out
  await page.evaluate(() => window.__player.cmd('goto', 5)); await page.waitForFunction(() => window.__player.state().i === 5 && window.__player.state().busy === false); await sleep(400);
  await page.keyboard.press('ArrowRight'); await sleep(1400);
  const inStage = () => page.evaluate(() => { const s = document.querySelector('.present-root .dk-stage').getBoundingClientRect(), n = document.querySelector('.present-root .dk-note').getBoundingClientRect(); return { l: n.left - s.left, t: n.top - s.top, r: s.right - n.right, b: s.bottom - n.bottom, w: n.width, s: s.width }; });
  const a1 = await inStage(); ok(a1.l >= 0 && a1.t >= 0 && a1.r >= 0 && a1.b >= 0, `note: stays on the slide (${JSON.stringify(a1)})`);
  await page.setViewport({ width: 900, height: 700 }); await sleep(600);
  const a2 = await inStage(); ok(a2.l >= 0 && a2.t >= 0 && a2.r >= 0 && a2.b >= 0 && a2.s < a1.s && a2.w < a1.w, `note: resizing re-lays it out and it stays on the slide (${Math.round(a1.w)}px -> ${Math.round(a2.w)}px wide)`);
  await page.setViewport({ width: 1440, height: 900 }); await sleep(400);
  await page.keyboard.press('Escape'); await sleep(300);

  /* ---------------- 3. the presenter view ---------------- */
  console.log('  presenter view');
  const did = (await deckOf(page)).id;
  await page.evaluate(() => window.__editor.flush());
  await page.evaluate((i) => window.__editor.select(i), 4); await press(page, '#btn-present'); await page.waitForSelector('.present-root .dk-stage'); await page.waitForFunction(() => window.__player && window.__player.state().busy === false); await sleep(600);
  const pv = await newPage({ ctx, viewport: { width: 1180, height: 720 } });
  await pv.page.goto(`${URL0}/presenter?deck=${encodeURIComponent(did)}`, { waitUntil: 'networkidle2' }); await sleep(1500);
  const pvq = async (sel) => (await pv.page.$$eval(sel, (a) => a.length));
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7]) {
    const kind = KINDS[i];
    await page.bringToFront();   // the window that shows the deck runs the show; the presenter window follows it
    await page.evaluate((i) => window.__player.cmd('goto', i), i); await page.waitForFunction((i) => window.__player.state().i === i && window.__player.state().busy === false, { timeout: 15000 }, i); await sleep(700);
    ok(await pvq(`#pv-fs ${ITEM[kind]}`) === 1 && await pvq(`#pv-fs ${ON[kind]}`) === 0, `${kind}: presenter view: the current picture has it built, not yet showing`);
    await page.evaluate(() => window.__player.cmd('next')); await sleep(SETTLE[kind] > 2000 ? 2800 : 1500);
    ok(await pvq(`#pv-fs ${ON[kind]}`) === 1, `${kind}: presenter view: the current picture shows it after the step`);
    if (i < 7) ok(await pvq(`#pv-nfs ${ITEM[KINDS[i + 1]]}`) === 1 && await pvq(`#pv-nfs .on`) === 0, `${kind}: presenter view: the "up next" picture has the next slide's mark ready, not showing`);
    if (kind === 'note' || kind === 'countup') await shot(pv.page, `S-presenter-${kind}`);
  }
  await pv.page.close(); await page.keyboard.press('Escape'); await sleep(300);
  await page.close();

  /* ---------------- 4. reduced motion ---------------- */
  console.log('  reduced motion');
  const decks = {};
  const put = (id, slides) => {
    const deck = { version: 1, title: 'Focus kinds', aspect: '16:9', theme: { bg: '#0c0c0c', ink: '#f4f4f5', accent: '#4f46e5', font: 'Plus Jakarta Sans' }, assets: { p1: { w: 1280, h: 720, url: `${dev.store.base}decks/${id}/a/p1.png` } }, slides };
    dev.store.files.set(`decks/${id}/deck.json`, { body: Buffer.from(JSON.stringify(deck)), contentType: 'application/json', at: Date.now() });
    dev.store.files.set(`decks/${id}/a/p1.png`, { body: png, contentType: 'image/png', at: Date.now() });
  };
  const V = 'FocusKindsAAAAAA';
  put(V, KINDS.map((k, i) => ({ id: 'k' + i, type: 'image', asset: 'p1', title: SPEC[k].label ? undefined : undefined, hotspots: [], transition: { effect: 'none', duration: 1000 }, steps: [{ kind: k, rect: SPEC[k].rect, ...(SPEC[k].label ? { label: SPEC[k].label } : {}), ...(SPEC[k].count ? { count: SPEC[k].count } : {}) }] })).concat([{ id: 'future', type: 'image', asset: 'p1', hotspots: [], transition: { effect: 'none', duration: 1000 }, steps: [{ kind: 'sparkle', rect: SPEC.box.rect }, { kind: 'box', rect: SPEC.box.rect }] }]));
  const rm = await newPage({ viewport: { width: 1440, height: 900 }, reduced: true });
  await rm.page.goto(`${URL0}/d/${V}`, { waitUntil: 'networkidle2' }); await ready(rm.page); await sleep(500);
  for (let i = 0; i < KINDS.length; i++) {
    const kind = KINDS[i];
    await rm.page.evaluate((i) => window.__player.cmd('goto', i), i); await rm.page.waitForFunction((i) => window.__player.state().i === i && window.__player.state().busy === false, {}, i); await sleep(400);
    await rm.page.keyboard.press('ArrowRight'); await rm.page.waitForFunction(() => window.__player.state().s === 1); await sleep(120);
    const early = await rm.page.evaluate((sel) => { const e = document.querySelector(sel); return { on: !!e, anims: document.querySelector('.dk-fs').getAnimations({ subtree: true }).filter((a) => a.animationName !== undefined).length, txt: document.querySelector('.dk-cu-n')?.textContent }; }, ON[kind]);
    ok(early.on && early.anims === 0, `${kind}: reduced motion: the finished picture is there at once, no CSS animation running (${JSON.stringify(early)})`);
    if (kind === 'countup') ok(early.txt === '12,400', 'countup: reduced motion shows the final number straight away');
    if (kind === 'underline' || kind === 'strike' || kind === 'box') ok(await rm.page.$$eval('.dk-fs .on path.dk-ink', (p) => p.length > 0 && p.every((x) => getComputedStyle(x).strokeDashoffset === '0px')), `${kind}: reduced motion: the line is simply drawn (nothing left to draw)`);
    await sleep(350);
    ok(await rm.page.evaluate(() => document.querySelector('.dk-fs').getAnimations({ subtree: true }).length) === 0, `${kind}: reduced motion: nothing is moving 350 ms later`);
    await shot(rm.page, `S-reduced-${kind}`);
    await rm.page.keyboard.press('ArrowLeft'); await sleep(450);
    ok(await rm.page.$$eval('.dk-fs .on', (a) => a.length) === 0, `${kind}: reduced motion: back removes it`);
  }
  await rm.page.close();

  /* ---------------- 5. the public viewer: every kind, both themes, both widths ---------------- */
  console.log('  public viewer: screenshots and an unknown kind');
  for (const [w, h] of [[1440, 900], [390, 844]]) for (const theme of ['light', 'dark']) {
    const v = await newPage({ viewport: { width: w, height: h, isMobile: w < 500, hasTouch: w < 500, deviceScaleFactor: w < 500 ? 2 : 1 } });
    await v.page.evaluateOnNewDocument((t) => { try { localStorage.setItem('theme', t); } catch {} }, theme);
    await v.page.goto(`${URL0}/d/${V}`, { waitUntil: 'networkidle2' }); await ready(v.page); await sleep(500);
    const verdict = [];
    for (let i = 0; i < KINDS.length; i++) {
      const kind = KINDS[i];
      await v.page.evaluate((i) => window.__player.cmd('goto', i), i); await v.page.waitForFunction((i) => window.__player.state().i === i && window.__player.state().busy === false, {}, i); await sleep(350);
      await v.page.keyboard.press('ArrowRight'); await v.page.waitForFunction(() => window.__player.state().s === 1); await sleep(SETTLE[kind]);
      await v.page.mouse.move(w / 2, h - 3); await sleep(50);
      const m = await v.page.evaluate((on, kind) => {
        const e = document.querySelector('.dk-fs ' + on); if (!e) return { kind, on: false };
        const s = document.querySelector('.dk-stage').getBoundingClientRect(), r = e.getBoundingClientRect(), t = kind === 'note' ? document.querySelector('.dk-note').getBoundingClientRect() : kind === 'stamp' ? document.querySelector('.dk-stamp-t').getBoundingClientRect() : kind === 'countup' ? document.querySelector('.dk-cu-c').getBoundingClientRect() : null;
        return { kind, on: true, inside: !t || (t.left >= s.left - 1 && t.top >= s.top - 1 && t.right <= s.right + 1 && t.bottom <= s.bottom + 1), cu: document.querySelector('.dk-cu-n')?.textContent };
      }, ON[kind], kind);
      verdict.push(m); await shot(v.page, `S-${kind}-${theme}-${w}`);
    }
    ok(verdict.every((m) => m.on && m.inside !== false), `public viewer ${w}px ${theme}: every kind shows, and note, stamp and number stay on the slide (${verdict.filter((m) => !m.on || m.inside === false).map((m) => m.kind).join(', ') || 'all fine'})`);
    ok(verdict[7].cu === '12,400', `public viewer ${w}px ${theme}: the count-up reached 12,400`);
    ok((await v.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, `no horizontal scroll in the viewer (${w}, ${theme})`);
    if (w === 1440 && theme === 'light') {
      // an unknown kind between the steps of a slide is skipped, the known one after it plays
      await v.page.evaluate(() => window.__player.cmd('goto', 8)); await v.page.waitForFunction(() => window.__player.state().i === 8 && window.__player.state().busy === false); await sleep(400);
      ok((await st(v.page)).max === 2, 'an unknown kind next to a new one is skipped: one step plus the whole slide');
      await v.page.keyboard.press('ArrowRight'); await sleep(1500); ok(await v.page.$$eval('.dk-fs .dk-svg.on', (a) => a.length) === 1, 'and the known step after it plays');
    }
    await v.page.close();
  }
}

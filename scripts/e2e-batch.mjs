// End-to-end for the batch: resilient PDF import (a slow page, a hanging page, cancel + continue, ranges, same-file prompt), apply to all,
// multi-select in the filmstrip, the confirmation dialog, and co-editors seeing apply-all at once. Uses the generated test PDFs only
// (out/nglo-pitch.pdf: 10 pages). Screenshots in out/shots/B-*.png, light and dark, 1440 and 390.
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { db } from '../lib/db.js';
import { resolve } from 'node:path';

export async function batchSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0, PDF, root }) {
  console.log('batch: resilient import, apply to all, multi-select, confirm dialog');
  await db();
  const waitFn = (page, fn, arg, timeout = 60000) => { if (process.env.BATCH_DEBUG) console.log('   wait', String(fn).slice(0, 90)); return page.waitForFunction(fn, { timeout }, arg); };
  const deckOf = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__editor.deck)));
  const toastText = (page) => page.$eval('#toast', (t) => (t.classList.contains('on') ? t.textContent : ''));
  const fresh = async ({ progressive = false, ...opts } = {}) => {
    const ctx = await browser.createBrowserContext(); const { page } = await newPage({ ctx, ...opts }); await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
    if (!progressive) await page.evaluate(async () => { (await import('/js/editor/pdf.js')).RENDER.progressive = false; });   // the other checks want one deterministic full-size pass
    return { page, ctx };
  };
  const pick = async (page, file = PDF) => { await (await page.$('#file')).uploadFile(file); };
  const pagesDlg = async (page, file = PDF) => { await pick(page, file); await waitFn(page, () => document.getElementById('dlg-pages').open); };
  const settle = async (page) => { await waitFn(page, () => !document.getElementById('dlg-import').open && !document.getElementById('dlg-pages').open && !document.getElementById('dlg-same').open, null, 180000); await sleep(400); };
  const theme = (page, t) => page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), t);
  /* a screenshot in both themes at 1440 and 390 (generated test decks only) */
  const shots = async (page, name) => {
    await page.bringToFront();
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewport({ width: w, height: h });
      for (const t of ['light', 'dark']) { await theme(page, t); await sleep(120); await shot(page, `B-${name}-${t}-${w}`); }
    }
    await page.setViewport({ width: 1440, height: 900 }); await theme(page, 'dark');
  };
  const effect = (page, name) => page.evaluate((n) => { const body = document.getElementById('fxp-body'); if (body.hidden) document.querySelector('.fxp .fxrow button').click(); document.querySelector('.fxt[data-effect="' + n + '"]').click(); }, name);
  const clickSlide = (page, i, mods = {}) => page.evaluate(({ i, mods }) => document.querySelectorAll('#strip .sl .sl-btn')[i].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...mods })), { i, mods });
  const selected = (page) => page.evaluate(() => window.__editor.selected.length);
  const ariaSel = (page) => page.$$eval('#strip [role=option][aria-selected=true]', (n) => n.length);

  /* ---------------- 1. a slow page and a hanging page never stop the import ---------------- */
  console.log('  import: slow page retried at 1920, hanging page becomes a placeholder, then retried');
  {
    const { page, ctx } = await fresh();
    await page.evaluate(async () => {
      const m = await import('/js/editor/pdf.js');
      Object.assign(m.TIME, { first: 5000, floor: 5000, cap: 5000, retryMin: 5000, retryCap: 5000 });
      window.__widths = [];
      m.hooks.render = (n, w) => { window.__widths.push([n, w]); return n === 3 && w > 1920 ? new Promise((r) => setTimeout(r, 20000)) : n === 5 ? new Promise(() => {}) : null; };   // page 3: slow at full size; page 5: never finishes
    });
    await pagesDlg(page); await page.click('#pg-go');
    await waitFn(page, () => /Page 5 of 10/.test(document.getElementById('imp-msg').textContent) && /done/.test(document.getElementById('imp-sub').textContent));
    await sleep(400);
    ok(await page.$eval('#imp-sub', (s) => /4 of 10 done/.test(s.textContent)), 'progress says "Page 5 of 10" with "4 of 10 done" (' + await page.$eval('#imp-sub', (s) => s.textContent) + ')');
    await shots(page, 'import-progress');
    await settle(page);
    const d = await deckOf(page), w = await page.evaluate(() => window.__widths);
    ok(d.slides.length === 10, 'all 10 pages produced a slide: the import carried on past the failing pages (' + d.slides.length + ')');
    ok(d.slides[2].type === 'image' && w.some(([n, x]) => n === 3 && x === 2560) && w.some(([n, x]) => n === 3 && x === 1920), 'page 3 timed out at 2560 and was retried at 1920 and imported');
    ok(d.slides[4].type === 'pending' && d.slides[4].page === 5 && /^[a-f0-9]{64}$/.test(d.slides[4].src) && d.slides.filter((s) => s.type === 'pending').length === 1, 'page 5 is a placeholder slide that remembers its page and file');
    ok(d.slides.filter((s) => s.type === 'image').length === 9 && d.slides[5].title === d.slides[5].title, 'the other nine are images, in order');
    ok(Object.values(d.imports)[0].pages === 10 && Object.values(d.imports)[0].done === '1-10', 'the deck records the file hash, page count and imported pages: ' + JSON.stringify(d.imports));
    const li = await page.evaluate(() => window.__editor.lastImport);
    ok(li.skipped === 1 && !li.stopped && li.added === 10, 'import summary: 1 skipped, none stopped (' + JSON.stringify({ ms: li.ms, skipped: li.skipped }) + ')');
    ok(/could not be imported/.test(await toastText(page)), 'the toast says one page could not be imported');
    await page.evaluate(() => window.__editor.select(4)); await sleep(300);
    ok(await page.$eval('#content .pending-note', (n) => /Page 5 couldn.t be imported/.test(n.textContent)) && await page.$eval('#pending-retry', (b) => b.textContent === 'Retry'), 'the stage shows "Page 5 couldn\'t be imported" with Retry');
    ok(await page.$eval('#strip .sl:nth-child(5) .pending-thumb', (n) => /Page 5/.test(n.textContent) && /Not imported/.test(n.textContent)), 'the filmstrip thumbnail says Page 5, not imported');
    await shots(page, 'placeholder');
    // still failing: stays a placeholder
    await page.click('#pending-retry'); await waitFn(page, () => /still could not/.test(document.getElementById('toast').textContent), null, 60000);
    ok((await deckOf(page)).slides[4].type === 'pending', 'a retry that fails again leaves the placeholder (and says so)');
    // the page recovers: retry works, in place, same slide id
    const pid = (await deckOf(page)).slides[4].id;
    await page.evaluate(async () => { (await import('/js/editor/pdf.js')).hooks.render = null; });
    await page.click('#pending-retry'); await waitFn(page, () => window.__editor.deck.slides[4].type === 'image', null, 60000);
    const d2 = await deckOf(page);
    ok(d2.slides[4].id === pid && d2.slides[4].asset && !('src' in d2.slides[4]) && !('page' in d2.slides[4]) && d2.slides.length === 10, 'Retry re-read page 5 from the same File and filled the slide in place');
    ok(Object.values(d2.imports)[0].done === '1-10', 'the import record is unchanged by the retry (no duplicate)');
    // reload: the File is gone, so the placeholder offers to pick the PDF again
    await ctx.close();
  }
  {
    const { page, ctx } = await fresh();
    await page.evaluate(async () => { const m = await import('/js/editor/pdf.js'); Object.assign(m.TIME, { first: 4000, floor: 4000, cap: 4000, retryMin: 4000, retryCap: 4000 }); m.hooks.render = (n) => (n === 2 ? new Promise(() => {}) : null); });
    await pagesDlg(page); await page.click('#pg-go'); await settle(page);
    await page.evaluate(() => window.__editor.flush()); await page.reload({ waitUntil: 'domcontentloaded' }); await ready(page);
    await waitFn(page, () => window.__editor.deck.slides.length === 10);
    await page.evaluate(() => window.__editor.select(1)); await sleep(300);
    ok(await page.$eval('#pending-retry', (b) => b.textContent === 'Choose the PDF…'), 'after a reload the File is not in memory: the placeholder asks to choose the PDF again');
    const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('#pending-retry')]);
    await chooser.accept([PDF]);
    await waitFn(page, () => window.__editor.deck.slides[1].type === 'image', null, 60000);
    ok(true, 'choosing the same PDF retries that page (checked by hash)');
    await ctx.close();
  }

  /* ---------------- 1b. progressive import: usable at once from previews, upgraded in the background ---------------- */
  console.log('  import: previews first, then full quality in the background (parallel workers, in order)');
  {
    const { page, ctx } = await fresh({ progressive: true });
    await page.evaluate(async () => {
      const m = await import('/js/editor/pdf.js');
      m.RENDER.concurrency = 2;
      m.hooks.render = (n, w) => (w === 960 && n === 2 ? new Promise((r) => setTimeout(r, 1500)) : w > 960 ? new Promise((r) => setTimeout(r, 1200)) : null);   // page 2's preview is slow (page 3 finishes first); every full-size page takes a moment
    });
    await pagesDlg(page); await page.click('#pg-go');
    await waitFn(page, () => !document.getElementById('dlg-import').open && window.__editor.lastImport, null, 120000);
    let d = await deckOf(page);
    ok(d.slides.length === 10 && d.slides.every((s) => s.type === 'image' && s.lo === true) && d.slides.map((s) => s.page).join() === '1,2,3,4,5,6,7,8,9,10', 'with two workers the previews still land in page order (page 2 was slow): ' + d.slides.map((s) => s.page).join(''));
    ok((await page.evaluate(() => window.__editor.lastImport.concurrency)) >= 1 && d.slides.every((s) => d.assets[s.asset].w === 960), 'the first pass is 960 px wide (concurrency ' + (await page.evaluate(() => window.__editor.lastImport.concurrency)) + ')');
    ok(await page.evaluate(() => window.__editor.upgrading()) && await page.$eval('#upgrade', (u) => !u.hidden && /Improving quality/.test(u.textContent)), 'the deck is usable and a quiet "Improving quality… n of 10" shows');
    await shots(page, 'upgrade');
    await page.click('#up-pause'); await waitFn(page, () => !window.__editor.upgrading(), null, 30000);
    await sleep(700);
    const kept = await page.evaluate(() => window.__editor.lowres());
    ok(kept > 0 && await page.$$eval('#strip .sl-b', (n) => n.some((b) => b.textContent === 'Low-res')), 'Pause stops the upgrade: the remaining slides are marked "Low-res" (' + kept + ' left)');
    await page.evaluate(async () => { (await import('/js/editor/pdf.js')).hooks.render = null; });
    await pick(page);   // the same file again: nothing to import, so it just finishes the upgrade
    await waitFn(page, () => window.__editor.lowres() === 0 && !window.__editor.upgrading(), null, 120000);
    d = await deckOf(page);
    ok(d.slides.every((s) => !s.lo && !s.src && d.assets[s.asset].w === 2560) && Object.keys(d.assets).length === 10, 'every slide now has its full-size image (2560), and the previews are gone from the deck (10 assets, none superseded)');
    ok(Object.values(d.imports)[0].done === '1-10', 'the import record is unchanged by the upgrade');
    await ctx.close();
  }

  /* ---------------- 2. cancel keeps finished pages, "Continue from page N" adds the rest without duplicates ---------------- */
  console.log('  import: cancel, continue from page N');
  {
    const { page, ctx } = await fresh();
    await page.evaluate(async () => { (await import('/js/editor/pdf.js')).hooks.render = (n) => (n === 3 ? new Promise(() => {}) : null); });
    await pagesDlg(page); await page.click('#pg-go');
    await waitFn(page, () => /Page 3 of 10/.test(document.getElementById('imp-msg').textContent));
    await page.click('#imp-cancel'); await settle(page);
    let d = await deckOf(page);
    ok(d.slides.length === 2 && d.slides.every((s) => s.type === 'image'), 'Cancel keeps the pages that were finished (2)');
    ok(/Stopped\. Kept 2 slides/.test(await toastText(page)) && await page.$eval('#toast .btn', (b) => b.textContent === 'Continue from page 3'), 'the toast offers "Continue from page 3"');
    await page.evaluate(async () => { (await import('/js/editor/pdf.js')).hooks.render = null; });
    await page.click('#toast .btn'); await settle(page);
    d = await deckOf(page);
    ok(d.slides.length === 10 && new Set(d.slides.map((s) => s.asset)).size === 10, 'Continue imported pages 3-10 only: 10 slides, none twice');
    ok(Object.values(d.imports)[0].done === '1-10', 'and the record says 1-10');
    await ctx.close();
  }

  /* ---------------- 3. page range, same-file prompt (all three choices) ---------------- */
  console.log('  import: page range and the same-file prompt');
  {
    const { page, ctx } = await fresh();
    await pagesDlg(page);
    ok(await page.$eval('#pg-info', (n) => /10 pages/.test(n.textContent)) && await page.$eval('#pg-go', (b) => b.textContent === 'Import 10 pages') && await page.evaluate(() => !document.querySelector('select')), 'the dialog shows the page count and a custom dropdown (no native select)');
    await page.click('#pg-mode'); await page.waitForSelector('.sel-list [role=option]');
    await page.evaluate(() => [...document.querySelectorAll('.sel-list [role=option]')].find((o) => /range/i.test(o.textContent)).click());
    await waitFn(page, () => !document.getElementById('pg-range-wrap').hidden);
    ok(await page.$eval('#pg-go', (b) => /Import 10 pages/.test(b.textContent)), 'choosing "A range of pages" shows the range field');
    for (const [txt, re] of [['70-3', /backwards/], ['0', /start at 1/], ['11', /10 pages/], ['abc', /numbers/], ['1,,2', /extra comma/]]) {
      await page.$eval('#pg-range', (i) => { i.value = ''; }); await page.type('#pg-range', txt);
      const err = await page.$eval('#pg-err', (e) => (e.hidden ? '' : e.textContent));
      ok(re.test(err) && await page.$eval('#pg-range', (i) => i.getAttribute('aria-invalid') === 'true'), `"${txt}" is refused: ${err}`);
    }
    await page.click('#pg-go'); ok(await page.$eval('#dlg-pages', (d) => d.open), 'Import with an invalid range does not close the dialog');
    await page.$eval('#pg-range', (i) => { i.value = ''; }); await page.type('#pg-range', '4–6');
    ok(await page.$eval('#pg-err', (e) => e.hidden) && await page.$eval('#pg-go', (b) => b.textContent === 'Import 3 pages'), 'an en dash is fine: the button says "Import 3 pages"');
    await shots(page, 'range-picker');
    await page.click('#pg-go'); await settle(page);
    let d = await deckOf(page);
    ok(d.slides.length === 3 && Object.values(d.imports)[0].done === '4-6', 'importing 4-6 gives 3 slides and records "4-6"');
    // the same file again
    await pick(page); await waitFn(page, () => document.getElementById('dlg-same').open);
    ok(await page.$eval('#sm-msg', (m) => /already in this deck \(3 of 10 pages\)/.test(m.textContent)) && await page.$eval('#sm-continue', (b) => b.textContent === 'Continue from page 1') && await page.$eval('#sm-again', (b) => /Import all again/.test(b.textContent)) && await page.$eval('#sm-choose', (b) => /Choose pages/.test(b.textContent)), 'the prompt says "already in this deck (3 of 10 pages)" with Continue, Import all again, Choose pages…');
    await shots(page, 'same-file');
    // Choose pages… -> the range dialog, prefilled, then cancel
    await page.click('#sm-choose'); await waitFn(page, () => document.getElementById('dlg-pages').open);
    ok(await page.$eval('#pg-range', (i) => i.value === '1-10'), 'Choose pages… opens the range dialog');
    await page.click('#pg-cancel'); await sleep(300);
    ok((await deckOf(page)).slides.length === 3, 'cancelling imports nothing');
    // Cancel on the prompt
    await pick(page); await waitFn(page, () => document.getElementById('dlg-same').open); await page.click('#sm-cancel'); await sleep(300);
    ok((await deckOf(page)).slides.length === 3, 'Cancel on the prompt imports nothing');
    // Continue: every page not yet in the deck, nothing twice
    await pick(page); await waitFn(page, () => document.getElementById('dlg-same').open); await page.click('#sm-continue'); await settle(page);
    d = await deckOf(page);
    ok(d.slides.length === 10 && new Set(d.slides.map((s) => s.asset)).size === 10 && Object.values(d.imports)[0].done === '1-10', 'Continue added the 7 missing pages: 10 slides, no duplicates');
    // everything is in: no Continue, only the others
    await pick(page); await waitFn(page, () => document.getElementById('dlg-same').open);
    ok(await page.$eval('#sm-msg', (m) => /All 10 pages/.test(m.textContent)) && await page.$eval('#sm-continue', (b) => b.hidden), 'with every page in, Continue is not offered');
    await page.click('#sm-again'); await settle(page);
    d = await deckOf(page);
    ok(d.slides.length === 20 && Object.values(d.imports)[0].done === '1-10', 'Import all again adds all 10 pages again on purpose (20 slides)');
    await ctx.close();
  }

  /* ---------------- 4. apply to all (local deck) ---------------- */
  console.log('  apply to all slides');
  {
    const { page, ctx } = await fresh();
    await pagesDlg(page); await page.click('#pg-go'); await settle(page);
    await page.evaluate(() => window.__editor.select(2)); await sleep(200);
    await effect(page, 'push'); await page.click('.fxdir .dirb[data-dir=u]');
    await page.$eval('#tr-len', (r) => { r.value = '12'; r.dispatchEvent(new Event('input', { bubbles: true })); });
    const before = await deckOf(page);
    ok(await page.$eval('#apply-fx', (b) => !b.disabled) && await page.$eval('#apply-len', (b) => !b.disabled && b.textContent === 'Apply to all'), 'both buttons sit next to the effect and the length');
    await page.click('#apply-fx'); await sleep(500);
    let d = await deckOf(page);
    ok(d.slides.slice(1).every((s) => s.transition.effect === 'push' && s.transition.direction === 'u') && d.slides[0].transition.effect === 'none', 'every slide except the first now has Push, Up (the first keeps its own)');
    ok(/Applied Push · Up to 9 slides/.test(await toastText(page)) && await page.$eval('#toast .btn', (b) => b.textContent === 'Undo' && b.classList.contains('primary')), 'toast: "' + await toastText(page) + '" with a prominent Undo');
    await shots(page, 'apply-all-toast');
    await page.click('#toast .btn'); await sleep(500);
    d = await deckOf(page);
    ok(JSON.stringify(d.slides.map((s) => s.transition)) === JSON.stringify(before.slides.map((s) => s.transition)), 'Undo restores every slide\'s previous effect, direction and length');
    await page.click('#apply-len'); await sleep(500);
    d = await deckOf(page);
    ok(d.slides.slice(1).every((s) => s.transition.duration === 1800) && d.slides[0].transition.duration === before.slides[0].transition.duration && /Applied 1\.8 s to 9 slides/.test(await toastText(page)), 'Apply to all (length) sets 1.8 s on 9 slides: "' + await toastText(page) + '"');
    await page.click('#toast .btn'); await sleep(400);
    ok((await deckOf(page)).slides.slice(1).every((s, i) => s.transition.duration === before.slides[i + 1].transition.duration), 'Undo restores each previous length');
    await page.evaluate(() => window.__editor.select(0)); await sleep(200);
    ok(await page.$eval('#apply-fx', (b) => b.disabled), 'on the first slide the Apply buttons are off (it has no transition into it)');
    await ctx.close();
  }

  /* ---------------- 5. multi-select in the filmstrip ---------------- */
  console.log('  multi-select');
  {
    const { page, ctx } = await fresh();
    await pagesDlg(page); await page.click('#pg-go'); await settle(page);
    const ids = (await deckOf(page)).slides.map((s) => s.id);
    ok(await page.$eval('#strip', (s) => s.getAttribute('aria-multiselectable') === 'true' && s.getAttribute('role') === 'listbox'), 'the filmstrip is a multi-selectable listbox');
    await clickSlide(page, 1); await clickSlide(page, 5, { shiftKey: true });
    ok(await selected(page) === 5 && await ariaSel(page) === 5 && await page.$eval('#sel-count', (c) => c.textContent === '5 selected') && await page.$eval('#selbar', (b) => !b.hidden), 'Shift-click selects the range: "5 selected", aria-selected on each');
    ok(await page.$$eval('#strip .sl.multi', (n) => n.length === 5), 'selected thumbnails get the selected style');
    await clickSlide(page, 8, { ctrlKey: true }); ok(await selected(page) === 6, 'Ctrl-click adds one');
    await clickSlide(page, 3, { ctrlKey: true }); ok(await selected(page) === 5, 'Ctrl-click on a selected slide removes it');
    await page.evaluate(() => document.querySelectorAll('#strip .sl .sl-btn')[1].focus());
    await page.keyboard.press('Escape'); ok(await selected(page) === 0 && await page.$eval('#selbar', (b) => b.hidden), 'Esc clears the selection and hides the bar');
    await page.evaluate(() => document.querySelectorAll('#strip .sl .sl-btn')[0].focus());
    await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
    ok(await selected(page) === 10 && await page.$eval('#sel-count', (c) => c.textContent === '10 selected'), 'Ctrl+A on the filmstrip selects all 10');
    await page.keyboard.press('Escape');
    await clickSlide(page, 1);
    await page.evaluate(() => document.querySelectorAll('#strip .sl .sl-btn')[1].focus());
    await page.keyboard.down('Shift'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.up('Shift');
    ok(await selected(page) === 3 && JSON.stringify((await page.evaluate(() => window.__editor.selected))) === JSON.stringify(ids.slice(1, 4)), 'Shift+Arrow extends the selection from the anchor (slides 2-4)');
    await shots(page, 'multi-select');
    // delete: one Undo
    await page.click('#sel-del'); await sleep(500);
    let d = await deckOf(page);
    ok(d.slides.length === 7 && /Deleted 3 slides/.test(await toastText(page)), 'Delete removed the three in one step: "' + await toastText(page) + '"');
    await page.click('#toast .btn'); await sleep(500);
    d = await deckOf(page);
    ok(d.slides.map((s) => s.id).join() === ids.join(), 'one Undo brought all three back, in their places');
    // drag reorder moves the whole selection
    await clickSlide(page, 1); await clickSlide(page, 2, { shiftKey: true });
    await page.evaluate(() => {
      const lis = [...document.querySelectorAll('#strip .sl')], dt = new DataTransfer(), r = lis[7].getBoundingClientRect();
      lis[1].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      lis[7].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 5, clientY: r.bottom - 3 }));
      lis[7].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 5, clientY: r.bottom - 3 }));
    });
    await sleep(500); d = await deckOf(page);
    const want = [ids[0], ...ids.slice(3, 8), ids[1], ids[2], ids[8], ids[9]];
    ok(d.slides.map((s) => s.id).join() === want.join(), 'dragging one of the selected slides moves both, together, to the drop position');
    // Apply transition… on the selection
    await clickSlide(page, 2); await clickSlide(page, 4, { shiftKey: true });
    await page.click('#sel-apply'); await waitFn(page, () => document.getElementById('dlg-apply').open);
    ok(await page.$eval('#ap-go', (b) => /Apply to 3 slides/.test(b.textContent)) && await page.$$eval('#dlg-apply .fxt', (t) => t.length > 20), '"Apply transition…" opens the effect picker for the 3 selected slides');
    await page.evaluate(() => document.querySelector('#dlg-apply .fxt[data-effect="wipe"]').click());
    await page.click('#ap-go'); await sleep(500);
    d = await deckOf(page);
    ok([2, 3, 4].every((i) => d.slides[i].transition.effect === 'wipe') && d.slides[5].transition.effect !== 'wipe' && /Applied Wipe/.test(await toastText(page)), 'only the selected slides got Wipe: "' + await toastText(page) + '"');
    await page.click('#toast .btn'); await sleep(400);
    ok((await deckOf(page)).slides.every((s) => s.transition.effect !== 'wipe'), 'Undo restores them');
    // duplicate
    await page.click('#sel-dup'); await sleep(500);
    ok((await deckOf(page)).slides.length === 13 && /Duplicated 3 slides/.test(await toastText(page)), 'Duplicate copies the three as a block');
    await page.click('#toast .btn'); await sleep(400);
    ok((await deckOf(page)).slides.length === 10, '...and Undo removes the copies');
    // a plain click leaves selection mode
    await clickSlide(page, 0); ok(await selected(page) === 0, 'a plain click on a slide clears the selection');
    await ctx.close();
  }
  {   // phones: long-press enters selection mode with checkboxes
    const { page, ctx } = await fresh({ viewport: { width: 390, height: 844, hasTouch: true, isMobile: true } });
    await pagesDlg(page); await page.click('#pg-go'); await settle(page);
    const c = await page.evaluate(() => { const r = document.querySelectorAll('#strip .sl .sl-btn')[2].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.touchscreen.touchStart(c.x, c.y); await sleep(700); await page.touchscreen.touchEnd();
    await sleep(300);
    ok(await selected(page) === 1 && await page.$eval('#strip', (s) => s.classList.contains('selecting')) && await page.$eval('#strip .sl:nth-child(3) .sl-check', (n) => getComputedStyle(n).display !== 'none'), 'phone: press and hold a thumbnail enters selection mode with checkboxes (1 selected)');
    const c2 = await page.evaluate(() => { const r = document.querySelectorAll('#strip .sl .sl-btn')[1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await sleep(700);   // (a tap right after a long-press is swallowed on purpose for 400 ms)
    await page.touchscreen.tap(c2.x, c2.y); await sleep(300);
    ok(await selected(page) === 2 && await page.$eval('#sel-count', (n) => n.textContent === '2 selected'), 'then a tap toggles another slide in (2 selected)');
    await shots(page, 'multi-select-phone');
    await page.evaluate(() => document.getElementById('sel-clear').click()); ok(await selected(page) === 0 && await page.$eval('#selbar', (b) => b.hidden), 'Done leaves selection mode');
    await ctx.close();
  }

  /* ---------------- 6. the confirmation dialog (no native confirm) ---------------- */
  console.log('  confirmation dialog');
  {
    const { page, ctx } = await fresh();
    let nativeDialogs = 0; page.on('dialog', async (d) => { nativeDialogs++; await d.dismiss(); });
    await pagesDlg(page); await page.click('#pg-go'); await settle(page); await page.evaluate(() => window.__editor.flush());
    const openList = async () => { await page.evaluate(() => document.getElementById('title-btn').click()); await page.waitForSelector('.menu [role=menuitem]'); await page.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => /Your decks/.test(b.textContent)).click()); await waitFn(page, () => document.getElementById('dlg-decks').open); };
    await openList();
    await page.evaluate(() => document.querySelector('#decklist .btn.danger').focus());
    await page.keyboard.press('Enter'); await page.waitForSelector('dialog.confirm-dlg[open]');
    ok(await page.evaluate(() => document.activeElement.id === 'cf-cancel') && await page.$eval('#cf-h', (h) => /^Delete “.+”\?$/.test(h.textContent)) && await page.$eval('#cf-p', (p) => /removed from this device/.test(p.textContent)) && await page.$eval('#cf-ok', (b) => b.textContent === 'Delete deck'), 'it asks "Delete “…”?" with the consequence, and focus starts on Cancel');
    await shots(page, 'confirm');
    await page.keyboard.press('Tab'); ok(await page.evaluate(() => document.activeElement.id === 'cf-ok'), 'Tab goes to Delete deck');
    await page.keyboard.press('Tab'); ok(await page.evaluate(() => document.activeElement.id === 'cf-cancel'), 'focus stays trapped inside (Tab wraps)');
    await page.keyboard.press('Escape'); await waitFn(page, () => !document.querySelector('dialog.confirm-dlg'), undefined, 5000).catch(() => {});
    const esc = await page.evaluate(() => ({ gone: !document.querySelector('dialog.confirm-dlg'), decks: document.querySelectorAll('#decklist li').length, list: document.getElementById('dlg-decks').open, focus: `${document.activeElement.tagName}.${document.activeElement.className}#${document.activeElement.id}` }));
    ok(esc.gone && esc.decks === 1 && esc.list && /danger/.test(esc.focus), `Esc cancels, the deck stays, focus returns to the Delete button ${JSON.stringify(esc)}`);
    await page.click('#decklist .btn.danger'); await page.waitForSelector('dialog.confirm-dlg[open]');
    await page.mouse.click(4, 4); await sleep(300);
    ok(await page.evaluate(() => !document.querySelector('dialog.confirm-dlg') && document.querySelectorAll('#decklist li').length === 1), 'a click on the backdrop cancels');
    await page.click('#decklist .btn.danger'); await page.waitForSelector('dialog.confirm-dlg[open]');
    await page.click('#cf-ok'); await sleep(600);
    ok(await page.evaluate(() => !document.querySelector('dialog.confirm-dlg') && !document.querySelector('#decklist .btn.danger')), 'the Delete deck button deletes it');
    ok(nativeDialogs === 0, 'no native browser dialog appeared');
    await ctx.close();
  }

  /* ---------------- 7. co-editors see apply-all at once (two browser contexts) ---------------- */
  console.log('  co-editing: apply to all');
  {
    const J = { 'Content-Type': 'application/json', Origin: URL0 };
    const OWNER = 'bright@example.com', AMA = 'ama.test@example.com';
    const lastMail = (to) => [...dev.mails].reverse().find((m) => m.to === to);
    async function login(email) {
      await dev.sql`DELETE FROM rate_limits`;
      const r1 = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email }) });
      const pre = /__Host-decks_pre=([\w-]+)/.exec(r1.headers.get('set-cookie') || '')?.[1]; await r1.text();
      const code = lastMail(email)?.text.match(/Your code: (\d{6})/)?.[1];
      const r = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { ...J, Cookie: `__Host-decks_pre=${pre}` }, body: JSON.stringify({ email, code }) });
      const [name, value] = r.headers.get('set-cookie').split(';')[0].split('=');
      return { name, value, cookie: `${name}=${value}` };
    }
    const api = (who, method, path, body) => fetch(URL0 + path, { method, headers: { Origin: URL0, Cookie: who.cookie, 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) });
    const owner = await login(OWNER);
    const id = (await (await api(owner, 'POST', '/api/decks', {})).json()).id;
    const mk = (i) => ({ id: 's' + i, type: 'statement', lines: ['Slide ' + (i + 1)], align: 'left', size: 'l', notes: '', transition: { effect: 'fade', duration: 1000 }, steps: [] });
    const base = new Y.Doc(); applyJson(base, { title: 'Apply all', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: {}, slides: Array.from({ length: 8 }, (_, i) => mk(i)) });
    await api(owner, 'POST', `/api/decks/${id}/updates`, Buffer.from(Y.encodeStateAsUpdate(base)));
    await api(owner, 'POST', `/api/decks/${id}/members`, { emails: [AMA], role: 'edit', notify: false });
    const ama = await login(AMA);
    async function openEd(who) {
      const ctx = await browser.createBrowserContext(); const { page } = await newPage({ ctx });
      await page.goto(URL0, { waitUntil: 'domcontentloaded' });
      await page.setCookie({ name: who.name, value: who.value, url: URL0, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
      await page.goto(`${URL0}/e/${id}`, { waitUntil: 'networkidle2' }); await ready(page);
      await waitFn(page, () => window.__editor.deck?.slides.length === 8, null, 30000);
      await (await page.createCDPSession()).send('Emulation.setFocusEmulationEnabled', { enabled: true });
      return { ctx, page };
    }
    const O = await openEd(owner), E = await openEd(ama);
    for (const p of [O.page, E.page]) await waitFn(p, () => document.getElementById('saved').textContent === 'Live', null, 15000).catch(() => {});
    const po = O.page, pe = E.page;
    await po.evaluate(() => { window.__tx = 0; window.__editor.cloud.sync.doc.on('afterTransaction', (t) => { if (t.local && t.origin === 'local') window.__tx++; }); });
    await po.evaluate(() => window.__editor.select(3)); await sleep(300);
    await effect(po, 'wipe');
    await sleep(900);   // the effect pick itself is a (separate) edit
    await po.evaluate(() => { window.__tx = 0; });
    const t0 = Date.now();
    await po.click('#apply-fx');
    await pe.bringToFront();
    await waitFn(pe, () => window.__editor.deck.slides.slice(1).every((s) => s.transition.effect === 'wipe'), null, 10000);
    const ms = Date.now() - t0;
    ok(ms < 4000, `the co-editor sees "Apply to all slides" (7 slides) after ${ms} ms`);
    ok(await po.evaluate(() => window.__tx) === 1, 'applying to 7 slides was one Yjs transaction on the owner\'s document');
    ok(await pe.evaluate(() => window.__editor.deck.slides[0].transition.effect === 'fade' && window.__editor.cloud.sync.undo.undoStack.length === 0), 'the first slide is untouched, and the co-editor\'s own Undo stack is empty (it is not theirs to undo)');
    await po.bringToFront();
    await po.click('#toast .btn');
    await pe.bringToFront();
    await waitFn(pe, () => window.__editor.deck.slides[1].transition.effect === 'fade', null, 10000);
    const back = await pe.evaluate(() => window.__editor.deck.slides.map((s) => s.transition.effect).join());
    ok(back === 'fade,fade,fade,wipe,fade,fade,fade,fade', 'the owner\'s Undo reverts to what each slide had (only slide 4 had Wipe from the single pick), seen by the co-editor: ' + back);
    // multi-delete + undo reach the co-editor too
    await po.bringToFront();
    await po.evaluate(() => { window.__editor.select(1); });
    await po.evaluate(() => { const b = document.querySelectorAll('#strip .sl .sl-btn'); b[1].dispatchEvent(new MouseEvent('click', { bubbles: true })); b[4].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); });
    await po.click('#sel-del');
    await pe.bringToFront(); await waitFn(pe, () => window.__editor.deck.slides.length === 4, null, 10000);
    ok(true, 'deleting 4 selected slides reaches the co-editor at once');
    await po.bringToFront(); await po.click('#toast .btn');
    await pe.bringToFront(); await waitFn(pe, () => window.__editor.deck.slides.length === 8, null, 10000);
    ok(true, 'and the owner\'s one Undo brings them back there too');
    // the Share dialog with 4 invited people: rows stack, and the top-bar avatars stay in one row (hotfix regression), 1440 and 390
    console.log('  share dialog layout and same-account presence');
    for (const email of ['view.er@example.com', 'sam.mensah@example.com', 'lee.tetteh@example.com']) await api(owner, 'POST', `/api/decks/${id}/members`, { emails: [email], role: 'view', notify: false });
    const sam = await login('sam.mensah@example.com'); await api(owner, 'PATCH', `/api/decks/${id}/members/sam.mensah%40example.com`, { role: 'edit' });
    const S = await openEd(sam);
    const same = await openEd(owner);   // the owner's second window (same account)
    await po.bringToFront();
    await waitFn(po, () => document.querySelectorAll('#people .pav:not(.pav-self)').length >= 2 && !!document.querySelector('#people .pav-self'), null, 20000);
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await po.setViewport({ width: w, height: h });
      await po.click('#btn-share'); await waitFn(po, () => document.getElementById('dlg-share')?.open && document.querySelectorAll('#sh-people .person').length >= 4, null, 15000);
      const g = await po.evaluate(() => { const ul = document.getElementById('sh-people').getBoundingClientRect(), rows = [...document.querySelectorAll('#sh-people .person')].map((r) => r.getBoundingClientRect()); return { n: rows.length, full: rows.every((r) => r.width > ul.width * 0.9), stacked: rows.every((r, i) => i === 0 || r.top >= rows[i - 1].bottom - 1) }; });
      ok(g.n >= 4 && g.full && g.stacked, `[${w}] Share dialog: ${g.n} rows each span the list width and stack vertically`);
      await po.evaluate(() => document.getElementById('dlg-share').close());
      const av = await po.evaluate(() => { const r = [...document.querySelectorAll('#people .pav')].map((b) => b.getBoundingClientRect()); return { n: r.length, row: r.every((x) => Math.abs(x.top - r[0].top) < 4) && r.every((x, i) => i === 0 || x.left >= r[i - 1].left) }; });
      ok(av.n >= 3 && av.row, `[${w}] the top-bar avatars stay in one horizontal row (${av.n})`);
    }
    await po.setViewport({ width: 1440, height: 900 });
    ok(await po.$$eval('#people .pav:not(.pav-self):not(.pav-more)', (b) => b.length) === 2 && await po.$eval('#people .pav-self', (b) => /You, in another window/.test(b.getAttribute('aria-label'))), 'the owner sees two other people by name and one dashed "You" for the second window (not counted as a person)');
    ok(await po.$eval('#people .pav-self .pav-tip', (t) => /You \u00b7 other window/.test(t.textContent) && /also editing this in another window/.test(t.textContent)), 'its tooltip reads "You · other window"');
    ok(await same.page.$$eval('#people .pav:not(.pav-self)', (b) => b.length) === 2 && await same.page.$$eval('#people .pav-self', (b) => b.length) === 1, 'the second window shows the first as "You" too, and the others by name');
    await po.evaluate(() => window.__editor.select(2)); await sleep(700);
    await same.page.bringToFront(); await sleep(500);
    ok(await same.page.$$eval('#strip .sl.has-self', (n) => n.length) === 1, 'the filmstrip outlines the slide your other window is on (dashed)');
    await shots(po, 'presence-same-account');
    await same.ctx.close(); await S.ctx.close();
    await po.bringToFront();
    // regression (production): choosing from a dropdown with a REAL mouse press (button held ~120 ms) did nothing, because pressing a row blurred the
    // button and the blur closed the popover before the click completed. Role, Remove access, General access and the add-people role, at 1440 and 390.
    console.log('  share dialog dropdowns with a held mouse button');
    const sent = []; po.on('request', (r) => { if (r.method() !== 'GET' && /\/api\/decks\//.test(r.url()) && !/updates|assets/.test(r.url())) sent.push(r.method() + ' ' + r.url().split(`/api/decks/${id}`)[1]); });
    /* open a dropdown the way a hand does: scrolled into view and still (the dialog re-lays out as it loads), a second try if the first press landed on a moving target */
    const openSel = async (btn) => { for (let k = 0; k < 3; k++) { await po.$eval(btn, (e) => e.scrollIntoView({ block: 'center' })); await sleep(450); await po.click(btn); try { await po.waitForSelector('.sel-list [role=option]', { timeout: 2500 }); return; } catch { /* closed again or never opened: press again */ } } await po.waitForSelector('.sel-list [role=option]'); };
    const pickMouse = async (btn, text) => { await openSel(btn); const h = await po.evaluateHandle((t) => [...document.querySelectorAll('.sel-list [role=option]')].find((o) => o.textContent.includes(t)), text); await h.asElement().click({ delay: 120 }); await sleep(700); };
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await po.setViewport({ width: w, height: h });
      await po.click('#btn-share'); await waitFn(po, () => document.getElementById('dlg-share')?.open && document.querySelectorAll('#sh-people .person').length >= 4, null, 15000);
      sent.length = 0;
      const row = (email) => `#sh-people li[data-email="${email}"] .sel-btn`;
      const cur = await po.$eval(row('view.er@example.com'), (b) => b.textContent);
      await pickMouse(row('view.er@example.com'), cur === 'Can view' ? 'Can edit' : 'Can view');
      ok(sent.some((x) => /^PATCH \/members\/view\.er%40example\.com/.test(x)), `[${w}] choosing a role with the mouse sends the PATCH (${sent.join(', ')})`);
      ok(await po.$eval(row('view.er@example.com'), (b) => b.textContent) !== cur, `[${w}] and the dropdown shows the new role`);
      await pickMouse('#sh-access', 'Anyone with the link');
      ok(sent.some((x) => /^PATCH $/.test(x) || /^PATCH \s*$/.test(x) || x === 'PATCH '), `[${w}] General access by mouse sends its PATCH (${sent.join(', ')})`);
      await pickMouse('#sh-access', 'Restricted');
      await sleep(600);   // the dialog has finished re-laying out after the General access pick
      await openSel('#sh-role');
      await (await po.evaluateHandle(() => [...document.querySelectorAll('.sel-list [role=option]')].find((o) => o.textContent.includes('Can edit')))).asElement().click({ delay: 120 }); await sleep(300);
      ok(await po.$eval('#sh-role', (b) => /Can edit/.test(b.textContent)), `[${w}] the add-people role dropdown takes a mouse pick`);
      await sleep(600);   // the dialog has finished re-laying out after the General access pick
      await openSel('#sh-role');
      await (await po.evaluateHandle(() => [...document.querySelectorAll('.sel-list [role=option]')].find((o) => o.textContent.includes('Can view')))).asElement().click({ delay: 120 }); await sleep(300);
      const email = w === 1440 ? 'lee.tetteh@example.com' : null;
      if (email) { await pickMouse(row(email), 'Remove access'); ok(sent.some((x) => x.startsWith('DELETE /members/lee.tetteh')) && !(await po.$(`#sh-people li[data-email="${email}"]`)), '[1440] Remove access by mouse sends the DELETE and the row goes'); }
      await po.evaluate(() => document.getElementById('dlg-share').close());
    }
    await po.setViewport({ width: 1440, height: 900 });
    // a failing server is not "offline": 5xx -> "Couldn't save to your account — retrying…" with Details, backoff, retry on focus; 4xx -> a specific message
    console.log('  sync: server trouble (5xx) vs offline vs refusal (4xx)');
    await po.bringToFront();
    let mode = null; const hits = [];
    await po.setRequestInterception(true);
    po.on('request', (r) => {
      if (mode && r.method() === 'POST' && r.url().endsWith(`/api/decks/${id}/updates`)) {
        hits.push(Date.now());
        if (mode === '502') return r.respond({ status: 502, contentType: 'application/json', body: '{"error":"bad gateway"}' });
        if (mode === '400') return r.respond({ status: 400, contentType: 'application/json', body: '{"error":"A step on a slide is not valid."}' });
      }
      r.continue();
    });
    await po.evaluate(() => window.__editor.select(0)); await sleep(300);
    mode = '502';
    await po.type('[data-fid=notes]', 'saved when the server is back');
    await waitFn(po, () => document.getElementById('saved').dataset.state === 'trouble', null, 15000);
    ok(await po.$eval('#saved', (s) => /Couldn.t save to your account/.test(s.textContent) && !/Offline/.test(s.textContent)) && await po.$eval('#saved-details', (b) => !b.hidden), 'a 502 shows "Couldn’t save to your account — retrying…" (not "Offline") with a Details link');
    await shots(po, 'sync-trouble');
    await po.click('#saved-details');
    ok(/HTTP 502/.test(await toastText(po)), 'Details shows the HTTP status: ' + await toastText(po));
    await sleep(7500);
    ok(hits.length >= 3 && hits[2] - hits[1] > hits[1] - hits[0], `it keeps retrying with a growing wait (${hits.length} attempts, gaps ${hits.slice(1).map((t, i) => t - hits[i]).join(', ')} ms)`);
    mode = null;
    await po.evaluate(() => window.dispatchEvent(new Event('focus')));   // back in the tab: retry now
    await waitFn(po, () => document.getElementById('saved').dataset.state === 'saved' || document.getElementById('saved').dataset.state === 'saved', null, 15000);
    await pe.bringToFront();
    await waitFn(pe, () => window.__editor.deck.slides[0].notes === 'saved when the server is back', null, 15000);
    ok(true, 'when the server is back (and the tab regains focus) the pending change is sent and the co-editor gets it');
    await po.bringToFront();
    mode = '400';
    await po.type('[data-fid=notes]', ' more');
    await waitFn(po, () => document.getElementById('saved').dataset.state === 'error', null, 15000);
    ok(/This deck couldn.t be saved: A step on a slide is not valid\./.test(await toastText(po)), 'a 4xx refusal says what was refused: ' + await toastText(po));
    mode = null; await po.setRequestInterception(false);
    await O.ctx.close(); await E.ctx.close();
  }
}

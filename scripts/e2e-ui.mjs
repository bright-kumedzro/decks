// Editor chrome, focus kinds and transitions for e2e.mjs: top-bar menus, filmstrip actions, reordering, the "+" menus, the phone sheet,
// the resizable pane, the transition picker, the six new focus kinds (present mode, presenter view, public viewer), the ten new
// transitions, reduced motion and no-WebGL fallbacks. Screenshots go to out/shots/U-*.png (light and dark, 1440 and 390 wide).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const R = {
  highlight: { x: 0.07, y: 0.30, w: 0.62, h: 0.13 }, circle: { x: 0.07, y: 0.27, w: 0.40, h: 0.16 }, arrow: { x: 0.58, y: 0.55, w: 0.28, h: 0.2 },
  blur: { x: 0.06, y: 0.25, w: 0.60, h: 0.22 }, reveal: { x: 0.06, y: 0.52, w: 0.70, h: 0.30 }, magnify: { x: 0.07, y: 0.28, w: 0.33, h: 0.12 },
};
const KINDS = ['highlight', 'circle', 'arrow', 'blur', 'reveal', 'magnify'];

export async function uiSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0, root }) {
  console.log('ui: editor chrome, focus kinds, transitions');
  const ctx = await browser.createBrowserContext();
  const SHOT = (page, name, theme) => page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme).then(() => sleep(150)).then(() => shot(page, `U-${name}-${theme}`));
  const deckOf = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__editor.deck)));
  const labels = (page) => page.$$eval('.menu [role=menuitem]', (a) => a.map((b) => b.textContent.replace(/\s+/g, ' ').trim()));
  const pickItem = (page, text) => page.evaluate((text) => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent.includes(text)).click(), text);
  const hscroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const key = async (page, k, mods = []) => { for (const m of mods) await page.keyboard.down(m); await page.keyboard.press(k); for (const m of mods) await page.keyboard.up(m); };
  const st = (page) => page.evaluate(() => window.__player.state());

  /* A deck made in the page: n picture slides, each with its own colour, a big title and some lines, saved like an import would. */
  async function seed(page, n) {
    await page.evaluate(async (n) => {
      const { store, rid } = await import('/js/editor/store.js');
      const d = window.__editor.deck;
      for (let i = 0; i < n; i++) {
        const c = document.createElement('canvas'); c.width = 1920; c.height = 1080; const x = c.getContext('2d');
        const hue = (i * 83 + 200) % 360, g = x.createLinearGradient(0, 0, 1920, 1080); g.addColorStop(0, `hsl(${hue} 55% 22%)`); g.addColorStop(1, `hsl(${(hue + 40) % 360} 60% 38%)`);
        x.fillStyle = g; x.fillRect(0, 0, 1920, 1080);
        x.fillStyle = '#fff'; x.font = '800 150px sans-serif'; x.fillText('Slide ' + (i + 1), 130, 360);
        x.font = '500 54px sans-serif'; ['A first point goes here', 'A second, longer point follows it', 'And a last one to finish'].forEach((t, k) => x.fillText(t, 130, 520 + k * 90));
        x.fillStyle = 'rgba(255,255,255,.18)'; x.fillRect(1180, 560, 560, 320); x.fillStyle = '#ffd24a'; x.beginPath(); x.arc(1460, 720, 90, 0, 7); x.fill();
        const blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.9)), aid = rid();
        await store.putAsset(d.id, aid, { blob, w: 1920, h: 1080 });
        d.assets[aid] = { w: 1920, h: 1080, type: 'image/webp', size: blob.size };
        d.slides.push({ id: rid(), type: 'image', asset: aid, title: 'Slide ' + (i + 1), hotspots: [], transition: { effect: i ? 'fade' : 'none', duration: 1000 }, steps: [], notes: '' });
      }
      d.title = 'UI test deck';
      await window.__editor.flush();
    }, n);
    await page.reload({ waitUntil: 'networkidle2' }); await ready(page);
    await page.waitForFunction(() => [...document.querySelectorAll('#strip .sl-thumb img')].every((i) => i.complete && i.naturalWidth > 0), { timeout: 20000 }).catch(() => {});
  }

  const { page } = await newPage({ ctx });
  await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
  await page.evaluate(() => window.__editor.flush());
  await seed(page, 8);
  ok((await deckOf(page)).slides.length === 8, 'seeded a deck of 8 picture slides');
  if (process.env.UI_PART === 'phone' || process.env.UI_PART === 'viewer') { await page.close(); return ctx; }   // development shortcut: run only the later parts

  /* ---------------- top bar ---------------- */
  console.log('  top bar');
  ok(!(await page.$('#btn-import, #btn-statement, #btn-decks, #btn-presenter, #sb-prev, #sb-next, #sb-up, #sb-down, #sb-dup, #sb-del')), 'no standalone Import PDF, Add statement, Decks, Presenter view, Previous/Next, Move or slide-bar buttons are left');
  ok(await page.$eval('.actions', (a) => [...a.children].map((c) => c.id || c.className).join()) === 'theme-toggle,btn-publish,split', 'right side of the bar: theme toggle, Publish, Present split button');
  ok(/UI test deck/.test(await page.$eval('#title-btn', (b) => b.textContent)) && (await page.$eval('#title', (i) => i.hidden)), 'left side: the deck title is a button (the name input is hidden until Rename)');
  await page.click('#title-btn'); await page.waitForSelector('.menu');
  ok((await labels(page)).join('|') === 'Rename|Your decks…|New deck|Import PDF as a new deck…', 'the title opens a menu: Rename, Your decks…, New deck, Import PDF as a new deck');
  ok(await page.$eval('#title-btn', (b) => b.getAttribute('aria-expanded') === 'true' && b.getAttribute('aria-haspopup') === 'menu') && await page.evaluate(() => document.activeElement.textContent === 'Rename'), 'menu has the right ARIA and focuses its first item');
  await SHOT(page, 'topbar-menu-1440', 'light'); await SHOT(page, 'topbar-menu-1440', 'dark');
  await key(page, 'ArrowDown'); ok(await page.evaluate(() => /Your decks/.test(document.activeElement.textContent)), 'ArrowDown moves to the next item');
  await key(page, 'End'); ok(await page.evaluate(() => /Import PDF/.test(document.activeElement.textContent)), 'End jumps to the last item');
  await key(page, 'Home'); await key(page, 'ArrowUp'); ok(await page.evaluate(() => /Import PDF/.test(document.activeElement.textContent)), 'ArrowUp from the first item wraps to the last');
  await key(page, 'Escape'); await sleep(100);
  ok(!(await page.$('.menu')) && await page.evaluate(() => document.activeElement.id === 'title-btn'), 'Esc closes the menu and focus returns to the title button');
  await page.click('#title-btn'); await page.waitForSelector('.menu'); await key(page, 'Enter');   // Rename
  await page.waitForFunction(() => !document.getElementById('title').hidden && document.activeElement.id === 'title');
  await page.keyboard.type('two'); ok((await deckOf(page)).title === 'two' && await page.$eval('#title', (i) => !i.hidden), 'Rename edits the title in place');
  await key(page, 'Escape'); ok((await deckOf(page)).title === 'UI test deck' && await page.$eval('#title', (i) => i.hidden), 'Esc cancels a rename and restores the name');
  await page.click('#btn-present-menu'); await page.waitForSelector('.menu');
  ok((await labels(page)).length === 1 && /^Presenter view/.test((await labels(page))[0]), 'the Present caret opens a menu with Presenter view');
  await SHOT(page, 'present-menu-1440', 'light'); await SHOT(page, 'present-menu-1440', 'dark');
  await key(page, 'Escape');
  ok(await page.$eval('#btn-publish', (b) => b.textContent === 'Publish'), 'Publish says Publish while the deck is not published');
  await page.evaluate(() => { window.__editor.deck.published = { id: 'AAAAAAAAAAAAAAAA', url: 'http://localhost/d/AAAAAAAAAAAAAAAA', at: 1, assets: {} }; window.__editor.select(0); });
  await page.evaluate(() => window.__editor.flush()); await page.reload({ waitUntil: 'networkidle2' }); await ready(page);
  ok(await page.$eval('#btn-publish', (b) => b.textContent === 'Share'), 'Publish becomes Share once the deck is published');
  await page.evaluate(async () => { delete window.__editor.deck.published; await window.__editor.flush(); }); await page.reload({ waitUntil: 'networkidle2' }); await ready(page);

  /* ---------------- leaving Presenter view: the audience window must never get stuck ---------------- */
  console.log('  presenter view lifecycle');
  for (const [label, focusIt] of [['the notes textarea', async () => { await page.focus('#panel textarea'); }], ['the title input', async () => { await page.click('#title-btn'); await page.waitForSelector('.menu'); await key(page, 'Enter'); await page.waitForFunction(() => document.activeElement.id === 'title'); }]]) {
    await focusIt();
    await page.evaluate(() => { window.__marker = 'same-page'; });
    const popupP = new Promise((r) => ctx.once('targetcreated', async (t) => r(await t.page())));
    await page.click('#btn-present-menu'); await page.waitForSelector('.menu'); await pickItem(page, 'Presenter view');
    await page.waitForSelector('.present-root .dk-stage'); const popup = await popupP; await sleep(1200);
    ok(await page.evaluate(() => document.activeElement === document.querySelector('.present-root')) && await page.$eval('#app', (a) => a.hasAttribute('inert')), `presenting with focus in ${label}: the present screen has real focus and the editor underneath is inert`);
    await popup.close(); await sleep(1800);
    ok(await page.$eval('#toast', (t) => t.classList.contains('on') && /Presenter view closed/.test(t.textContent)) && !!(await page.$('.present-root')), 'closing the presenter window keeps the audience view up and says how to leave');
    ok(await page.evaluate(() => document.activeElement === document.querySelector('.present-root')), 'the present screen has focus again');
    await page.keyboard.press('Escape'); await sleep(300); if (await page.$('.present-root')) { await page.keyboard.press('Escape'); await sleep(300); }
    ok(!(await page.$('.present-root')) && await page.evaluate(() => window.__marker === 'same-page') && await page.$eval('#app', (a) => !a.hasAttribute('inert')), 'Escape returns to the editor (same page, no reload, editor usable again)');
    await page.evaluate(() => { if (document.activeElement?.id === 'title') document.activeElement.blur(); });
  }
  await page.click('#btn-present'); await page.waitForSelector('.present-root .dk-exit'); await sleep(500);
  ok(await page.$eval('.dk-exit', (b) => /Exit/.test(b.textContent) && b.getAttribute('aria-label') === 'Exit presentation'), 'the present chrome has a visible Exit button');
  await page.click('.dk-exit'); await sleep(400);
  ok(!(await page.$('.present-root')), 'the Exit button leaves the presentation (mouse)');

  /* ---------------- filmstrip: hover and focus actions ---------------- */
  console.log('  filmstrip actions');
  await page.hover('#strip .sl:nth-child(2) .sl-btn'); await sleep(300);
  const op = (sel) => page.$eval(sel, (e) => getComputedStyle(e).opacity);
  ok(await op('#strip .sl:nth-child(2) .sl-acts') === '1' && await op('#strip .sl:nth-child(3) .sl-acts') === '0', 'hovering a thumbnail shows its Duplicate and Delete buttons (and only its)');
  ok(await page.$eval('#strip .sl:nth-child(2) .sl-acts', (a) => [...a.children].map((b) => b.getAttribute('aria-label') + '|' + b.title).join()) === 'Duplicate slide 2|Duplicate,Delete slide 2|Delete', 'the action buttons have aria-labels and tooltips');
  ok(await page.$eval('#strip .sl:nth-child(2) .sl-grip', (g) => getComputedStyle(g).display !== 'none') && await page.$eval('#strip .sl:nth-child(2)', (l) => l.draggable === true), 'a drag grip shows on hover and the thumbnail is draggable');
  await SHOT(page, 'filmstrip-hover-1440', 'light'); await SHOT(page, 'filmstrip-hover-1440', 'dark');
  await page.click('#strip .sl:nth-child(2) [aria-label="Duplicate slide 2"]'); await sleep(250);
  let d = await deckOf(page);
  ok(d.slides.length === 9 && d.slides[2].title === 'Slide 2' && d.slides[1].id !== d.slides[2].id, 'Duplicate (mouse) copies the slide right after it');
  await page.focus('#strip .sl:nth-child(3) [aria-label="Delete slide 3"]'); await sleep(250);
  ok(await op('#strip .sl:nth-child(3) .sl-acts') === '1', 'the actions are visible while a button inside has keyboard focus');
  await key(page, 'Enter'); await sleep(250);
  ok((await deckOf(page)).slides.length === 8 && await page.$eval('#toast', (t) => t.classList.contains('on') && /Slide deleted/.test(t.textContent)), 'Delete (keyboard) removes the slide and shows a toast');
  await page.click('#toast button'); await sleep(250);
  ok((await deckOf(page)).slides.length === 9, 'Undo brings it back');
  await page.evaluate(() => document.querySelector('#strip .sl:nth-child(3) [aria-label="Delete slide 3"]').click()); await sleep(200);
  ok((await deckOf(page)).slides.length === 8, 'and the copy is deleted again');

  /* ---------------- reorder: drag, auto-scroll, Alt+arrows ---------------- */
  console.log('  reorder');
  await page.evaluate(() => window.__editor.select(0)); await sleep(200);
  const drag = (from, over, y, drop = true) => page.evaluate((from, over, y, drop) => {
    const items = [...document.querySelectorAll('#strip .sl')], dt = new DataTransfer(), r = items[over].getBoundingClientRect();
    items[from].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    items[over].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height * y }));
    if (drop) items[over].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height * y }));
  }, from, over, y, drop);
  await drag(0, 3, 0.8, false); await sleep(120);
  ok(await page.$eval('#strip .sl:nth-child(4)', (l) => l.classList.contains('drop-after')) && await page.$eval('#strip', (l) => l.classList.contains('is-dragging')), 'dragging over the lower half of a thumbnail draws a drop line after it');
  await shot(page, 'U-drag-drop-line-1440');
  const idsBefore = (await deckOf(page)).slides.map((s) => s.id);
  await page.evaluate(() => { const items = [...document.querySelectorAll('#strip .sl')], dt = new DataTransfer(), r = items[3].getBoundingClientRect(); items[3].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 5, clientY: r.top + r.height * 0.8 })); });
  d = await deckOf(page);
  ok(d.slides[3].id === idsBefore[0] && d.slides[0].id === idsBefore[1] && !(await page.$('#strip .drop-after, #strip .drop-before')), 'dropping after slide 4 moves slide 1 to position 4 and clears the drop line');
  await page.evaluate(() => window.__editor.move(3, 0));
  // auto-scroll: hold a dragged slide near the bottom edge of the filmstrip
  await page.evaluate(() => { const s = document.querySelector('.strip'); s.style.maxHeight = '420px'; s.scrollTop = 0; });
  await page.evaluate(() => {
    const items = [...document.querySelectorAll('#strip .sl')], dt = new DataTransfer(), box = document.querySelector('.strip').getBoundingClientRect();
    items[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    window.__hold = setInterval(() => items[1].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: box.left + 40, clientY: box.bottom - 10 })), 60);
  });
  await sleep(700);
  const scrolled = await page.$eval('.strip', (s) => s.scrollTop);
  await page.evaluate(() => { clearInterval(window.__hold); document.querySelector('#strip .sl').dispatchEvent(new DragEvent('dragend', { bubbles: true })); document.querySelector('.strip').style.maxHeight = ''; });
  ok(scrolled > 60, `holding a dragged slide at the edge scrolls the filmstrip (${scrolled}px)`);
  await page.evaluate(() => { document.querySelector('.strip').scrollTop = 0; window.__editor.select(2); }); await sleep(150);
  d = await deckOf(page); const ids0 = d.slides.map((s) => s.id);
  await page.focus('#strip .sl:nth-child(3) .sl-btn');
  await key(page, 'ArrowDown', ['Alt']); await sleep(200);
  d = await deckOf(page);
  ok(d.slides[3].id === ids0[2] && d.slides[2].id === ids0[3], 'Alt+ArrowDown moves the selected slide one place later');
  ok(await page.$eval('#announce', (a) => a.textContent) === 'Slide 3 moved to position 4', 'and it is announced: "Slide 3 moved to position 4"');
  ok(await page.evaluate(() => document.activeElement.closest('.sl') === document.querySelector('#strip .sl:nth-child(4)')), 'keyboard focus stays on the moved slide');
  await key(page, 'ArrowUp', ['Alt']); await sleep(200);
  ok((await deckOf(page)).slides[2].id === ids0[2] && await page.$eval('#announce', (a) => a.textContent) === 'Slide 4 moved to position 3', 'Alt+ArrowUp moves it back: "Slide 4 moved to position 3"');
  await page.evaluate(() => window.__editor.select(0)); await page.focus('#strip .sl:nth-child(1) .sl-btn'); await key(page, 'ArrowUp', ['Alt']); await sleep(100);
  ok((await deckOf(page)).slides[0].id === ids0[0], 'Alt+ArrowUp on the first slide does nothing');
  // plain arrows and PageUp/PageDown change slides when focus is not in a field
  await page.evaluate(() => { document.activeElement.blur(); window.__editor.select(2); }); await sleep(100);
  const selIdx = () => page.$$eval('#strip .sl', (a) => a.findIndex((l) => l.getAttribute('aria-current') === 'true'));
  await key(page, 'ArrowRight'); ok(await selIdx() === 3, 'ArrowRight selects the next slide (no Next button needed)');
  await key(page, 'PageUp'); ok(await selIdx() === 2, 'PageUp selects the previous slide');
  await key(page, 'ArrowLeft'); await key(page, 'PageDown'); ok(await selIdx() === 2, 'ArrowLeft then PageDown come back');
  await page.focus('#panel textarea'); await key(page, 'ArrowRight'); ok(await selIdx() === 2, 'arrow keys inside a text field do not change the slide');
  await page.evaluate(() => document.activeElement.blur());

  /* ---------------- "+" between slides, at the end, and Import here ---------------- */
  console.log('  add menus');
  await page.hover('#strip .sl:nth-child(3) .ins'); await sleep(250);
  ok(await op('#strip .sl:nth-child(3) .ins') === '1' && (await page.$eval('#strip .sl:nth-child(3) .ins', (b) => b.getAttribute('aria-label'))) === 'Add a slide before slide 3', 'a small + appears between slides on hover (with a label)');
  await page.click('#strip .sl:nth-child(3) .ins'); await page.waitForSelector('.menu');
  ok((await labels(page)).join('|') === 'Statement slide|Import PDF pages here|Duplicate this slide', 'the + menu offers Statement slide, Import PDF pages here, Duplicate this slide');
  await SHOT(page, 'add-menu-1440', 'light'); await SHOT(page, 'add-menu-1440', 'dark');
  await pickItem(page, 'Statement slide'); await sleep(250);
  d = await deckOf(page);
  ok(d.slides.length === 9 && d.slides[2].type === 'statement' && d.slides[1].type === 'image' && d.slides[3].type === 'image', 'a statement slide is inserted at that position (between slides 2 and 3)');
  const lastBefore = d.slides.length;
  await page.focus('#strip .sl-addbtn'); await key(page, 'Enter'); await page.waitForSelector('.menu');
  await key(page, 'ArrowDown'); await key(page, 'ArrowDown'); ok(await page.evaluate(() => /Duplicate this slide/.test(document.activeElement.textContent)), 'the end "+" menu is keyboard navigable (arrows)');
  await key(page, 'Escape'); await sleep(100);
  ok(await page.evaluate(() => document.activeElement.classList.contains('sl-addbtn')) && !(await page.$('.menu')), 'Esc closes it and focus returns to the + tile');
  await page.click('#strip .sl-addbtn'); await page.waitForSelector('.menu'); await pickItem(page, 'Statement slide'); await sleep(250);
  d = await deckOf(page);
  ok(d.slides.length === lastBefore + 1 && d.slides.at(-1).type === 'statement', 'the + tile at the end of the strip adds a statement slide at the end');
  await page.evaluate(() => window.__editor.select(0));
  await page.click('#strip .sl-addbtn'); await page.waitForSelector('.menu'); await pickItem(page, 'Duplicate this slide'); await sleep(250);
  d = await deckOf(page);
  ok(d.slides.length === lastBefore + 2 && d.slides.at(-1).type === 'statement' && d.slides.at(-2).type === 'statement', '"Duplicate this slide" in the end menu copies the last slide');
  await page.evaluate(() => { const s = window.__editor.deck.slides; s.splice(-2, 2); s.splice(2, 1); window.__editor.select(0); });
  // Import PDF pages here: reuse the import pipeline, pages land at the chosen position
  await page.evaluate(() => window.__editor.flush());
  const before = (await deckOf(page)).slides.map((s) => s.id);
  await page.evaluate(() => document.querySelector('#strip .sl:nth-child(3) .ins').click()); await page.waitForSelector('.menu');
  const [chooser] = await Promise.all([page.waitForFileChooser(), pickItem(page, 'Import PDF pages here')]);
  await chooser.accept([resolve(root, 'out/minimal.pdf')]);
  await page.waitForFunction((n) => !document.getElementById('dlg-import').open && window.__editor.deck.slides.length >= n + 3, { timeout: 120000 }, before.length);
  await sleep(400);
  d = await deckOf(page);
  ok(d.slides.length === before.length + 3 && d.slides[0].id === before[0] && d.slides[1].id === before[1] && d.slides[5].id === before[2] && d.slides.slice(2, 5).every((s) => s.type === 'image' && !before.includes(s.id)), 'Import PDF pages here puts the three imported pages at position 3 and keeps the rest in order');
  await page.evaluate(() => { const d = window.__editor.deck; d.slides.splice(2, 3); window.__editor.select(0); });
  await page.evaluate(() => window.__editor.flush());

  /* ---------------- the resizable pane ---------------- */
  console.log('  resizable pane');
  const pw = () => page.$eval('#panel', (p) => Math.round(p.getBoundingClientRect().width));
  const sep = (a) => page.$eval('#resizer', (r, a) => r.getAttribute(a), a);
  ok(await sep('role') === 'separator' && await sep('aria-orientation') === 'vertical' && await sep('aria-valuenow') === '310' && await sep('aria-valuemin') === '280' && await sep('aria-valuemax') === '640' && await page.$eval('#resizer', (r) => r.tabIndex === 0), 'the pane handle is a focusable vertical separator with value, min and max (310, 280, 640 at 1440)');
  ok(Math.abs(await pw() - 310) <= 1, 'default pane width is 310 px');
  const stageW0 = await page.$eval('#stage', (s) => s.getBoundingClientRect().width);
  const hb = await page.$eval('#resizer', (r) => { const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
  await page.mouse.move(hb.x, hb.y); await page.mouse.down(); await page.mouse.move(hb.x - 60, hb.y, { steps: 4 }); await page.mouse.move(hb.x - 130, hb.y, { steps: 4 }); await page.mouse.up(); await sleep(300);
  const w1 = await pw();
  ok(Math.abs(w1 - 440) <= 8 && await sep('aria-valuenow') === String(w1), `dragging the handle left widens the pane (${w1}px) and updates aria-valuenow`);
  ok(await page.$eval('#stage', (s) => s.getBoundingClientRect().width) < stageW0, 'the stage reflows narrower');
  ok(await page.evaluate(() => localStorage.getItem('decks:pane')) === String(w1), 'the width is remembered in localStorage');
  await SHOT(page, 'pane-resized-1440', 'light'); await SHOT(page, 'pane-resized-1440', 'dark');
  await page.focus('#resizer');
  await key(page, 'ArrowLeft'); await sleep(200); ok(await pw() === w1 + 16, 'ArrowLeft widens by 16 px');
  await key(page, 'ArrowRight'); await key(page, 'ArrowRight'); await sleep(200); ok(await pw() === w1 - 16, 'ArrowRight narrows by 16 px');
  await key(page, 'Home'); await sleep(200); ok(await pw() === 280, 'Home goes to the minimum (280)');
  await key(page, 'ArrowRight'); await sleep(200); ok(await pw() === 280, 'it cannot go below 280');
  await key(page, 'End'); await sleep(200); ok(await pw() === 640, 'End goes to the maximum (640)');
  await key(page, 'ArrowLeft'); await sleep(200); ok(await pw() === 640, 'and it stops at the maximum');
  ok(await page.evaluate(() => document.querySelector('.panel').scrollWidth <= document.querySelector('.panel').clientWidth), 'nothing in the panel overflows at the wider size');
  await page.evaluate(() => { document.activeElement.blur(); }); await page.focus('#resizer'); await key(page, 'Home'); for (let i = 0; i < 12; i++) await key(page, 'ArrowLeft');
  await sleep(200); const saved = await pw();
  await page.reload({ waitUntil: 'networkidle2' }); await ready(page);
  ok(await pw() === saved && saved === 280 + 12 * 16 && await sep('aria-valuenow') === String(saved), `the width survives a reload (${saved}px)`);
  await page.setViewport({ width: 1100, height: 800 }); await sleep(300);
  ok(await sep('aria-valuemax') === '550' && await pw() <= 550, 'the maximum is half the window when that is under 640 (550 at 1100 px)');
  await page.setViewport({ width: 1000, height: 800 }); await sleep(300);
  ok(await page.$eval('#resizer', (r) => getComputedStyle(r).display === 'none') && Math.abs(await pw() - 310) <= 1, 'below 1024 px there is no handle and the pane is its normal width');
  await page.setViewport({ width: 1440, height: 900 }); await sleep(300);
  await page.$eval('#resizer', (r) => r.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  await sleep(250); ok(await pw() === 310 && await page.evaluate(() => localStorage.getItem('decks:pane')) === null, 'double-click resets to 310 px and forgets the saved width');

  /* ---------------- transition picker and length ---------------- */
  console.log('  transition picker');
  await page.evaluate(() => window.__editor.select(2)); await sleep(200);
  ok(await page.$eval('.fxs-name', (n) => n.textContent) === 'Fade', 'the picker summary shows the current effect');
  await page.click('.fxp .fxrow button'); await sleep(150);
  const tiles = await page.$$eval('.fxt', (a) => a.map((b) => b.dataset.effect));
  ok(tiles.length === 30 && new Set(tiles).size === 30, 'the picker has 30 tiles: 12 simple, 3D and shapes, plus the 18 Reveal effects');
  ok((await page.$$eval('.fxg h3, .fxg h4', (a) => a.map((h) => h.textContent))).join() === 'Simple,3D,Shapes,Cinematic,Elemental,Shinobi,Paper', 'grouped: Simple, 3D, Shapes, Cinematic (Elemental, Shinobi, Paper)');
  ok((await page.$$eval('.fxg', (g) => g[0].querySelectorAll('.fxt').length + ',' + g[1].querySelectorAll('.fxt').length + ',' + g[2].querySelectorAll('.fxt').length + ',' + g[3].querySelectorAll('.fxt').length)) === '7,2,3,18', 'with 7, 2, 3 and 18 tiles');
  await page.focus('.fxt[aria-checked=true]');
  await key(page, 'ArrowRight'); ok(await page.evaluate(() => document.activeElement.dataset.effect) === 'push', 'ArrowRight moves focus to the next tile (Fade to Push)');
  await key(page, 'ArrowLeft'); await key(page, 'ArrowDown'); ok(await page.evaluate(() => document.activeElement.dataset.effect) !== 'fade', 'ArrowDown moves by a row');
  await key(page, 'End'); ok(await page.evaluate(() => document.activeElement.dataset.effect) === 'draw', 'End goes to the last tile');
  await key(page, 'Home'); ok(await page.evaluate(() => document.activeElement.dataset.effect) === 'none', 'Home goes to the first tile');
  await page.hover('.fxt[data-effect=push]'); await sleep(500);
  ok(await page.$eval('.fxt[data-effect=push] .tph', (h) => h.querySelectorAll('.dk-xl').length === 2), 'hovering a tile plays a tiny preview with the real effect on two small slides');
  await page.hover('#panel h2'); await sleep(200);
  ok(!(await page.$('.tph')), 'and it stops when the pointer leaves');
  await page.focus('.fxt[data-effect=wipe]'); await sleep(450);
  ok(await page.$('.fxt[data-effect=wipe] .tph') !== null, 'focusing a tile plays the preview too (keyboard)');
  await key(page, 'Enter'); await sleep(200);
  ok(await page.$$eval('.fxdir .dirb', (b) => b.map((x) => x.dataset.dir).join()) === 'l,r,u,d' && (await deckOf(page)).slides[2].transition.effect === 'wipe' && (await deckOf(page)).slides[2].transition.direction === 'l', 'Enter picks Wipe and a direction control (Left, Right, Up, Down) appears');
  await page.click('.fxdir .dirb[data-dir=u]'); await sleep(100);
  ok((await deckOf(page)).slides[2].transition.direction === 'u' && await page.$eval('.fxdir .dirb[data-dir=u]', (b) => b.getAttribute('aria-pressed') === 'true'), 'choosing Up sets the direction');
  await page.click('.fxt[data-effect=iris]'); ok(await page.$eval('.fxdir', (d) => d.hidden) && !('direction' in (await deckOf(page)).slides[2].transition), 'an effect without a direction hides the control and stores none');
  await page.click('.fxt[data-effect=flip]'); ok(await page.$$eval('.fxdir .dirb', (b) => b.map((x) => x.dataset.dir).join()) === 'h,v', 'Flip offers Horizontal and Vertical');
  await page.click('.fxt[data-effect=cube]'); ok(await page.$$eval('.fxdir .dirb', (b) => b.map((x) => x.dataset.dir).join()) === 'l,r', 'Cube offers Left and Right');
  await page.type('.fxq', 'pix'); await sleep(100);
  ok(await page.$$eval('.fxt:not([hidden])', (a) => a.map((b) => b.dataset.effect).join()) === 'pixel', 'searching "pix" leaves only Pixel dissolve');
  await page.$eval('.fxq', (i) => { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.click('.fxt[data-effect=push]'); await sleep(100);
  await SHOT(page, 'transition-picker-1440', 'light'); await SHOT(page, 'transition-picker-1440', 'dark');
  // length
  await page.focus('#tr-len'); await key(page, 'End'); await sleep(100);
  ok((await deckOf(page)).slides[2].transition.duration === 10000 && await page.$eval('.dur', (o) => o.textContent) === '10.0 s', 'the length slider reaches 10 s, with a numeric readout');
  await key(page, 'Home'); ok((await deckOf(page)).slides[2].transition.duration === 200 && await page.$eval('.dur', (o) => o.textContent) === '0.2 s', 'and goes down to 0.2 s');
  const run = []; for (let i = 0; i < 12; i++) { await key(page, 'ArrowRight'); run.push((await deckOf(page)).slides[2].transition.duration); }
  ok(run[0] === 300 && run[8] === 1200 && run.every((v, i) => !i || v > run[i - 1]) && run[7] - run[6] === 100 && run[11] - run[10] === 200, `steps are finer at the short end (${run.join(', ')})`);
  await page.focus('#tr-len'); await key(page, 'End'); await key(page, 'ArrowLeft'); ok((await deckOf(page)).slides[2].transition.duration === 9500, 'and 0.5 s apart at the long end (9.5 s)');
  await page.evaluate(() => { window.__editor.select(0); }); await sleep(100);
  ok(await page.$eval('.fxrow button', (b) => b.disabled) && await page.$eval('#tr-len', (r) => r.disabled), 'the first slide has no transition controls to change (disabled)');
  await page.evaluate(() => window.__editor.select(2));
  await page.evaluate(() => { const t = window.__editor.deck.slides[2].transition; t.effect = 'fade'; t.duration = 1000; delete t.direction; window.__editor.select(2); });

  /* ---------------- step kinds in the editor ---------------- */
  console.log('  step kinds in the editor');
  await page.evaluate(() => window.__editor.select(1)); await sleep(150);
  await page.click('#panel .sec .row .btn:nth-child(2)'); await sleep(200);   // Add step
  ok(await page.$$eval('#steps .step.sel .kind', (b) => b.map((x) => x.dataset.kind).join()) === 'zoom,spotlight,highlight,circle,arrow,blur,reveal,magnify', 'a selected step offers a compact picker of eight kinds, each with icon and label');
  ok(await page.$$eval('#steps .step.sel .kind', (b) => b.every((x) => x.querySelector('svg') && x.querySelector('.kl').textContent && x.title)), 'every kind has an icon, a label and a tooltip');
  await SHOT(page, 'step-kinds-1440', 'light'); await SHOT(page, 'step-kinds-1440', 'dark');
  await page.hover('#steps .kind[data-kind=circle]'); await sleep(700);
  ok(await page.$('#edfs .dk-svg path') !== null, 'hovering Circle previews it on the slide');
  await page.click('#steps .kind[data-kind=reveal]');
  await page.waitForSelector('#edfs .dk-cover.on', { timeout: 4000 }); ok(true, 'Reveal previews as a cover on the box');
  await page.waitForFunction(() => { const c = document.querySelector('#edfs .dk-cover'); return c && !c.classList.contains('on'); }, { timeout: 4000 }); ok(true, 'that then uncovers');
  for (const k of ['spotlight', 'highlight', 'circle', 'arrow', 'blur', 'reveal', 'magnify', 'zoom']) { await page.click(`#steps .kind[data-kind=${k}]`); ok((await deckOf(page)).slides[1].steps[0].kind === k, `picking ${k} sets the step`); }
  await page.evaluate(() => { window.__editor.deck.slides[1].steps.push({ kind: 'sparkle', rect: { x: .1, y: .1, w: .2, h: .2 } }); window.__editor.select(1); }); await sleep(150);
  ok(await page.$eval('#steps .step.unknown', (s) => /Unsupported step/.test(s.textContent)) && await page.$$eval('#ov .stepbox', (b) => b.length) === 1, 'a step kind from a newer version is listed as unsupported (kept) and not drawn');
  await page.evaluate(() => { window.__editor.deck.slides[1].steps.length = 0; window.__editor.select(1); });

  /* ---------------- focus kinds while presenting ---------------- */
  console.log('  focus kinds: present mode');
  const prepare = async (idx) => {
    await page.evaluate((R, idx) => {
      const d = window.__editor.deck, s = d.slides[idx];
      s.steps = [{ kind: 'highlight', rect: R.highlight }, { kind: 'circle', rect: R.circle }, { kind: 'arrow', rect: R.arrow, label: 'Look here' }, { kind: 'blur', rect: R.blur }, { kind: 'reveal', rect: R.reveal }, { kind: 'magnify', rect: R.magnify }];
      d.slides[idx + 1].steps = [{ kind: 'reveal', rect: R.reveal }];
    }, R, idx);
    await page.evaluate(() => window.__editor.flush());
  };
  await prepare(1);
  const play = async (page2, theme, full) => {
    await page2.evaluate(() => window.__editor.select(1));
    await page2.click('#btn-present'); await page2.waitForSelector('.present-root .dk-stage'); await page2.waitForFunction(() => window.__player && window.__player.state().n > 0 && window.__player.state().busy === false);
    await sleep(900);
    const q = (sel, fn, ...a) => page2.$eval(sel, fn, ...a).catch(() => null);
    const cls = (sel) => q(sel, (e) => e.classList.contains('on'));
    if (full) {
      ok(await st(page2).then((s) => s.i === 1 && s.s === 0 && s.max === 7), 'the slide has 6 steps (7 states: whole, six steps, whole again)');
      ok(await cls('.dk-cover') === true && await q('.dk-cover', (e) => getComputedStyle(e).opacity > 0.9 && getComputedStyle(e).clipPath !== 'inset(0px 0px 0px 100%)'), 'reveal: the area is already covered when the slide appears');
      ok(await page2.$$eval('.dk-fs .on', (a) => a.length) === 1, 'at the start only the cover is on screen (no marker, circle, arrow, blur or lens)');
    }
    await shot(page2, `U-kind-start-${theme}`);
    const names = ['highlight', 'circle', 'arrow', 'blur', 'reveal', 'magnify'];
    for (let n = 1; n <= 6; n++) {
      await page2.keyboard.press('ArrowRight'); await page2.waitForFunction((n) => window.__player.state().s === n, {}, n);
      await sleep(330); await shot(page2, `U-kind-${names[n - 1]}-mid-${theme}`);
      await sleep(1500);
      if (full) {
        if (n === 1) ok(await cls('.dk-hl') === true && await q('.dk-hl-m', (e) => getComputedStyle(e).mixBlendMode === 'multiply' && getComputedStyle(e).clipPath === 'inset(0px)') && await q('.dk-hl-n', (e) => +getComputedStyle(e).opacity > 0), 'highlight: a marker swipe over the box (multiply on light slides, plus a plain tint so it shows on dark ones), no dimming');
        if (n === 1) ok(!(await page2.$eval('.dk-spot', (e) => e.classList.contains('on'))), 'highlight does not dim the slide');
        if (n === 2) ok(await page2.$eval('.dk-svg:not(.dk-arrow)', (e) => e.classList.contains('on')) && await page2.$$eval('.dk-svg:not(.dk-arrow) path', (p) => p.length === 2 && getComputedStyle(p[1]).strokeDashoffset === '0px' && /^M/.test(p[1].getAttribute('d')) && p[1].getAttribute('pathLength') === '1'), 'circle: a hand-drawn SVG ellipse has drawn itself (stroke-dashoffset reached 0)');
        if (n === 2) ok(await cls('.dk-hl') === false, 'the previous marker went away');
        if (n === 3) ok(await page2.$eval('.dk-arrow', (e) => e.classList.contains('on')) && await page2.$$eval('.dk-arrow path', (p) => p.length === 2 && /Q/.test(p[0].getAttribute('d'))) && await q('.dk-cap', (e) => e.classList.contains('tail') && e.classList.contains('on') && e.textContent === 'Look here' && parseFloat(e.style.left) > 0 && e.style.left !== '50%'), 'arrow: a curved arrow points at the box and the caption sits at its tail');
        if (n === 3) { const t = await page2.evaluate(() => { const c = document.querySelector('.dk-cap').getBoundingClientRect(), s = document.querySelector('.dk-stage').getBoundingClientRect(), p = document.querySelector('.dk-arrow .dk-shaft'), a = p.getAttribute('d').match(/^M([\d.]+) ([\d.]+)/); return { dx: Math.abs((c.x + c.width / 2 - s.x) / s.width - a[1] / 1600), dy: Math.abs((c.y + c.height / 2 - s.y) / s.height - a[2] / 900) }; }); ok(t.dx < 0.02 && t.dy < 0.02, `the caption is centred on the arrow's tail (off by ${(t.dx * 100).toFixed(1)}%, ${(t.dy * 100).toFixed(1)}%)`); }
        if (n === 4) ok(await cls('.dk-blur') === true && await q('.dk-blur', (e) => /blur\([1-9]/.test(getComputedStyle(e).backdropFilter) && /evenodd/.test(e.style.clipPath)), 'blur: everything except the box is blurred (backdrop blur with a sharp cut-out)');
        if (n === 5) ok(await cls('.dk-cover') === false && await q('.dk-cover', (e) => getComputedStyle(e).opacity === '0'), 'reveal: the cover uncovers on its own step');
        if (n === 6) ok(await cls('.dk-lens') === true && await q('.dk-lens', (e) => { const r = e.getBoundingClientRect(); return Math.abs(r.width - r.height) < 1 && getComputedStyle(e).borderRadius === '50%' && /rgba?\(255, 255, 255/.test(getComputedStyle(e).boxShadow); }) && await q('.dk-lensin img', (e) => new DOMMatrix(getComputedStyle(e.parentElement).transform).a === 1.8), 'magnify: a round lens with a rim and shadow shows the box at 1.8x');
      }
      await shot(page2, `U-kind-${names[n - 1]}-after-${theme}`);
    }
    await page2.keyboard.press('ArrowRight'); await page2.waitForFunction(() => window.__player.state().s === 7); await sleep(1500);
    if (full) {
      ok(await page2.$$eval('.dk-fs .on', (a) => a.length) === 0, 'after the last step the whole slide is back with nothing left on it (the revealed area stays uncovered)');
      await page2.keyboard.press('ArrowLeft'); await page2.waitForFunction(() => window.__player.state().s === 6); await page2.keyboard.press('ArrowLeft'); await page2.waitForFunction(() => window.__player.state().s === 5); await sleep(300);
      ok(await cls('.dk-cover') === false, 'going back one step keeps it uncovered');
      await page2.keyboard.press('ArrowLeft'); await page2.waitForFunction(() => window.__player.state().s === 4); await sleep(1200);
      ok(await cls('.dk-cover') === true, 'going back before its step covers it again');
    }
  };
  await play(page, 'dark', true);
  await page.keyboard.press('Escape'); await sleep(400);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light')); await play(page, 'light', false);

  // a reveal on the next slide is covered from the moment it appears (transition snapshot included) and the presenter view shows it
  await page.evaluate(() => window.__player.cmd('goto', 2)); await page.waitForFunction(() => window.__player.state().i === 2 && window.__player.state().busy === false, { timeout: 20000 }); await sleep(900);
  ok(await page.$eval('.dk-cover', (e) => e.classList.contains('on') && getComputedStyle(e).opacity > 0.9), 'a reveal step on the next slide is covered as soon as the slide arrives');
  await page.evaluate(() => window.__player.cmd('goto', 1)); await page.waitForFunction(() => window.__player.state().i === 1 && window.__player.state().busy === false, { timeout: 20000 }); await sleep(600);
  await page.evaluate(() => window.__player.cmd('next')); await sleep(900);
  const did = (await deckOf(page)).id;
  const pv = await newPage({ ctx, viewport: { width: 1180, height: 720 } });
  await pv.page.goto(`${URL0}/presenter?deck=${encodeURIComponent(did)}`, { waitUntil: 'networkidle2' }); await sleep(1800);
  ok(await pv.page.$eval('#pv-fs .dk-hl.on', () => true).catch(() => false), 'presenter view: the current picture shows the active highlight');
  ok(await pv.page.$eval('#pv-nfs .dk-cover.on', (e) => getComputedStyle(e).opacity > 0.9).catch(() => false), 'presenter view: the "up next" picture already shows the next slide\'s covered area');
  await SHOT(pv.page, 'presenter-kinds-1440', 'light'); await SHOT(pv.page, 'presenter-kinds-1440', 'dark');
  await pv.page.close();
  await page.keyboard.press('Escape'); await sleep(400);

  // steps on a statement slide
  await page.evaluate(() => { const d = window.__editor.deck; d.slides.push({ id: 'stmtkinds', type: 'statement', lines: ['First *line*', 'Second line'], align: 'left', size: 'l', transition: { effect: 'fade', duration: 600 }, steps: [{ kind: 'blur', rect: { x: .08, y: .25, w: .6, h: .25 } }, { kind: 'magnify', rect: { x: .08, y: .25, w: .4, h: .2 } }], notes: '' }); window.__editor.select(d.slides.length - 1); });
  await page.click('#btn-present'); await page.waitForSelector('.present-root .dk-stage'); await sleep(1500);
  ok(await st(page).then((s) => s.i === s.n - 1 && s.s === 1 && s.max === 4), 'a statement slide with 2 lines and 2 steps has 4 advances');
  await page.keyboard.press('ArrowRight'); await sleep(900); await page.keyboard.press('ArrowRight'); await sleep(1200);
  ok(await st(page).then((s) => s.s === 3) && await page.$eval('.dk-blur', (e) => e.classList.contains('on')) && await page.$$eval('.present-root .dk-ln.on', (l) => l.length === 2), 'after its lines, a blur step plays on the statement slide');
  await page.keyboard.press('ArrowRight'); await sleep(1200);
  ok(await page.$eval('.dk-lens', (e) => e.classList.contains('on')) && await page.$eval('.dk-lensin', (e) => !!e.querySelector('.dk-st') && e.querySelectorAll('.dk-ln.on').length === 2), 'and a magnify lens shows the finished statement larger');
  await shot(page, 'U-kind-statement-magnify');
  await page.keyboard.press('Escape'); await sleep(400);
  await page.evaluate(() => { const d = window.__editor.deck; d.slides.pop(); window.__editor.select(0); }); await page.evaluate(() => window.__editor.flush());

  /* ---------------- the ten new transitions ---------------- */
  console.log('  transitions');
  const runFx = async (pg, effect, direction, check, duration = 1800) => {
    await pg.evaluate((effect, direction, duration) => { const d = window.__editor.deck; for (const s of d.slides) s.steps = []; const t = d.slides[3].transition; t.effect = effect; t.duration = duration; if (direction) t.direction = direction; else delete t.direction; window.__editor.select(2); }, effect, direction, duration);
    await pg.click('#btn-present'); await pg.waitForSelector('.present-root .dk-stage'); await pg.waitForFunction(() => window.__player && window.__player.state().n > 0 && window.__player.state().busy === false); await sleep(500);
    await pg.evaluate(() => { window.__decksRelease = undefined; window.__decksHold = 0.5; });
    await pg.keyboard.press('ArrowRight');
    await pg.waitForFunction(() => typeof window.__decksRelease === 'function', { timeout: 20000 }); await sleep(250);
    const res = await check();
    await pg.evaluate(() => { window.__decksHold = undefined; window.__decksRelease?.(); });
    await pg.waitForFunction(() => window.__player.state().i === 3 && window.__player.state().busy === false, { timeout: 30000 });
    await pg.keyboard.press('Escape'); await sleep(300);
    return res;
  };
  const xl = (pg) => pg.$$eval('.dk-fx .dk-xl', (a) => a.map((e) => ({ t: getComputedStyle(e).transform, c: e.style.clipPath, o: getComputedStyle(e).opacity, f: e.style.filter })));
  const tx = (m) => { const n = (String(m).replace(/^[a-z0-9]+\(/, '').match(/-?[\d.]+(e-?\d+)?/g) || []).map(Number); return /^matrix3d/.test(m) ? { a: n[0], x: n[12], y: n[13] } : /^matrix\(/.test(m) ? { a: n[0], x: n[4], y: n[5] } : { a: 1, x: 0, y: 0 }; };
  const checks = {
    push: ['l', async () => { const [a, b] = await xl(page); return tx(a.t).x < -50 && tx(b.t).x > 50 && Math.abs(tx(a.t).y) < 1; }, 'old slide leaves left while the new one pushes in from the right'],
    slideover: ['r', async () => { const [a, b] = await xl(page); return tx(b.t).x < -50 && /brightness/.test(a.f); }, 'the new slide slides over the (dimming) old one'],
    wipe: ['d', async () => { const [, b] = await xl(page); return /^inset\(0(px)? 0(px)? 50/.test(b.c) || /inset\(0px 0px 50/.test(b.c); }, 'a wipe edge is halfway across (clip-path inset)'],
    zoomin: [null, async () => { const [a, b] = await xl(page); return tx(a.t).a > 1.1 && +a.o < 0.9 && tx(b.t).a < 1 && +b.o > 0; }, 'the old slide zooms toward you and fades while the new one settles in'],
    zoomout: [null, async () => { const [a, b] = await xl(page); return tx(a.t).a < 0.95 && tx(b.t).a > 1.1; }, 'the old slide recedes while the new one shrinks into place'],
    flip: ['h', async () => await page.$eval('.dk-fx .dk-3d', (r) => [...r.children].every((c) => /matrix3d/.test(getComputedStyle(c).transform))) && await page.$eval('.dk-fx .dk-persp', () => true), 'two faces turn in 3D under a perspective'],
    cube: ['l', async () => await page.$eval('.dk-fx .dk-3d', (r) => /matrix3d/.test(getComputedStyle(r).transform) && r.children.length === 2), 'the two slides sit on faces of a rotating cube'],
    iris: [null, async () => { const [, b] = await xl(page); return /circle\(3\d/.test(b.c); }, 'a circle has opened halfway from the centre'],
    blinds: ['h', async () => { const [, b] = await xl(page); return /^path\(/.test(b.c) && (b.c.match(/M/g) || []).length === 8; }, 'eight stripes are half open (clip-path path)'],
    pixel: [null, async () => await page.$eval('.dk-fx canvas', (c) => c.width === 960 && c.height === 540 && (() => { const x = c.getContext('2d'); let jumps = 0, n = 0; for (let r = 0; r < 22; r++) for (let k = 0; k < 39; k++) { const a = x.getImageData(k * 24 + 12, r * 24 + 12, 1, 1).data, b = x.getImageData((k + 1) * 24 + 12, r * 24 + 12, 1, 1).data; n++; if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) > 45) jumps++; } return jumps / n > 0.18; })()), 'a field of squares has switched over (about half the neighbouring squares show different pictures)'],
  };
  // slides 3 -> 4 in this deck are plain pictures (the earlier statement transitions are not involved)
  for (const [name, [dir, fn, what]] of Object.entries(checks)) ok(await runFx(page, name, dir, fn), `${name}: ${what}`);
  ok(await runFx(page, 'push', 'u', async () => { const [a, b] = await xl(page); return tx(a.t).y < -50 && tx(b.t).y > 50; }) && await runFx(page, 'push', 'd', async () => { const [a, b] = await xl(page); return tx(a.t).y > 50 && tx(b.t).y < -50; }) && await runFx(page, 'push', 'r', async () => { const [a, b] = await xl(page); return tx(a.t).x > 50 && tx(b.t).x < -50; }), 'push: the direction (up, down, right) changes where the slides travel');
  ok(await runFx(page, 'wipe', 'l', async () => { const [, b] = await xl(page); return /inset\(0(px)? 0(px)? 0(px)? 5/.test(b.c); }) && await runFx(page, 'wipe', 'r', async () => { const [, b] = await xl(page); return /inset\(0(px)? 5\d(\.\d+)?%? 0(px)? 0/.test(b.c); }), 'wipe: left and right start from opposite edges');
  ok(await runFx(page, 'cube', 'r', async () => await page.$eval('.dk-fx .dk-3d', (r) => new DOMMatrix(getComputedStyle(r).transform).m13 < -0.3)) && await runFx(page, 'cube', 'l', async () => await page.$eval('.dk-fx .dk-3d', (r) => new DOMMatrix(getComputedStyle(r).transform).m13 > 0.3)), 'cube: left and right rotate opposite ways');
  await runFx(page, 'cube', 'l', async () => { await shot(page, 'U-transition-cube-mid'); return true; });
  await runFx(page, 'blinds', 'v', async () => { await shot(page, 'U-transition-blinds-mid'); return true; });
  // long durations are honoured: a plain fade can be 3 s (it was capped at 0.7 s), and 10 s is allowed
  await page.evaluate(() => { const t = window.__editor.deck.slides[3].transition; t.effect = 'fade'; t.duration = 3000; delete t.direction; window.__editor.select(2); });
  await page.click('#btn-present'); await page.waitForSelector('.present-root .dk-stage'); await page.waitForFunction(() => window.__player.state().busy === false); await sleep(400);
  const t0 = Date.now(); await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.dk-fx > *'), { timeout: 5000 }); await sleep(2200);
  const stillFading = await page.evaluate(() => !!document.querySelector('.dk-fx > *'));
  await page.waitForFunction(() => !document.querySelector('.dk-fx > *'), { timeout: 8000 }); const took = Date.now() - t0;
  ok(stillFading && took > 2700 && took < 5200, `a 3 s fade really takes about 3 s (still on screen after 2.2 s; done after ${took} ms)`);
  await page.keyboard.press('Escape'); await sleep(300);
  await page.evaluate(() => { const t = window.__editor.deck.slides[3].transition; t.effect = 'push'; t.duration = 10000; t.direction = 'l'; window.__editor.select(2); });
  await page.click('#btn-present'); await page.waitForSelector('.present-root .dk-stage'); await page.waitForFunction(() => window.__player.state().busy === false); await sleep(400);
  await page.keyboard.press('ArrowRight'); await sleep(5200);
  const half = await page.evaluate(() => { const e = document.querySelector('.dk-fx .dk-xl'); return e ? new DOMMatrix(getComputedStyle(e).transform).m41 : null; });
  ok(half !== null && half < -200, `a 10 s transition is still travelling after 5 s (the old slide is ${Math.round(half)} px along); skipping with a key ends it`);
  await page.keyboard.press('ArrowRight'); await page.waitForFunction(() => window.__player.state().busy === false, { timeout: 5000 });
  ok(await page.evaluate(() => window.__player.state().i === 3), 'pressing next while it plays skips to the end of it');
  await page.keyboard.press('Escape'); await sleep(300);
  await page.evaluate(() => { const t = window.__editor.deck.slides[3].transition; t.effect = 'fade'; t.duration = 1000; delete t.direction; });
  await page.close();

  /* ---------------- reduced motion ---------------- */
  console.log('  reduced motion');
  const rm = await newPage({ ctx, reduced: true });
  await rm.page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(rm.page);
  await rm.page.evaluate((R) => { const d = window.__editor.deck; for (const s of d.slides) s.steps = []; d.slides[1].steps = [{ kind: 'highlight', rect: R.highlight }, { kind: 'circle', rect: R.circle }, { kind: 'arrow', rect: R.arrow, label: 'Look here' }, { kind: 'blur', rect: R.blur }, { kind: 'reveal', rect: R.reveal }, { kind: 'magnify', rect: R.magnify }]; d.slides[2].transition = { effect: 'push', direction: 'l', duration: 3000 }; window.__editor.select(1); }, R);
  await rm.page.click('#btn-present'); await rm.page.waitForSelector('.present-root .dk-stage'); await rm.page.waitForFunction(() => window.__player.state().busy === false); await sleep(900);
  const rmq = (sel, fn) => rm.page.$eval(sel, fn).catch(() => null);
  ok(await rmq('.present-root .dk-fs', (e) => e.classList.contains('dk-fs-rm')) && await rmq('.present-root .dk-cover', (e) => getComputedStyle(e).clipPath === 'none' && e.classList.contains('on')), 'reduced motion: the reveal cover is simply there (no sliding clip)');
  const adv = async (n) => { await rm.page.keyboard.press('ArrowRight'); await rm.page.waitForFunction((n) => window.__player.state().s === n, {}, n); await sleep(500); };
  await adv(1); ok(await rmq('.present-root .dk-hl-m', (e) => getComputedStyle(e).clipPath === 'none' && parseFloat(getComputedStyle(e).transitionDuration) <= 0.3 && +getComputedStyle(e).opacity > 0.5), 'reduced motion: highlight is a gentle fade-in, no swipe');
  await adv(2); ok(await rm.page.$eval('.present-root .dk-svg:not(.dk-arrow) .dk-ink:not(.dk-ink2)', (p) => getComputedStyle(p).strokeDashoffset === '0px' && +getComputedStyle(p).opacity === 1 && parseFloat(getComputedStyle(p).transitionDuration) <= 0.3), 'reduced motion: the circle is shown whole at once (no drawing)');
  await adv(3); ok(await rmq('.present-root .dk-arrow', (e) => e.classList.contains('on')) && await rm.page.$eval('.present-root .dk-arrow .dk-shaft', (p) => getComputedStyle(p).strokeDashoffset === '0px'), 'reduced motion: the arrow is shown whole at once');
  await adv(4); ok(await rmq('.present-root .dk-blur', (e) => e.classList.contains('on') && /blur\(/.test(getComputedStyle(e).backdropFilter) && parseFloat(getComputedStyle(e).transitionDuration) <= 0.3), 'reduced motion: blur appears with a short fade');
  await adv(5); ok(await rmq('.present-root .dk-cover', (e) => !e.classList.contains('on') && getComputedStyle(e).clipPath === 'none'), 'reduced motion: reveal uncovers with a fade, not a slide');
  await adv(6); ok(await rmq('.present-root .dk-lens', (e) => e.classList.contains('on') && getComputedStyle(e).transform === 'none'), 'reduced motion: the lens does not pop or scale');
  await shot(rm.page, 'U-kind-reduced-lens');
  await rm.page.keyboard.press('Escape'); await sleep(300);
  await rm.page.evaluate(() => window.__editor.select(1)); await rm.page.click('#btn-present'); await rm.page.waitForSelector('.present-root .dk-stage'); await rm.page.waitForFunction(() => window.__player.state().busy === false); await sleep(500);
  for (let i = 0; i < 7; i++) { await rm.page.keyboard.press('ArrowRight'); await sleep(150); }
  await rm.page.waitForFunction(() => window.__player.state().i === 1 && window.__player.state().s === 7, { timeout: 15000 }); await sleep(300);
  await rm.page.evaluate(() => { window.__sawXl = false; new MutationObserver(() => { if (document.querySelector('.dk-xl')) window.__sawXl = true; }).observe(document.body, { childList: true, subtree: true }); });
  await rm.page.keyboard.press('ArrowRight'); await sleep(1200);
  ok(await rm.page.evaluate(() => window.__sawXl === false), 'reduced motion: a push becomes a plain short crossfade (no moving layers were ever created)');
  ok(await rm.page.evaluate(() => window.__player.state().i === 2 && window.__player.state().busy === false), 'and it finishes within a second even though 3 s was chosen');
  await rm.page.keyboard.press('Escape'); await rm.page.close();

  /* ---------------- no WebGL: light transitions still run, Reveal falls back ---------------- */
  console.log('  without WebGL');
  const nog = await newPage({ ctx });
  await nog.page.evaluateOnNewDocument(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return /webgl/i.test(t) ? null : g.call(this, t, ...a); }; });
  await nog.page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(nog.page);
  ok(await nog.page.evaluate(() => !document.createElement('canvas').getContext('webgl2')), 'WebGL is switched off in this page');
  const nogFx = async (effect, check) => {
    await nog.page.evaluate((effect) => { const d = window.__editor.deck; for (const s of d.slides) s.steps = []; d.slides[3].transition = { effect, direction: effect === 'iris' ? undefined : 'l', duration: 1600 }; window.__editor.select(2); }, effect);
    await nog.page.click('#btn-present'); await nog.page.waitForSelector('.present-root .dk-stage'); await nog.page.waitForFunction(() => window.__player.state().busy === false); await sleep(400);
    await nog.page.evaluate(() => { window.__decksRelease = undefined; window.__decksHold = 0.5; }); await nog.page.keyboard.press('ArrowRight');
    await nog.page.waitForFunction((fire) => typeof window.__decksRelease === 'function' || (fire && document.querySelector('.dk-fx > .dk-fxfade')), { timeout: 20000 }, effect === 'fire'); await sleep(250);
    const r = await check();
    await nog.page.evaluate(() => { window.__decksHold = undefined; window.__decksRelease?.(); });
    await nog.page.waitForFunction(() => window.__player.state().i === 3 && window.__player.state().busy === false, { timeout: 30000 });
    await nog.page.keyboard.press('Escape'); await sleep(300); return r;
  };
  ok(await nogFx('iris', async () => nog.page.$$eval('.dk-fx .dk-xl', (a) => a.length === 2 && /circle\(/.test(a[1].style.clipPath))), 'iris still runs without WebGL');
  ok(await nogFx('pixel', async () => nog.page.$$eval('.dk-fx canvas', (a) => a.length === 1)), 'pixel dissolve still runs without WebGL');
  ok(await nogFx('fire', async () => nog.page.evaluate(() => !document.querySelector('.dk-fx canvas') && !!document.querySelector('.dk-fx .dk-fxfade'))), 'a Reveal effect (WebGL) falls back to a crossfade');
  await nog.page.close();
  return ctx;
}

/* ---------- phone (390 px): the sheet, long-press drag, the + tile ---------- */
export async function phoneSuite({ browser, newPage, shot, ok, sleep, ready, URL0, ctx }) {
  console.log('ui: phone');
  const { page } = await newPage({ ctx, viewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } });
  await page.goto(URL0, { waitUntil: 'networkidle2' }); await ready(page);
  await page.waitForFunction(() => [...document.querySelectorAll('#strip .sl-thumb img')].every((i) => i.complete && i.naturalWidth > 0), { timeout: 20000 }).catch(() => {});
  const deckOf = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__editor.deck)));
  const SHOT = (name, theme) => page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme).then(() => sleep(150)).then(() => shot(page, `U-${name}-${theme}`));
  const hscroll = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(await page.evaluate(() => matchMedia('(hover: none)').matches || matchMedia('(pointer: coarse)').matches), 'the emulated phone has no hover');
  ok(await hscroll() <= 0, `no horizontal scroll at 390 px (${await hscroll()})`);
  const barOk = await page.evaluate(() => [...document.querySelectorAll('.top .actions > *, .top .brand, #title-btn')].every((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 0.5; }));
  ok(barOk, 'the phone top bar (logo, deck title, theme, Publish, Present) fits the screen');
  await SHOT('phone-topbar', 'light'); await SHOT('phone-topbar', 'dark');
  ok(await page.$eval('#strip .sl:nth-child(2) .sl-more', (b) => getComputedStyle(b).display !== 'none') && await page.$eval('#strip .sl:nth-child(2) .sl-acts', (b) => getComputedStyle(b).display === 'none'), 'on a phone each thumbnail shows a small ⋯ button instead of hover actions');
  ok(await page.$eval('#strip .sl:nth-child(2) .sl-more', (b) => { const r = b.getBoundingClientRect(); return r.width >= 32 && r.height >= 32; }), 'the ⋯ button is a comfortable touch target (32 px or more)');
  const nth = await page.$$eval('#strip > li', (l) => l.length), tile = await page.$eval('#strip > li:last-child', (l) => l.classList.contains('sl-add'));
  ok(tile && nth === (await deckOf()).slides.length + 1, 'the + tile stays at the end of the strip');
  await page.tap('#strip .sl:nth-child(2) .sl-more'); await page.waitForSelector('.menu.sheet'); await sleep(300);
  const items = await page.$$eval('.menu.sheet [role=menuitem]', (a) => a.map((b) => b.textContent.trim()));
  ok(items.join('|') === 'Duplicate|Delete|Move left|Move right', 'the ⋯ button opens a bottom sheet: Duplicate, Delete, Move left, Move right');
  ok(await page.$eval('.menu.sheet', (m) => { const r = m.getBoundingClientRect(); return Math.abs(r.bottom - innerHeight) < 2 && r.width >= innerWidth - 1; }), 'the sheet sits at the bottom edge, full width');
  await SHOT('phone-sheet', 'light'); await SHOT('phone-sheet', 'dark');
  const idsA = (await deckOf()).slides.map((s) => s.id);
  await page.evaluate(() => [...document.querySelectorAll('.menu.sheet [role=menuitem]')].find((b) => b.textContent === 'Move right').click()); await sleep(250);
  let d = await deckOf();
  ok(d.slides[2].id === idsA[1] && d.slides[1].id === idsA[2], 'Move right swaps the slide with its neighbour');
  await page.tap('#strip .sl:nth-child(3) .sl-more'); await page.waitForSelector('.menu.sheet');
  await page.evaluate(() => [...document.querySelectorAll('.menu.sheet [role=menuitem]')].find((b) => b.textContent === 'Move left').click()); await sleep(250);
  ok((await deckOf()).slides[1].id === idsA[1], 'Move left puts it back');
  await page.tap('#strip .sl:nth-child(2) .sl-more'); await page.waitForSelector('.menu.sheet');
  await page.evaluate(() => [...document.querySelectorAll('.menu.sheet [role=menuitem]')].find((b) => b.textContent === 'Duplicate').click()); await sleep(250);
  ok((await deckOf()).slides.length === idsA.length + 1, 'Duplicate (sheet) adds a copy');
  await page.tap('#strip .sl:nth-child(3) .sl-more'); await page.waitForSelector('.menu.sheet');
  await page.evaluate(() => [...document.querySelectorAll('.menu.sheet [role=menuitem]')].find((b) => b.textContent === 'Delete').click()); await sleep(250);
  ok((await deckOf()).slides.length === idsA.length && await page.$eval('#toast button', (b) => /Undo/.test(b.textContent)), 'Delete (sheet) removes it and offers Undo');
  await page.tap('.menu-layer .sheet-bg').catch(() => {}); await sleep(100);
  // long-press to drag-reorder: hold slide 2 for 0.4 s, drag to the right half of slide 4
  const idsB = (await deckOf()).slides.map((s) => s.id);
  const rect = (n) => page.$eval(`#strip .sl:nth-child(${n}) .sl-btn`, (b) => { const r = b.getBoundingClientRect(); return { x: r.x + r.width * 0.3, xr: r.x + r.width * 0.65, y: r.y + r.height * 0.3 }; });
  const home = async () => { await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('.strip').scrollLeft = 0; }); await sleep(250); };
  await home();
  let a = await rect(2), b = await rect(3);
  // a quick drag must scroll, not pick the slide up
  await page.touchscreen.touchStart(a.x, a.y); await sleep(100); await page.touchscreen.touchMove(a.x - 30, a.y); await sleep(500); await page.touchscreen.touchEnd(); await sleep(200);
  ok(!(await page.$('#strip .lifting')) && (await deckOf()).slides.map((s) => s.id).join() === idsB.join(), 'moving the finger at once (a swipe) does not pick the slide up');
  await home(); a = await rect(2); b = await rect(3);
  await page.touchscreen.touchStart(a.x, a.y); await sleep(550);
  ok(await page.$eval('#strip .sl:nth-child(2)', (l) => l.classList.contains('lifting')) && await page.$eval('#strip', (s) => s.classList.contains('is-dragging')), 'pressing and holding for about 0.4 s lifts the thumbnail');
  await page.touchscreen.touchMove(b.xr, b.y); await sleep(200);
  ok(await page.$eval('#strip .sl:nth-child(3)', (l) => l.classList.contains('drop-after')), 'a drop line shows where it would land');
  await SHOT('phone-drag', 'light');
  await page.touchscreen.touchEnd(); await sleep(300);
  d = await deckOf();
  ok(d.slides[2].id === idsB[1] && d.slides[1].id === idsB[2] && d.slides.length === idsB.length, 'letting go drops it after slide 3 (long-press drag reorders)');
  await page.evaluate(() => window.__editor.move(2, 1));
  // the + tile
  await page.evaluate(() => { const s = document.querySelector('.strip'); s.scrollLeft = s.scrollWidth; }); await sleep(200);
  await page.tap('#strip .sl-addbtn'); await page.waitForSelector('.menu.sheet');
  ok((await page.$$eval('.menu.sheet [role=menuitem]', (a) => a.map((b) => b.textContent.trim()))).join('|') === 'Statement slide|Import PDF pages here|Duplicate this slide', 'the + tile opens the same three choices as a bottom sheet');
  await SHOT('phone-add-sheet', 'light'); await SHOT('phone-add-sheet', 'dark');
  const n0 = (await deckOf()).slides.length;
  await page.evaluate(() => [...document.querySelectorAll('.menu.sheet [role=menuitem]')].find((b) => b.textContent.includes('Statement slide')).click()); await sleep(300);
  d = await deckOf(); ok(d.slides.length === n0 + 1 && d.slides.at(-1).type === 'statement', 'Statement slide from the + tile appends a statement slide');
  await SHOT('phone-editor', 'light'); await SHOT('phone-editor', 'dark');
  // the transition picker and step kinds on the phone
  await page.evaluate(() => window.__editor.select(2)); await sleep(200);
  await page.evaluate(() => document.querySelector('.fxp .fxrow button').click()); await sleep(200);
  await page.evaluate(() => document.querySelector('.fxp').scrollIntoView({ block: 'start' })); await sleep(200);
  ok(await hscroll() <= 0, 'no horizontal scroll with the transition picker open');
  ok(await page.$eval('.fxgrid', (g) => { const r = g.getBoundingClientRect(); return r.right <= innerWidth && r.width > 200; }), 'the picker tiles fit the phone width');
  await SHOT('phone-picker', 'light'); await SHOT('phone-picker', 'dark');
  // each focus kind on the phone, light and dark chrome
  await page.evaluate((R) => { const d = window.__editor.deck; for (const s of d.slides) s.steps = []; d.slides[1].steps = [{ kind: 'highlight', rect: R.highlight }, { kind: 'circle', rect: R.circle }, { kind: 'arrow', rect: R.arrow, label: 'Look here' }, { kind: 'blur', rect: R.blur }, { kind: 'reveal', rect: R.reveal }, { kind: 'magnify', rect: R.magnify }]; window.__editor.select(1); }, R);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme); await page.evaluate(() => window.scrollTo(0, 0));
    await page.tap('#btn-present'); await page.waitForSelector('.present-root .dk-stage'); await page.waitForFunction(() => window.__player && window.__player.state().busy === false); await sleep(900);
    ok(await page.$eval('.dk-cover', (c) => c.classList.contains('on')), `phone (${theme}): the covered area shows from the first frame`);
    if (theme === 'light') {
      await page.tap('.dk-exit'); await sleep(500);
      ok(!(await page.$('.present-root')), 'phone: tapping Exit leaves the presentation');
      await page.tap('#btn-present'); await page.waitForSelector('.present-root .dk-stage'); await page.waitForFunction(() => window.__player && window.__player.state().busy === false); await sleep(900);
    }
    for (let n = 1; n <= 6; n++) { await page.keyboard.press('ArrowRight'); await page.waitForFunction((n) => window.__player.state().s === n, {}, n); await sleep(1600); await shot(page, `U-kind-${KINDS[n - 1]}-after-phone-${theme}`); }
    ok(await page.$eval('.dk-lens', (c) => c.classList.contains('on') && Math.abs(c.getBoundingClientRect().width - c.getBoundingClientRect().height) < 1), `phone (${theme}): the lens is round and on screen at the last step`);
    await page.keyboard.press('Escape'); await sleep(400);
  }
  await page.evaluate(() => { for (const s of window.__editor.deck.slides) s.steps = []; window.__editor.flush(); });
  await page.close();
}

/* ---------- the public viewer: kinds, skipped unknowns, lazy code, long transitions ---------- */
export async function viewerSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 }) {
  console.log('ui: public viewer');
  const png = await (async () => {
    const { page } = await newPage({ viewport: { width: 1280, height: 720 } });
    await page.setContent('<body style="margin:0;width:1280px;height:720px;background:linear-gradient(135deg,#1d3b6e,#8a3fa6);color:#fff;font:800 110px sans-serif;padding:90px;box-sizing:border-box">Kinds viewer<p style="font:500 44px sans-serif;margin:30px 0 0">A first point goes here<br>A second, longer point<br>And a last one</p><div style="position:absolute;right:120px;bottom:100px;width:360px;height:220px;background:#ffd24a;border-radius:24px"></div></body>');
    const b = await page.screenshot({ type: 'png' }); await page.close(); return b;
  })();
  const put = (id, deck) => { dev.store.files.set(`decks/${id}/deck.json`, { body: Buffer.from(JSON.stringify(deck)), contentType: 'application/json', at: Date.now() }); dev.store.files.set(`decks/${id}/a/p1.png`, { body: png, contentType: 'image/png', at: Date.now() }); };
  const base = (id, slides) => ({ version: 1, title: 'Viewer ' + id.slice(0, 6), aspect: '16:9', theme: { bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: { p1: { w: 1280, h: 720, url: `${dev.store.base}decks/${id}/a/p1.png` } }, slides });
  const K = 'ViewerKindsAAAAA', P = 'ViewerPlainAAAAA';
  put(K, base(K, [
    { id: 'a1', type: 'image', asset: 'p1', title: 'One', hotspots: [], transition: { effect: 'none', duration: 1000 }, steps: [{ kind: 'highlight', rect: R.highlight }, { kind: 'circle', rect: R.circle }, { kind: 'sparkle', rect: R.circle }, { kind: 'arrow', rect: R.arrow, label: 'Look here' }, { kind: 'blur', rect: R.blur }, { kind: 'reveal', rect: R.reveal }, { kind: 'magnify', rect: R.magnify }] },
    { id: 'a2', type: 'image', asset: 'p1', title: 'Two', hotspots: [], transition: { effect: 'push', direction: 'u', duration: 1200 }, steps: [{ kind: 'reveal', rect: R.reveal }] },
    { id: 'a3', type: 'statement', lines: ['One *line*', 'Two lines'], align: 'left', size: 'l', transition: { effect: 'iris', duration: 900 }, steps: [{ kind: 'blur', rect: { x: .08, y: .25, w: .6, h: .25 } }] },
  ]));
  put(P, base(P, [
    { id: 'p1', type: 'image', asset: 'p1', title: 'One', hotspots: [], transition: { effect: 'none', duration: 1000 }, steps: [{ kind: 'zoom', rect: R.highlight }, { kind: 'spotlight', rect: R.circle }] },
    { id: 'p2', type: 'image', asset: 'p1', title: 'Two', hotspots: [], transition: { effect: 'fade', duration: 4000 }, steps: [] },
  ]));
  const track = (page) => { const urls = []; page.on('request', (r) => urls.push(r.url())); return urls; };

  // a deck that uses only zoom and spotlight never downloads the new code
  const plain = await newPage({ viewport: { width: 1280, height: 720 } }); const pu = track(plain.page);
  await plain.page.goto(`${URL0}/d/${P}`, { waitUntil: 'networkidle2' }); await ready(plain.page); await sleep(500);
  await plain.page.keyboard.press('ArrowRight'); await plain.page.waitForFunction(() => window.__player.state().s === 1, {}); await sleep(900);
  ok(!pu.some((u) => /focus\.js|fx2\.js/.test(u)), 'a deck with only zoom, spotlight and fades never downloads focus.js or fx2.js (viewer stays small)');
  await plain.page.close();

  const v = await newPage({ viewport: { width: 1440, height: 900 } }); const vu = track(v.page);
  await v.page.goto(`${URL0}/d/${K}`, { waitUntil: 'networkidle2' }); await ready(v.page); await sleep(900);
  ok(vu.some((u) => /\/js\/player\/focus\.js/.test(u)), 'a deck with the new kinds loads focus.js on demand');
  const s0 = await v.page.evaluate(() => window.__player.state());
  ok(s0.max === 7, 'the viewer counts 6 steps plus the whole slide (the unknown "sparkle" kind is kept and skipped)');
  ok(await v.page.$eval('.dk-cover', (c) => c.classList.contains('on') && getComputedStyle(c).opacity > 0.9), 'public viewer: the reveal area is covered when the slide appears');
  const names = ['highlight', 'circle', 'arrow', 'blur', 'reveal', 'magnify'], q = (sel, fn) => v.page.$eval(sel, fn).catch(() => null);
  const verdict = [];
  for (let n = 1; n <= 6; n++) {
    await v.page.keyboard.press('ArrowRight'); await v.page.waitForFunction((n) => window.__player.state().s === n, {}, n); await sleep(1700);
    verdict.push(n === 1 ? await q('.dk-hl', (e) => e.classList.contains('on')) : n === 2 ? await q('.dk-svg:not(.dk-arrow)', (e) => e.classList.contains('on')) : n === 3 ? await q('.dk-cap', (e) => e.classList.contains('tail') && e.textContent === 'Look here') : n === 4 ? await q('.dk-blur', (e) => e.classList.contains('on') && /blur\(/.test(getComputedStyle(e).backdropFilter)) : n === 5 ? await q('.dk-cover', (e) => !e.classList.contains('on') && getComputedStyle(e).opacity === '0') : await q('.dk-lens', (e) => e.classList.contains('on')));
    if (n === 2) await shot(v.page, 'U-viewer-kind-circle-1440');
    if (n === 4) await shot(v.page, 'U-viewer-kind-blur-1440');
    if (n === 6) await shot(v.page, 'U-viewer-kind-magnify-1440');
  }
  ok(verdict.every((x) => x === true), `public viewer plays every kind in order: ${names.map((nm, i) => nm + (verdict[i] === true ? ' ok' : ' MISSING')).join(', ')}`);
  await v.page.keyboard.press('ArrowRight'); await v.page.waitForFunction(() => window.__player.state().s === 7); await sleep(300);
  await v.page.evaluate(() => { window.__decksRelease = undefined; window.__decksHold = 0.5; }); await v.page.keyboard.press('ArrowRight');
  await v.page.waitForFunction(() => typeof window.__decksRelease === 'function', { timeout: 20000 }); await sleep(250);
  ok(vu.some((u) => /\/js\/player\/fx2\.js/.test(u)) && await v.page.$$eval('.dk-fx .dk-xl', (a) => a.length === 2 && new DOMMatrix(getComputedStyle(a[0]).transform).m42 < -50), 'public viewer: a push (up) runs, loading fx2.js only now');
  await v.page.evaluate(() => { window.__decksHold = undefined; window.__decksRelease?.(); }); await v.page.waitForFunction(() => window.__player.state().i === 1 && window.__player.state().busy === false, { timeout: 20000 }); await sleep(900);
  ok(await v.page.$eval('.dk-cover', (c) => c.classList.contains('on') && getComputedStyle(c).opacity > 0.9), 'the next slide arrives with its area still covered');
  await v.page.keyboard.press('ArrowRight'); await v.page.waitForFunction(() => window.__player.state().s === 1); await sleep(1300);
  ok(await v.page.$eval('.dk-cover', (c) => !c.classList.contains('on')), 'and uncovers on its step');
  await v.page.keyboard.press('ArrowRight'); await v.page.waitForFunction(() => window.__player.state().s === 2); await sleep(300);
  await v.page.evaluate(() => { window.__decksRelease = undefined; window.__decksHold = 0.5; }); await v.page.keyboard.press('ArrowRight');
  await v.page.waitForFunction(() => typeof window.__decksRelease === 'function', { timeout: 20000 }); await sleep(250);
  ok(await v.page.$$eval('.dk-fx .dk-xl', (a) => /circle\(/.test(a[1].style.clipPath)), 'an iris runs into the statement slide');
  await v.page.evaluate(() => { window.__decksHold = undefined; window.__decksRelease?.(); }); await v.page.waitForFunction(() => window.__player.state().i === 2 && window.__player.state().busy === false, { timeout: 20000 }); await sleep(900);
  await v.page.keyboard.press('ArrowRight'); await v.page.waitForFunction(() => window.__player.state().s === 2); await v.page.keyboard.press('ArrowRight'); await v.page.waitForFunction(() => window.__player.state().s === 3); await sleep(1500);
  ok(await v.page.$eval('.dk-blur', (e) => e.classList.contains('on')), 'a step on a statement slide plays in the viewer (blur after the last line)');
  await v.page.close();

  // screenshots in both themes at both sizes (the viewer's controls follow the theme)
  for (const [w, h] of [[1440, 900], [390, 844]]) for (const theme of ['light', 'dark']) {
    const sp = await newPage({ viewport: { width: w, height: h, isMobile: w < 500, hasTouch: w < 500, deviceScaleFactor: w < 500 ? 2 : 1 } });
    await sp.page.evaluateOnNewDocument((t) => { try { localStorage.setItem('theme', t); } catch {} }, theme);
    await sp.page.goto(`${URL0}/d/${K}`, { waitUntil: 'networkidle2' }); await ready(sp.page); await sleep(700);
    for (let n = 1; n <= 3; n++) { await sp.page.keyboard.press('ArrowRight'); await sp.page.waitForFunction((n) => window.__player.state().s === n, {}, n); await sleep(1500); }
    await sp.page.mouse.move(w / 2, h / 2); await sp.page.mouse.move(w / 2 + 4, h / 2 + 4); await sleep(300);
    await shot(sp.page, `U-viewer-arrow-${w}-${theme}`);
    ok((await sp.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, `no horizontal scroll in the viewer (${w}, ${theme})`);
    await sp.page.close();
  }
}

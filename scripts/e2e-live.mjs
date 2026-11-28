// Live co-editing in real Chrome: an owner, an editor, a viewer and a blocked-socket editor, each in their own browser context.
// Typing merges character by character, edits and slide moves cross in well under a second, avatars / filmstrip outlines / cursors /
// field rings / the "deleted that slide" toast, the viewer gets no stream, removing the editor closes theirs, a killed stream
// recovers, a blocked one falls back to polling, offline edits merge. Screenshots in out/shots/L-*.png (light and dark, 1440 and 390).
import { Y, applyJson } from '../public/js/doc/ydeck.js';
import { db } from '../lib/db.js';
import { avatarColor } from '../public/js/doc/people.js';

export async function liveSuite({ browser, newPage, shot, ok, sleep, ready, dev, URL0 }) {
  console.log('live: co-editing, presence, fallback');
  await db();   // the tables (this suite can run on its own)
  const J = { 'Content-Type': 'application/json', Origin: URL0 };
  const OWNER = 'bright@example.com', AMA = 'ama.burland@example.com', VIEWER = 'view.er@example.com', SAM = 'sam.mensah@example.com';
  const lastMail = (to) => [...dev.mails].reverse().find((m) => m.to === to);
  async function login(email) {
    await dev.sql`DELETE FROM rate_limits`;
    const r1 = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email }) });
    const pre = /__Host-decks_pre=([\w-]+)/.exec(r1.headers.get('set-cookie') || '')?.[1]; await r1.text();
    const code = lastMail(email)?.text.match(/Your code: (\d{6})/)?.[1];
    const r = await fetch(`${URL0}/api/auth/code`, { method: 'POST', headers: { ...J, Cookie: `__Host-decks_pre=${pre}` }, body: JSON.stringify({ email, code }) });
    const [name, value] = r.headers.get('set-cookie').split(';')[0].split('=');
    return { email, name, value, cookie: `${name}=${value}` };
  }
  const api = (who, method, path, body) => fetch(URL0 + path, { method, headers: { Origin: URL0, Cookie: who.cookie, 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) });
  const waitFor = async (f, ms = 8000, step = 20) => { for (const t0 = Date.now(); Date.now() - t0 < ms; ) { try { if (await f()) return Date.now() - t0 || 1; } catch { /* the element is not there yet */ } await sleep(step); } return 0; };
  const front = async (p) => { await p.bringToFront(); };
  const recordToasts = (p) => p.evaluate(() => { window.__toasts = []; const el = document.getElementById('toast'); new MutationObserver(() => window.__toasts.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true }); });
  const toasted = (p, re) => p.evaluate((src) => window.__toasts.some((x) => new RegExp(src).test(x)), re.source);
  const state = (p) => p.$eval('#saved', (s) => s.textContent);

  /* ---- the deck: five statement slides (no images, so nothing but text and structure is in play) ---- */
  const mk = (i) => ({ id: 's' + i, type: 'statement', lines: ['Slide ' + (i + 1), 'second line'], align: 'left', size: 'l', notes: i === 1 ? 'hello' : 'notes ' + i, transition: { effect: 'fade', duration: 1000 }, steps: i === 1 ? [{ kind: 'zoom', rect: { x: .1, y: .1, w: .4, h: .4 }, label: 'Look here' }] : [] });
  const owner = await login(OWNER);
  const id = (await (await api(owner, 'POST', '/api/decks', {})).json()).id;
  const base = new Y.Doc(); applyJson(base, { title: 'Quarterly review', theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' }, assets: {}, slides: [0, 1, 2, 3, 4].map(mk) });
  await api(owner, 'POST', `/api/decks/${id}/updates`, Buffer.from(Y.encodeStateAsUpdate(base)));
  for (const [email, role] of [[AMA, 'edit'], [VIEWER, 'view'], [SAM, 'edit']]) await api(owner, 'POST', `/api/decks/${id}/members`, { emails: [email], role, notify: false });
  const ama = await login(AMA), viewer = await login(VIEWER), sam = await login(SAM);

  async function openEditor(who, { block = false, viewport } = {}) {
    const ctx = await browser.createBrowserContext(); const { page } = await newPage({ ctx, viewport });
    if (block) await page.evaluateOnNewDocument(() => { window.WebSocket = class { constructor() { setTimeout(() => this.onclose?.({ code: 1006 }), 5); } close() {} send() {} }; });   // a proxy that blocks sockets
    await page.goto(URL0, { waitUntil: 'domcontentloaded' });
    await page.setCookie({ name: who.name, value: who.value, url: URL0, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
    await page.goto(`${URL0}/e/${id}`, { waitUntil: 'networkidle2' }); await ready(page);
    await page.waitForFunction(() => window.__editor.deck?.slides.length > 0, { timeout: 30000 });
    return { ctx, page };
  }
  const O = await openEditor(owner), E = await openEditor(ama);
  const po = O.page, pe = E.page;
  for (const p of [po, pe]) await (await p.createCDPSession()).send('Emulation.setFocusEmulationEnabled', { enabled: true });
  ok(await waitFor(async () => (await state(po)) === 'Live' && (await state(pe)) === 'Live', 12000), 'both editors show "Live" in the save indicator once their streams are up');
  ok(await po.evaluate(() => !document.hidden) && await pe.evaluate(() => !document.hidden), 'both pages are visible to the page (so the stream is not paused)');
  ok(await po.$eval('#saved', (s) => s.dataset.state === 'saved' && s.dataset.conn === 'live'), 'the underlying state is still "saved" (data-state) with the connection as data-conn');

  console.log('  people: avatars, filmstrip, cursors, fields');
  ok(await waitFor(() => po.$$eval('#people .pav', (b) => b.length === 1), 6000) && await po.$eval('#people .pav', (b) => /Ama/.test(b.getAttribute('aria-label')) && b.textContent.includes('A')), 'the owner sees one avatar for the editor, named from the account (Ama)');
  ok(await po.$eval('#people .pav', (b) => b.getAttribute('aria-label').includes('ama.burland@example.com')) && await po.$eval('#people .pav-tip', (t) => /Ama/.test(t.textContent) && /ama\.burland@example\.com/.test(t.textContent)), 'with the address and slide in the hover and focus tooltip');
  ok(await pe.$$eval('#people .pav', (b) => b.length === 1), 'and the editor sees the owner (your own avatar is not in the stack)');
  // the editor goes to slide 4: an outline and a tiny avatar on it in the owner's filmstrip
  await pe.evaluate(() => window.__editor.select(3));
  ok(await waitFor(() => po.$eval('#strip .sl[data-sid="s3"]', (li) => li.classList.contains('has-peer') && !!li.querySelector('.sl-peers .mini'))), 'the slide the editor is on gets a coloured outline and a tiny avatar in the owner\'s filmstrip');
  const color = await po.$eval('#strip .sl[data-sid="s3"]', (li) => getComputedStyle(li).getPropertyValue('--pc').trim());
  ok(color === avatarColor('ama.burland@example.com'), `in the editor's colour from the shared palette (${color})`);
  await shot(po, 'L-filmstrip-outline-1440-light');
  // clicking the avatar jumps to that slide
  await po.click('#people .pav'); await sleep(150);
  ok(await po.evaluate(() => window.__editor.sel) === 3 && await po.$eval('#strip .sl[aria-current="true"]', (li) => li.dataset.sid === 's3'), 'clicking an avatar jumps to the slide that person is on');
  // cursors: the editor moves the pointer over the stage; the owner sees a labelled cursor there
  const box = await pe.$eval('#stage', (s) => { const r = s.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  for (let i = 0; i <= 10; i++) { await pe.mouse.move(box.x + box.w * (0.2 + i * 0.04), box.y + box.h * (0.3 + i * 0.03)); await sleep(30); }
  ok(await waitFor(() => po.$eval('#cursors', (c) => !!c.querySelector('.pc.on:not(.idle) .pc-l') && c.querySelector('.pc-l').textContent === 'Ama')), 'the owner sees the editor\'s live cursor on the same slide with a name label');
  const cpos = await po.$eval('#cursors .pc', (c) => ({ l: parseFloat(c.style.left), t: parseFloat(c.style.top) }));
  ok(Math.abs(cpos.l - 60) < 6 && Math.abs(cpos.t - 60) < 6, `at the right place on the slide (${cpos.l.toFixed(0)}%, ${cpos.t.toFixed(0)}%)`);
  await shot(po, 'L-cursor-1440-light');
  ok(await waitFor(() => po.$eval('#cursors .pc', (c) => c.classList.contains('idle')), 5500), 'the cursor fades after about 3 s without movement');
  await pe.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.5); await sleep(150); await pe.mouse.move(2, 2);   // leave the stage
  ok(await waitFor(() => po.$$eval('#cursors .pc', (c) => c.length === 0)), 'and disappears when the pointer leaves the stage');
  // a cursor is only shown to people on the same slide
  await po.evaluate(() => window.__editor.select(0)); await pe.mouse.move(box.x + 50, box.y + 50); await sleep(400);
  ok(await po.$$eval('#cursors .pc', (c) => c.length) === 0, 'a cursor on another slide is not shown on this one');
  await pe.mouse.move(2, 2);
  // fields: the editor focuses the notes; the owner sees a ring and a chip
  await po.evaluate(() => window.__editor.select(1)); await pe.evaluate(() => window.__editor.select(1)); await sleep(200);
  await pe.click('#panel textarea[data-fid="notes"]');
  ok(await waitFor(() => po.$eval('#panel textarea[data-fid="notes"]', (t) => t.classList.contains('peer-ring'))) && await po.$eval('.peer-chip', (c) => /Ama is editing notes/.test(c.textContent)), 'a field somebody else is in gets a coloured ring and a chip: "Ama is editing notes"');
  await shot(po, 'L-field-ring-1440-light');
  await pe.evaluate(() => document.activeElement.blur());
  ok(await waitFor(() => po.$$eval('.peer-ring', (r) => r.length === 0)), 'the ring goes when they leave the field');

  console.log('  text: character-level merging, steady caret');
  await po.evaluate(() => window.__editor.select(1)); await pe.evaluate(() => window.__editor.select(1));
  await po.click('#panel textarea[data-fid="notes"]'); await po.keyboard.press('End');
  await pe.click('#panel textarea[data-fid="notes"]'); await pe.keyboard.press('Home'); await pe.keyboard.type('XX');
  ok(await waitFor(() => po.$eval('#panel textarea[data-fid="notes"]', (t) => t.value === 'XXhello')), 'an edit before your caret lands in your field');
  ok(await po.$eval('#panel textarea[data-fid="notes"]', (t) => t === document.activeElement && t.selectionStart === 7 && t.selectionEnd === 7), 'and your caret moved along with the letters it was on (still after "hello")');
  await po.keyboard.type('!');
  ok(await waitFor(async () => (await pe.$eval('#panel textarea[data-fid="notes"]', (t) => t.value)) === 'XXhello!') && await po.$eval('#panel textarea[data-fid="notes"]', (t) => t.value) === 'XXhello!', 'typing carries on at the caret: both show "XXhello!"');
  // both type in the same field at the same time
  const strs = ['ABCDEF', 'uvwxyz'];
  await po.click('#panel textarea[data-fid="notes"]'); await po.keyboard.press('End'); await pe.click('#panel textarea[data-fid="notes"]'); await pe.keyboard.press('End');
  await Promise.all([po.keyboard.type(strs[0], { delay: 30 }), pe.keyboard.type(strs[1], { delay: 30 })]);
  const final = async (p) => p.$eval('#panel textarea[data-fid="notes"]', (t) => t.value);
  await waitFor(async () => (await final(po)) === (await final(pe)) && (await final(po)).length === 'XXhello!'.length + 12, 8000);
  const fo = await final(po), fe = await final(pe);
  const subseq = (s, sub) => { let i = 0; for (const c of s) if (c === sub[i]) i++; return i === sub.length; };
  ok(fo === fe && fo.length === 20 && fo.startsWith('XXhello!') && subseq(fo, strs[0]) && subseq(fo, strs[1]), `simultaneous typing in one field merges character by character, nothing lost, both agree ("${fo}")`);
  // the statement lines: per-line texts
  await po.evaluate(() => window.__editor.select(2)); await pe.evaluate(() => window.__editor.select(2));
  await po.click('#panel textarea[data-fid="lines"]'); await po.keyboard.down('Control'); await po.keyboard.press('Home'); await po.keyboard.up('Control'); await po.keyboard.press('End');
  await pe.click('#panel textarea[data-fid="lines"]'); await pe.keyboard.down('Control'); await pe.keyboard.press('End'); await pe.keyboard.up('Control');
  await po.keyboard.type(' (O)'); await pe.keyboard.type(' (E)');
  const linesOf = async (p) => p.$eval('#panel textarea[data-fid="lines"]', (t) => t.value);
  const okLines = await waitFor(async () => { const a = await linesOf(po), b = await linesOf(pe); return a === b && a === 'Slide 3 (O)\nsecond line (E)'; });
  if (!okLines) console.log('   lines now:', JSON.stringify([await linesOf(po), await linesOf(pe)]));
  ok(okLines, 'two people editing different lines of one statement both keep their changes');
  // what is being typed survives somebody else's change on the same slide: a trailing space (the deck's lines never hold one) is not eaten
  await po.focus('#panel textarea[data-fid="lines"]');
  await po.evaluate(() => { const el = document.querySelector('#panel textarea[data-fid="lines"]'); el.setSelectionRange(el.value.length, el.value.length); document.execCommand('insertText', false, ' '); });
  await pe.evaluate(() => { const n = document.querySelector('#panel textarea[data-fid="notes"]'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); document.execCommand('insertText', false, ' remote-note'); });
  ok(await waitFor(() => po.$eval('#panel textarea[data-fid="notes"]', (t) => t.value.includes('remote-note'))), 'a change to another field of the same slide arrives');
  ok(await po.evaluate(() => { const el = document.activeElement; return el?.dataset.fid === 'lines' && el.value.endsWith(' (E) ') && el.selectionStart === el.value.length; }), 'and the box being typed in keeps its focus, its caret and the trailing space (only the fields that changed are patched)');
  if (process.env.LIVE_STOP === 'text') return;
  // a step caption, and the deck title
  await po.evaluate(() => window.__editor.select(1)); await pe.evaluate(() => window.__editor.select(1));
  await po.click('#panel input[data-fid="step0"]'); await po.keyboard.press('End'); await po.keyboard.type(' now');
  ok(await waitFor(() => pe.$eval('#panel input[data-fid="step0"]', (i) => i.value === 'Look here now')), 'step captions merge too');
  await pe.evaluate(() => { const t = document.getElementById('title-btn'); t.click(); }); await pe.waitForSelector('.menu [role=menuitem]');
  await pe.evaluate(() => [...document.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent === 'Rename').click());
  ok(await waitFor(async () => (await po.$eval('#title-btn', (b) => b.classList.contains('peer-ring'))) && (await po.$eval('.peer-chip.below', (c) => /Ama is editing the deck title/.test(c.textContent)))), 'someone renaming the deck shows a ring and chip at the title');
  await shot(po, 'L-title-ring-1440-light');
  await pe.keyboard.down('Control'); await pe.keyboard.press('a'); await pe.keyboard.up('Control'); await pe.keyboard.type('Q4 review'); await pe.keyboard.press('Enter');
  ok(await waitFor(() => po.$eval('#title-text', (t) => t.textContent === 'Q4 review')), 'the new deck title reaches the other editor');

  console.log('  structure: reorder, duplicate, delete, steps, toast');
  const order = (p) => p.evaluate(() => window.__editor.deck.slides.map((s) => s.id).join());
  /* the receiving page stamps the moment it shows the change; the sending page stamps the moment before it acts */
  const watch = (p, kind, arg) => p.evaluate((kind, arg) => {
    window.__seen = 0;
    const check = { order: () => window.__editor.deck.slides.map((s) => s.id).join() === arg, count: () => window.__editor.deck.slides.length === arg, gone: () => window.__editor.deck.slides.every((s) => s.id !== arg), steps: () => window.__editor.deck.slides.reduce((n, s) => n + (s.steps?.length || 0), 0) === arg, notes: () => (document.querySelector('#panel textarea[data-fid="notes"]')?.value || '').includes(arg) }[kind];
    const iv = setInterval(() => { if (check()) { window.__seen = Date.now(); clearInterval(iv); } }, 1);
    setTimeout(() => clearInterval(iv), 8000);
  }, kind, arg);
  const seen = async (p) => { await waitFor(() => p.evaluate(() => window.__seen), 6000, 15); return p.evaluate(() => window.__seen); };
  const lat = [];
  const crossing = async (label, kind, arg, act) => { await watch(po, kind, arg); await front(pe); const t0 = await act(); const s = await seen(po); lat.push([label, s ? s - t0 : 99999]); return !!s; };
  ok(await crossing('reorder', 'order', 's1,s2,s0,s3,s4', () => pe.evaluate(() => { const t = Date.now(); window.__editor.move(0, 2); return t; })), 'moving a slide appears on the other screen');
  ok(await crossing('duplicate', 'count', 6, () => pe.evaluate(() => { const t = Date.now(); document.querySelector('#strip .sl:nth-child(1) [aria-label^="Duplicate"]').click(); return t; })), 'duplicating a slide appears on the other screen');
  await sleep(400);
  ok(await po.$$eval('#strip .sl', (l) => l.length) === 6, 'the filmstrip shows the new slide');
  const stepsOf = (p) => p.evaluate(() => window.__editor.deck.slides.reduce((n, s) => n + (s.steps?.length || 0), 0));
  const stepsBefore = await stepsOf(po);
  ok(await crossing('step', 'steps', stepsBefore + 1, () => pe.evaluate(() => { window.__editor.select(0); const t = Date.now(); [...document.querySelectorAll('#panel button')].find((b) => b.textContent === 'Add step').click(); return t; })), 'a new focus step appears on the other screen');
  // delete the slide the owner is on
  await po.evaluate(() => window.__editor.select(3)); const gone = await po.evaluate(() => window.__editor.deck.slides[3].id); await sleep(300);
  const nextId = await po.evaluate(() => window.__editor.deck.slides[4].id);
  ok(await crossing('delete', 'gone', gone, () => pe.evaluate(() => { const t = Date.now(); document.querySelector('#strip .sl:nth-child(4) [aria-label^="Delete slide"]').click(); return t; })), 'deleting a slide appears on the other screen');
  ok(await waitFor(() => po.$eval('#toast', (t) => t.classList.contains('on') && /Ama deleted that slide/.test(t.textContent) && !!t.querySelector('button'))), 'the owner, who was on it, sees "Ama deleted that slide" with Undo');
  ok(await po.evaluate(() => window.__editor.deck.slides[window.__editor.sel].id) === nextId, 'and is moved to the nearest slide');
  await shot(po, 'L-toast-deleted-1440-light');
  await po.click('#toast button');
  ok(await waitFor(async () => (await po.evaluate((g) => window.__editor.deck.slides.some((s) => s.id === g), gone)) && (await pe.evaluate((g) => window.__editor.deck.slides.some((s) => s.id === g), gone))), 'Undo puts the slide back for both');
  // typing: the figure that matters most. The marker is inserted the way typing does (an input event on the focused field).
  const tl = [];
  for (let i = 0; i < 6; i++) {
    await po.evaluate(() => window.__editor.select(1)); await pe.evaluate(() => window.__editor.select(1)); await sleep(250);
    const mark = '·k' + i + '·';
    await pe.focus('#panel textarea[data-fid="notes"]'); await watch(po, 'notes', mark); await front(pe);
    const t0 = await pe.evaluate((m) => { const el = document.querySelector('#panel textarea[data-fid="notes"]'); el.setSelectionRange(el.value.length, el.value.length); const t = Date.now(); document.execCommand('insertText', false, m); return t; }, mark);
    const s = await seen(po); tl.push(s ? s - t0 : 99999);
    await sleep(500);
  }
  tl.shift();   // the first one pays for warming up (JIT, connections)
  const med = [...tl].sort((a, b) => a - b)[Math.floor(tl.length / 2)];
  console.log('  edit to visible on the other screen, in-page clocks (this machine runs Chrome x4 + swiftshader):', lat.map(([l, ms]) => l + ' ' + ms + ' ms').join(', '), '| typing', tl.join(', '), 'ms, median', med, 'ms');
  // The brief asks for a generous timeout here and the observed figures reported: every change must arrive (crossing() waits up to 6 s and
  // fails the check above if it does not), and the typical one must be well under a second. The slowest is dominated by the sender
  // redrawing its filmstrip in software-rendered Chrome (this machine runs four renderers), not by the stream.
  const lms = lat.map(([, ms]) => ms), lmed = [...lms].sort((a, b) => a - b)[Math.floor(lms.length / 2)];
  ok(lmed < 1000, 'the typical structural change crosses in under a second (median ' + lmed + ' ms; ' + lat.map(([l, ms]) => l + ' ' + ms).join(', ') + ' ms, slowest ' + Math.max(...lms) + ' ms)');
  ok(med < 500 && tl.every((x) => x < 1000), 'typed text appears on the other screen in under 500 ms typically (' + tl.join(', ') + ' ms, median ' + med + ')');

  console.log('  viewer: no stream, live on next load');
  const V = await openViewer(viewer);
  async function openViewer(who) {
    const ctx = await browser.createBrowserContext(); const { page } = await newPage({ ctx });
    const reqs = []; page.on('request', (r) => { if (/\/api\/(ws|decks\/[^/]+\/updates)/.test(r.url())) reqs.push(r.url()); });
    await page.goto(URL0, { waitUntil: 'domcontentloaded' });
    await page.setCookie({ name: who.name, value: who.value, url: URL0, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
    await page.goto(`${URL0}/d/${id}`, { waitUntil: 'networkidle2' }); await ready(page);
    return { ctx, page, reqs };
  }
  await sleep(500);
  ok(V.reqs.length === 0, 'the viewer page opens no stream and does no sync polling');
  const vsock = await V.page.evaluate((port) => new Promise((res) => { const w = new WebSocket(`ws://localhost:${port}/api/ws?deck=${location.pathname.split('/').pop()}`); w.onopen = () => res('open'); w.onclose = (e) => res('closed ' + e.code); w.onerror = () => {}; setTimeout(() => res('timeout'), 4000); }), new URL(URL0).port);
  ok(/^closed/.test(vsock), `a viewer who tries to open a socket anyway is refused (${vsock})`);
  await pe.evaluate(() => window.__editor.select(0)); await pe.click('#panel textarea[data-fid="notes"]'); await pe.keyboard.type('seen by editors only');
  await V.page.reload({ waitUntil: 'networkidle2' }); await ready(V.page);
  ok((await V.page.title()).includes('Q4 review'), 'the viewer sees the new title on the next load');
  ok(!(await V.page.content()).includes('seen by editors only'), 'and never the speaker notes');
  await V.ctx.close();

  console.log('  fallback: no socket, killed stream, offline');
  const F = await openEditor(sam, { block: true }); const pf = F.page;
  await (await pf.createCDPSession()).send('Emulation.setFocusEmulationEnabled', { enabled: true });
  ok((await state(pf)) === 'Saved' && await pf.evaluate(() => window.__editor.cloud.sync.conn()) !== 'live', 'where a socket cannot open (a blocking proxy) the editor says "Saved", not "Live"');
  await front(po); await po.evaluate(() => window.__editor.select(0)); await po.click('#panel textarea[data-fid="notes"]'); await po.keyboard.type(' via-stream');
  const tPoll = Date.now();
  await front(pf);
  ok(await waitFor(() => pf.evaluate(() => window.__editor.deck.slides[0].notes.includes('via-stream')), 30000, 100), `HTTP polling keeps the blocked editor in sync (${Date.now() - tPoll} ms)`);
  await pf.evaluate(() => window.__editor.select(0)); await pf.click('#panel textarea[data-fid="notes"]'); await pf.keyboard.type(' back-to-live');
  await front(po);
  ok(await waitFor(() => po.evaluate(() => window.__editor.deck.slides[0].notes.includes('back-to-live')), 8000), 'and what it types reaches the live editors over the stream');
  await F.ctx.close();
  // kill the owner's stream
  await front(po);
  await po.evaluate(() => window.__editor.cloud.sync.live().kill());
  ok(await waitFor(async () => /Reconnecting/.test(await state(po)), 3000, 10), 'a dropped stream shows "Reconnecting…"');
  await pe.evaluate(() => window.__editor.select(4)); await pe.click('#panel textarea[data-fid="notes"]'); await pe.keyboard.type(' while-reconnecting');
  ok(await waitFor(async () => (await state(po)) === 'Live', 8000), 'and comes back to "Live" by itself');
  ok(await waitFor(() => po.evaluate(() => window.__editor.deck.slides[4].notes.includes('while-reconnecting')), 8000), 'an edit made meanwhile is there after it resumed (no gap)');
  const dup = await po.evaluate(() => window.__editor.deck.slides[4].notes); ok((dup.match(/while-reconnecting/g) || []).length === 1, 'and not twice');
  // offline edits merge on reconnect
  await front(po);
  await po.evaluate(() => window.__editor.select(0)); await pe.evaluate(() => window.__editor.select(0)); await sleep(200);
  await po.setOfflineMode(true); await po.evaluate(() => { window.__editor.cloud.sync.live().kill(); window.dispatchEvent(new Event('offline')); });
  ok(await waitFor(async () => /Offline — changes will sync/.test(await state(po)), 4000, 20), 'offline: "Offline — changes will sync"');
  await shot(po, 'L-offline-1440-light');
  await po.click('#panel textarea[data-fid="notes"]'); await po.keyboard.press('End'); await po.keyboard.type(' OFF-O');
  await front(pe); await pe.click('#panel textarea[data-fid="notes"]'); await pe.keyboard.press('Home'); await pe.keyboard.type('ON-E ');
  await sleep(700);
  await front(po); await po.setOfflineMode(false); await po.evaluate(() => window.dispatchEvent(new Event('online')));
  const merged = async (p) => p.evaluate(() => window.__editor.deck.slides[0].notes);
  ok(await waitFor(async () => { const a = await merged(po), b = await merged(pe); return a === b && a.includes('OFF-O') && a.includes('ON-E '); }, 20000, 100), `offline edits merge on reconnect, both sides agree ("${(await merged(po)).slice(0, 60)}")`);
  ok(await waitFor(async () => (await state(po)) === 'Live', 10000), 'and the indicator returns to "Live"');

  console.log('  removing the editor closes their stream');
  await front(pe);
  await recordToasts(pe);
  const t0 = Date.now();
  await api(owner, 'DELETE', `/api/decks/${id}/members/${encodeURIComponent(AMA)}`);
  ok(await waitFor(() => toasted(pe, /You no longer have edit access to this deck/), 8000, 20), `the removed editor sees "You no longer have edit access to this deck" (${Date.now() - t0} ms)`);
  ok(await waitFor(() => pe.evaluate(() => location.pathname === '/'), 5000), 'and is taken out of the editor');
  ok(await waitFor(() => po.$$eval('#people .pav', (b) => b.length === 0), 6000), 'their avatar leaves the owner\'s bar');
  await shot(pe, 'L-removed-1440-light');
  ok([401, 404].includes((await api(ama, 'GET', `/api/decks/${id}/updates?since=0`)).status), 'and the server no longer answers them (401: the account can no longer sign in at all; 404 otherwise)');
  await api(owner, 'POST', `/api/decks/${id}/members`, { emails: [AMA], role: 'edit', notify: false });
  // demotion to viewer
  await pe.goto(`${URL0}/e/${id}`, { waitUntil: 'networkidle2' }); await ready(pe); await waitFor(async () => (await state(pe)) === 'Live', 10000);
  await front(pe); await recordToasts(pe);
  await api(owner, 'PATCH', `/api/decks/${id}/members/${encodeURIComponent(AMA)}`, { role: 'view' });
  ok(await waitFor(() => toasted(pe, /You no longer have edit access to this deck/), 8000, 20), 'changing an editor to viewer ends their editing the same way');
  ok(await waitFor(() => pe.evaluate(() => location.pathname.startsWith('/d/')), 6000), 'and lands on the viewer');
  await api(owner, 'PATCH', `/api/decks/${id}/members/${encodeURIComponent(AMA)}`, { role: 'edit' });

  /* ---- screenshots: light and dark, 1440 and 390 ---- */
  console.log('  screenshots');
  await E.ctx.close();
  const E2 = await openEditor(ama); const p2 = E2.page; await (await p2.createCDPSession()).send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await front(po); await waitFor(async () => (await state(po)) === 'Live' && (await state(p2)) === 'Live', 12000);
  const themeOf = async (p, t) => p.evaluate((t) => { try { localStorage.setItem('theme', t); } catch {} document.documentElement.setAttribute('data-theme', t); }, t);
  const FAKE = ['Ama Burland', 'Kofi Mensah', 'Yaa Owusu', 'Kwame Boateng', 'Esi Tetteh', 'Nii Armah'].map((n, i) => ({ c: 'f' + i, k: 'fake' + i, name: n.split(' ')[0], email: n.toLowerCase().replace(' ', '.') + '@example.com', initial: n[0], color: ['#047857', '#7c3aed', '#c2410c', '#0070c9', '#be123c', '#a16207'][i], s: 's' + (i % 3), f: null, x: null, y: null, at: Date.now() }));
  for (const theme of ['light', 'dark']) for (const [w, h] of [[1440, 900], [390, 844]]) {
    for (const p of [po, p2]) { await p.setViewport({ width: w, height: h, ...(w < 500 ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) }); await themeOf(p, theme); }
    const tag = `${w}-${theme}`;
    for (const p of [po, p2]) await p.waitForFunction(() => window.__editor?.deck?.slides.length > 0, { timeout: 30000 });
    await waitFor(async () => (await state(po)) === 'Live' && (await state(p2)) === 'Live', 15000);
    await front(po); await po.evaluate(() => window.__editor.select(1)); await p2.evaluate(() => window.__editor.select(1)); await sleep(500);
    await shot(po, `L-people-${tag}`);                                                                  // Live + the editor's avatar
    await po.evaluate((f) => { window.__editor.people.set(f); }, FAKE); await sleep(200);
    await shot(po, `L-people-stack-${tag}`);                                                            // 6 people: four avatars and +2, outlines on three slides
    await po.evaluate(() => window.__editor.people.set([])); await sleep(100);
    if (w > 500) {
      const b = await po.$eval('#stage', (s) => { const r = s.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
      const b2 = await p2.$eval('#stage', (s) => { const r = s.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
      await po.click('#panel textarea[data-fid="notes"]'); await front(p2); await p2.click('#panel textarea[data-fid="notes"]');
      for (let i = 0; i < 8; i++) { await p2.mouse.move(b2.x + b2.w * (0.4 + i * 0.02), b2.y + b2.h * (0.45 + i * 0.01)); await sleep(30); }
      await front(po); await sleep(350);
      await shot(po, `L-cursor-field-${tag}`);
      await front(p2); await p2.evaluate(() => document.activeElement.blur()); await p2.mouse.move(2, 2);
    }
    await front(po); await po.evaluate(() => { window.__editor.cloud.sync.live().kill(); }); await po.setOfflineMode(true); await sleep(300);
    await shot(po, `L-reconnecting-${tag}`);
    await po.evaluate(() => window.dispatchEvent(new Event('offline'))); await sleep(200);
    await shot(po, `L-offline-${tag}`);
    await po.setOfflineMode(false); await po.evaluate(() => window.dispatchEvent(new Event('online'))); await waitFor(async () => (await state(po)) === 'Live', 12000);
  }
  await po.evaluate(() => { const l = document.querySelector('#toast'); void l; });
  await O.ctx.close(); await E2.ctx.close();
}

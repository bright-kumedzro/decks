/* The editor. State lives in `deck` (plain JSON, see the format in lib/deckfmt.js) plus `blobs` (asset id -> image blob),
   both autosaved to IndexedDB. Rendering is small and direct: strip, stage, panel. */
import { store, newDeck, rid, pendingWrites } from './store.js';
import { openPdf, renderResilient, renderQueue, concurrencyFor, RENDER, MAX_PAGES, widthFor } from './pdf.js';
import { parsePageSpec, formatRanges, parseRanges, MAX_IMPORTS } from '../player/pages.js';
import * as bulk from './bulk.js';
import { createSelect } from '../ui/select.js';
import { confirmDialog } from '../ui/confirm.js';
import { PRESETS, themeOf, loadFont } from '../player/themes.js';
import { statementEl, drawStatement } from '../player/statement.js';
import { playTransition } from '../player/fx.js';
import { createPlayer, playable } from '../player/player.js';
import { stageSync } from '../player/sync.js';
import { account, refreshAccount, signInDialog, paintAccountButton, api, maskEmail, avatar, onAccount } from './account.js';
import { markSignedIn, maybeOfferPasskey, resumeAddPasskey } from './passkeyui.js';
import { requireName, maybeOfferName } from './name.js';
import { renderAccount } from './accountpage.js';
import { POINTER } from './people.js';

import { openDeckSync } from './sync.js';
import { openShare } from './share.js';
import { renderAnalytics } from './analytics.js';
import { initHome } from './home.js';
import { docToJson } from '/vendor/yjs/doc.js';
import { cleanDeck, cleanCount, COUNT_MAX, labelMax, STEP_KINDS, LIMITS, DIRECTIONS } from '../player/schema.js';
import { illo } from './illo.js';
import { openMenu, closeMenu } from './menu.js';
import { KIND_INFO, KIND_GROUPS, NEW_KINDS, PREVIEW_KINDS, KIND_TEXT, kindLabel } from './kinds.js';
import { effectPicker, effectName, directionLabel } from './fxpicker.js';
import { createPeople } from './people.js';
import { captureCaret, resolveCaret, mergeLines } from './bind.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'draggable') n.draggable = !!v;
    else if (k in n && k !== 'list') n[k] = v; else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter((x) => x != null && x !== false));
  return n;
};
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const touchUi = () => matchMedia('(hover: none), (pointer: coarse)').matches;   // phones and tablets: no hover, so actions sit behind a button
const horizontal = () => matchMedia('(max-width: 900px)').matches;               // the filmstrip runs sideways on small screens
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const nice = effectName;
const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICON = {
  dup: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>'),
  del: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'),
  more: svg('<circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="19" cy="12" r="1.3" fill="currentColor"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  text: svg('<path d="M5 6h14M12 6v13M9 19h6"/>'),
  pdf: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
  left: svg('<path d="M15 6l-6 6 6 6"/>'), right: svg('<path d="M9 6l6 6-6 6"/>'),
  grip: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
  present: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 21h8M12 16v5"/>'),
};

let deck = null, sel = 0, selStep = -1, drawing = false, saveT = 0, saving = Promise.resolve();
let cloud = null;   // the open account deck: { id, role, sync, meta } (null for a deck that only lives on this device)
const blobs = new Map();   // asset id -> { blob, url }
/* multi-select in the filmstrip: slide ids (empty = nothing selected, the filmstrip behaves as before); anchorId = where a Shift range starts;
   selMode = the touch selection mode (taps toggle, checkboxes show) */
const selSet = new Set(); let anchorId = null, selMode = false;

/* ---------------- saving ---------------- */
const setSaved = (t, state = '') => { $('saved').textContent = t; $('saved').dataset.state = state; paintNudge(); };
/* signed out: say where the work is and offer the way to keep it in an account */
function paintNudge() {
  const local = !cloud && !account.email && $('saved').dataset.state === 'local';
  $('nudge').hidden = !local;
}
const CLOUD_TEXT = { saved: 'Saved', saving: 'Saving…', offline: 'Offline — changes will sync', trouble: 'Couldn’t save to your account — retrying…', error: 'Could not save', gone: '' };
let troubleDetail = '';
/* The save indicator also says how this tab is connected: "Live" while the stream to other editors is up, "Reconnecting…" when it
   dropped, plain "Saved" where there is no stream (the poll still keeps it in sync). Offline and errors always win. */
let cstate = 'saved', conn = 'off';
function paintCloud() {
  const t = cstate === 'saved' ? (conn === 'live' ? 'Live' : conn === 'reconnecting' ? 'Reconnecting…' : 'Saved') : (CLOUD_TEXT[cstate] ?? '');
  setSaved(t, cstate); $('saved').dataset.conn = conn;
  $('saved-details').hidden = cstate !== 'trouble';
}
const isBlank = () => !deck.slides.length && (!deck.title || deck.title === 'Untitled deck');
/* An account deck goes into the document at once (so it never differs from what a remote change merges with); the sync module batches the sending. */
function touch() {
  setSaved('Saving…', 'saving');
  if (cloud) { cloud.sync.local(deck); return; }
  clearTimeout(saveT); saveT = setTimeout(flush, 400);
}
async function flushCloud() { if (!cloud) return; cloud.sync.local(deck); return cloud.sync.flush(); }
function flush() {
  clearTimeout(saveT); saveT = 0;
  if (cloud) return flushCloud();
  if (!deck || isBlank()) { setSaved(''); return saving; }
  deck.updatedAt = Date.now();
  const snapshot = JSON.parse(JSON.stringify(deck));
  saving = saving.then(() => store.putDeck(snapshot)).then(() => { setSaved('Saved on this device', 'local'); }, () => setSaved('Could not save (storage full?)', 'error'));
  try { localStorage.setItem('decks:last', deck.id); } catch {}
  return saving;
}
addEventListener('pagehide', flush);
/* Never lose work silently: while a save or an import write is still pending, closing the tab asks first. */
addEventListener('beforeunload', (e) => { if (saveT || pendingWrites() || importing) { flush(); e.preventDefault(); e.returnValue = ''; } });
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

function problem(slot, title, msg) {
  $('note-img').src = `/img/illustrations/${slot}.svg`; $('note-img-l').src = `/img/illustrations/light/${slot}.svg`; $('note-h').textContent = title; $('note-msg').textContent = msg;
  $('note-ok').onclick = () => $('dlg-note').close(); $('dlg-note').showModal();
}
let toastT = 0;
function toast(msg, action) {
  const t = $('toast'); t.replaceChildren(msg, ...(action ? [' ', el('button', { class: 'btn sm' + (action.primary ? ' primary' : ''), type: 'button', text: action.label, onclick: () => { action.run(); t.classList.remove('on'); } })] : []));
  t.style.pointerEvents = action ? 'auto' : 'none'; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), action ? action.ms || 7000 : 3200);
}
/* An edit this person can take back with one press: `apply` changes the deck, `revert` puts it back by hand. On an account deck the
   change is one Yjs transaction on this person's own undo stack, so Undo reverts exactly it (and never anybody else's edits); if
   they did something else since (or the deck is only on this device) `revert` restores the previous values instead. */
function undoable(message, apply, revert) {
  const sy = cloud?.sync;
  sy?.undo.stopCapturing();
  apply(); touch(); renderAll();
  sy?.undo.stopCapturing();
  const depth = sy ? sy.undo.undoStack.length : -1;
  toast(message, { label: 'Undo', primary: true, ms: 12000, run: async () => {
    if (sy && cloud?.sync === sy && sy.undo.undoStack.length === depth) { sy.undo.undo(); await applyRemote(); renderAll(); return; }
    revert(); touch(); renderAll();
  } });
}
/* a polite screen-reader message (the same words are fine to repeat, so clear first) */
function announce(msg) { const a = $('announce'); a.textContent = ''; setTimeout(() => { a.textContent = msg; }, 30); }

/* ---------------- deck open / new ---------------- */
function setTitleUI() {
  const t = deck.title || 'Untitled deck';
  $('title-text').textContent = t; $('title-btn').setAttribute('aria-label', `Deck menu: ${t}`); $('title-btn').title = t;
  document.title = deck.title && deck.title !== 'Untitled deck' ? `${deck.title} · Decks` : 'Decks · present your slides like a launch film';
}
async function openDeck(raw) {
  upgrade?.ac.abort();
  let d;
  try { d = cleanDeck(raw, { local: true }); } catch (e) { problem('import-failed', 'That deck could not be opened', `Its saved data is malformed (${e.message}). It was left untouched.`); return false; }
  deck = d; sel = 0; selStep = -1;
  for (const b of blobs.values()) URL.revokeObjectURL(b.url);
  blobs.clear();
  const used = new Set(deck.slides.map((s) => s.asset).filter(Boolean));
  for (const aid of Object.keys(deck.assets)) {
    const rec = await store.getAsset(deck.id, aid);
    if (rec) blobs.set(aid, { blob: rec.blob, url: URL.createObjectURL(rec.blob) });
    // An image no slide uses is left over from a deleted slide. Never delete it just because THIS tab's copy of the deck does not
    // list it: another tab may be importing or editing this deck and not have saved yet (that race lost slide images). Only
    // records stamped more than a day ago go, and unstamped (older) records stay.
    if (!used.has(aid)) { delete deck.assets[aid]; if (rec?.at && Date.now() - rec.at > 86400_000) await store.deleteAsset(deck.id, aid); }
  }
  const lost = deck.slides.filter((s) => s.type === 'image' && !blobs.has(s.asset)).length;
  $('title').value = deck.title === 'Untitled deck' ? '' : deck.title; setTitleUI();
  if (!cloud) { try { localStorage.setItem('decks:last', deck.id); } catch {} }
  renderAll();
  if (lost) toast(`${lost} slide${lost === 1 ? ' has' : 's have'} lost ${lost === 1 ? 'its' : 'their'} image on this device. Re-import the PDF to restore ${lost === 1 ? 'it' : 'them'}.`);
  return true;
}
const freshDeck = () => (account.email ? newCloudDeck() : openDeck(newDeck()));

/* ---------------- rendering ---------------- */
const cur = () => deck?.slides[sel];   // null once the deck is left: a live-stream event can still arrive then
const urlOf = (aid) => blobs.get(aid)?.url || '';

function renderAll() {
  const has = deck.slides.length > 0;
  $('empty').hidden = has; $('work').hidden = !has;
  ['btn-present', 'btn-present-menu'].forEach((id) => { $(id).disabled = !has; });
  renderStrip(); renderStage(); renderPanel();
}

function thumbFor(sl) {
  if (sl.type === 'pending') return el('span', { class: 'pending-thumb' }, el('b', { text: `Page ${sl.page ?? ''}` }), el('span', { text: 'Not imported' }));
  if (sl.type === 'image' && !blobs.has(sl.asset)) return el('span', { class: 'missing', text: 'Image missing' });
  if (sl.type === 'image') return el('img', { src: urlOf(sl.asset), alt: '', decoding: 'async', draggable: false });
  const c = el('canvas', { width: 320, height: 180 }), th = themeOf(deck, sl);
  const paint = () => drawStatement(c, sl, th);
  paint(); loadFont(th.font).then(paint);
  c.dataset.sid = sl.id;
  return c;
}

/* ---- the filmstrip: thumbnails with their own actions, "+" tiles to add, drag or Alt+arrows to reorder ---- */
let dragFrom = -1, dragIds = null, dropAt = -1, scrollRaf = 0, pointer = { x: 0, y: 0 };
const arriving = new Set(), arrivingSteps = new Set();   // slides / steps another person just added or moved: they fade in gently

function slideLabel(sl, i) { return `Slide ${i + 1}${sl.title ? ': ' + sl.title : sl.type === 'pending' ? `: page ${sl.page ?? ''} not imported` : sl.type === 'statement' ? ': ' + (sl.lines?.[0] || 'statement').replace(/\*/g, '') : ''}`; }

function renderStrip() {
  const list = $('strip'); list.replaceChildren();
  const n = deck.slides.length;
  deck.slides.forEach((sl, i) => {
    const badges = [];
    if (i > 0 && sl.transition?.effect && sl.transition.effect !== 'none') badges.push(el('span', { class: 'sl-b', text: nice(sl.transition.effect) }));
    if (sl.steps?.length) badges.push(el('span', { class: 'sl-b', text: `${sl.steps.length} focus` }));
    if (sl.lo && !upgrade) badges.push(el('span', { class: 'sl-b', title: 'Low-resolution preview: choose the same PDF again to finish', text: 'Low-res' }));
    const btn = el('button', { class: 'sl-btn', type: 'button', role: 'option', 'aria-selected': 'false', 'aria-label': slideLabel(sl, i), onclick: (e) => { if (!touchDragged) clickSlide(i, e); } },
      el('span', { class: 'sl-thumb' }, thumbFor(sl)),
      el('span', { class: 'sl-meta' }, el('span', { class: 'sl-n', text: i + 1 }), el('span', { class: 'sl-t', text: sl.title || (sl.type === 'statement' ? (sl.lines?.[0] || '').replace(/\*/g, '') : '') }), ...badges));
    const li = el('li', { class: 'sl' + (arriving.has(sl.id) ? ' arrive' : ''), role: 'presentation', 'data-sid': sl.id, draggable: !touchUi(), 'aria-current': i === sel ? 'true' : null }, btn,
      el('span', { class: 'sl-check', 'aria-hidden': 'true' }),
      el('span', { class: 'sl-grip', 'aria-hidden': 'true', title: 'Drag to reorder' }),
      el('span', { class: 'sl-acts' },
        iconBtn('dup', `Duplicate slide ${i + 1}`, () => dup(i)),
        iconBtn('del', `Delete slide ${i + 1}`, () => del(i), 'danger')),
      el('button', { class: 'sl-more ib', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Actions for slide ${i + 1}`, onclick: (e) => slideSheet(e.currentTarget, i) }),
      el('button', { class: 'ins', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Add a slide before slide ${i + 1}`, title: 'Add a slide here', onclick: (e) => addMenu(e.currentTarget, i) }));
    li.querySelector('.sl-check').innerHTML = svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'); li.querySelector('.sl-grip').innerHTML = ICON.grip; li.querySelector('.sl-more').innerHTML = ICON.more; li.querySelector('.ins').innerHTML = `<span>${ICON.plus}</span>`;
    li.addEventListener('dragstart', (e) => { dragFrom = i; dragIds = selSet.size > 1 && selSet.has(sl.id) ? deck.slides.filter((x) => selSet.has(x.id)).map((x) => x.id) : null; if (dragIds) $('strip').querySelectorAll('.sl.multi').forEach((n) => n.classList.add('dragging')); li.classList.add('dragging'); list.classList.add('is-dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); scrollLoop(); });
    li.addEventListener('dragend', endDrag);
    li.addEventListener('dragover', (e) => { if (dragFrom < 0) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; pointer = { x: e.clientX, y: e.clientY }; showDrop(li, i, e.clientX, e.clientY); });
    li.addEventListener('drop', (e) => { if (dragFrom < 0) return; e.preventDefault(); e.stopPropagation(); showDrop(li, i, e.clientX, e.clientY); dropNow(); });
    li.addEventListener('contextmenu', (e) => { if (touchUi()) e.preventDefault(); });
    touchDrag(li, i);
    list.appendChild(li);
  });
  const add = el('li', { class: 'sl-add' }, el('button', { class: 'sl-addbtn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Add a slide at the end', onclick: (e) => addMenu(e.currentTarget, n) }, el('span', { class: 'plus' }), el('span', { class: 'lbl', text: 'Add slide' })));
  add.querySelector('.plus').innerHTML = ICON.plus;
  add.addEventListener('dragover', (e) => { if (dragFrom < 0) return; e.preventDefault(); pointer = { x: e.clientX, y: e.clientY }; clearDrop(); add.classList.add('drop-before'); dropAt = n; });
  add.addEventListener('drop', (e) => { if (dragFrom < 0) return; e.preventDefault(); dropNow(); });
  list.appendChild(add);
  list.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  paintSel();
  people.afterStrip();
}
function iconBtn(kind, label, run, extra = '') {
  const b = el('button', { class: 'ib ' + extra, type: 'button', 'aria-label': label, title: label.replace(/ slide \d+$/, ''), onclick: (e) => { e.stopPropagation(); run(); } });
  b.innerHTML = ICON[kind]; return b;
}

function clearDrop() { $('strip').querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after')); }
function showDrop(li, i, x, y) {
  const r = li.getBoundingClientRect(), after = horizontal() ? x > r.left + r.width / 2 : y > r.top + r.height / 2;
  clearDrop(); li.classList.add(after ? 'drop-after' : 'drop-before'); dropAt = i + (after ? 1 : 0);
}
function dropNow() { const f = dragFrom, t = dropAt, ids = dragIds; endDrag(); if (f >= 0 && t >= 0) { if (ids) moveGroup(ids, t); else move(f, f < t ? t - 1 : t, 'drag'); } }
function endDrag() { dragFrom = -1; dragIds = null; dropAt = -1; cancelAnimationFrame(scrollRaf); scrollRaf = 0; clearDrop(); $('strip').classList.remove('is-dragging'); $('strip').querySelectorAll('.dragging, .lifting').forEach((n) => n.classList.remove('dragging', 'lifting')); }
/* scroll the filmstrip while a dragged slide is held near its edge */
function scrollLoop() {
  const box = horizontal() ? $('strip').parentElement : $('strip').parentElement, r = box.getBoundingClientRect(), h = horizontal(), edge = 56;
  const step = () => {
    if (dragFrom < 0) return;
    const p = h ? pointer.x : pointer.y, lo = h ? r.left : r.top, hi = h ? r.right : r.bottom;
    const v = p < lo + edge ? -Math.ceil((lo + edge - p) / 4) : p > hi - edge ? Math.ceil((p - (hi - edge)) / 4) : 0;
    if (v) { if (h) box.scrollLeft += v; else box.scrollTop += v; }
    scrollRaf = requestAnimationFrame(step);
  };
  scrollRaf = requestAnimationFrame(step);
}

/* Press and hold (about 0.4 s) a thumbnail on a phone, then drag it where it should go. */
let touchDragged = false;
function touchDrag(li, i) {
  let timer = 0, on = false, sx = 0, sy = 0, moved = false;
  li.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || !touchUi() || e.target.closest('.sl-more')) return;
    const t = e.touches[0]; sx = t.clientX; sy = t.clientY; clearTimeout(timer);
    moved = false; timer = setTimeout(() => { on = true; dragFrom = i; dragIds = selSet.size > 1 && selSet.has(deck.slides[i]?.id) ? deck.slides.filter((x) => selSet.has(x.id)).map((x) => x.id) : null; li.classList.add('lifting'); $('strip').classList.add('is-dragging'); navigator.vibrate?.(12); pointer = { x: sx, y: sy }; scrollLoop(); announce(`Dragging slide ${i + 1}. Move your finger to a new place and let go.`); }, 400);
  }, { passive: true });
  li.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (!on) { if (Math.hypot(t.clientX - sx, t.clientY - sy) > 8) clearTimeout(timer); return; }
    e.preventDefault(); moved = true; pointer = { x: t.clientX, y: t.clientY };
    const under = document.elementFromPoint(t.clientX, t.clientY)?.closest('.sl, .sl-add');
    if (!under) return;
    if (under.classList.contains('sl-add')) { clearDrop(); under.classList.add('drop-before'); dropAt = deck.slides.length; }
    else showDrop(under, [...$('strip').children].indexOf(under), t.clientX, t.clientY);
  }, { passive: false });
  const end = (commit) => {
    clearTimeout(timer); if (!on) return; on = false; touchDragged = true; setTimeout(() => { touchDragged = false; }, 400);
    if (commit && moved) dropNow(); else { endDrag(); if (commit) { selMode = true; toggleSel(i, true); } }   // held and let go without moving: selection mode
  };
  li.addEventListener('touchend', () => end(true)); li.addEventListener('touchcancel', () => end(false));
}

/* the menus that add a slide, and the phone sheet with the other slide actions */
function addMenu(anchor, at) {
  const n = deck.slides.length, srcIdx = clamp(at - 1, 0, n - 1);
  openMenu(anchor, [
    { label: 'Statement slide', icon: ICON.text, onSelect: () => addStatement(at) },
    { label: 'Import PDF pages here', icon: ICON.pdf, onSelect: () => pickPdf({ at }) },
    { label: 'Duplicate this slide', icon: ICON.dup, disabled: !n, onSelect: () => dup(srcIdx, at) },
  ], { label: 'Add a slide', sheet: touchUi() });
}
function slideSheet(anchor, i) {
  const n = deck.slides.length;
  openMenu(anchor, [
    { label: 'Duplicate', icon: ICON.dup, onSelect: () => dup(i) },
    { label: 'Delete', icon: ICON.del, danger: true, onSelect: () => del(i) },
    { label: 'Move left', icon: ICON.left, disabled: i === 0, onSelect: () => move(i, i - 1, 'sheet') },
    { label: 'Move right', icon: ICON.right, disabled: i >= n - 1, onSelect: () => move(i, i + 1, 'sheet') },
  ], { label: `Slide ${i + 1}`, sheet: true });
}

const ro = new ResizeObserver(() => { $('stage').style.setProperty('--u', $('stage').clientHeight / 100 + 'px'); previewFocus?.layout(); });
ro.observe($('stage'));

function renderStage() {
  const sl = cur(), content = $('content'), ov = $('ov');
  $('stage').dataset.sid = sl?.id || '';
  stopPreview();
  content.replaceChildren(); ov.replaceChildren();
  if (!sl) return;
  if (sl.type === 'image' && !blobs.has(sl.asset)) {
    content.appendChild(el('div', { class: 'missing big', role: 'img', 'aria-label': 'Missing image' }, el('b', { text: "This slide's image is missing" }), el('span', { text: 'It is no longer stored on this device. Re-import the PDF to restore it, or delete this slide.' })));
    ov.className = 'ov';
  } else if (sl.type === 'pending') {
    const busy = retrying.has(sl.id), have = !!sessionFiles.get(sl.src);
    content.appendChild(el('div', { class: 'missing big pending-note', role: 'group', 'aria-label': `Page ${sl.page} was not imported` }, el('b', { text: `Page ${sl.page} couldn't be imported` }),
      el('span', { text: have ? 'It took too long to draw. The other pages were imported.' : 'It took too long to draw. Choose the same PDF again to retry it.' }),
      el('span', { class: 'row' }, el('button', { class: 'btn primary', type: 'button', id: 'pending-retry', text: busy ? 'Retrying…' : have ? 'Retry' : 'Choose the PDF…', disabled: busy, onclick: () => retryPending(sl.id) }),
        el('button', { class: 'btn', type: 'button', text: 'Delete slide', onclick: () => del(sel) }))));
    ov.className = 'ov';
  } else if (sl.type === 'image') {
    content.appendChild(el('img', { src: urlOf(sl.asset), alt: sl.title || `Slide ${sel + 1}`, draggable: false }));
    renderOverlay();
  } else if (sl.type === 'statement') {
    const th = themeOf(deck, sl); loadFont(th.font);
    const s = statementEl(sl, th); s.querySelectorAll('.dk-ln').forEach((l) => l.classList.add('on')); content.appendChild(s);
    renderOverlay();
  }
  drawHint();
  syncTool(); syncPresence(); people.afterStage();
}

function drawHint() {
  const sl = cur(); if (!sl) return;
  $('draw-hint').textContent = sl.type === 'pending' ? '' : sl.type === 'image'
    ? (drawing ? 'Drag on the slide to draw a focus step. Esc cancels.' : 'Click a focus step to edit it. Press D, or choose Draw focus step on the slide, to add one.')
    : (drawing ? 'Each line appears on its own when you advance. Wrap a word in *stars* to colour it. Drag on the slide to draw a focus step after the lines. Esc cancels.' : 'Each line appears on its own when you advance. Wrap a word in *stars* to colour it. Press D to draw a focus step.');
}

function renderOverlay() {
  const sl = cur(), ov = $('ov'); ov.replaceChildren();
  ov.className = 'ov' + (drawing && (sl.type === 'image' || sl.type === 'statement') ? ' draw' : '');
  for (const h of sl.hotspots || []) ov.appendChild(el('div', { class: 'hs-mark', style: pos(h), title: h.url }));
  (sl.steps || []).forEach((st, k) => {
    if (!STEP_KINDS.includes(st.kind)) return;   // a step from a newer version: kept in the deck, not shown here
    const b = el('button', {
      type: 'button', class: `stepbox k-${st.kind} ${st.kind === 'spotlight' ? 'spot' : ''} ${k === selStep ? 'sel' : ''} ${arrivingSteps.has(k) ? 'arrive' : ''}`, style: pos(st.rect),
      'aria-label': `Focus step ${k + 1}, ${kindLabel(st.kind)}. Arrow keys move it, shift and arrows resize, Delete removes.`,
      onclick: (e) => { e.stopPropagation(); selectStep(k, false); },
      onkeydown: (e) => stepKey(e, k),
    }, el('b', { text: k + 1 }));
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    ov.appendChild(b);
  });
}
const pos = (r) => `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`;

function stepKey(e, k) {
  const st = cur().steps[k], r = st.rect, d = 0.01;
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); delStep(k); return; }
  const dir = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key]; if (!dir) return;
  e.preventDefault();
  if (e.shiftKey) { r.w = clamp(r.w + dir[0], 0.02, 1 - r.x); r.h = clamp(r.h + dir[1], 0.02, 1 - r.y); }
  else { r.x = clamp(r.x + dir[0], 0, 1 - r.w); r.y = clamp(r.y + dir[1], 0, 1 - r.h); }
  touch(); renderOverlay(); $('ov').querySelectorAll('.stepbox')[k]?.focus();
}

/* The tool switch on the stage: Select (default, nothing is drawn by accident) or Draw focus step (D). The chosen tool stays until it is changed (the buttons, V or D).
   V, D and Esc (which only cancels a drag in progress) work when nobody is typing and no dialog or menu is open. */
const TOOL_DRAW = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5.5" width="13" height="13" rx="2" stroke-dasharray="3 2.4"/><path d="M19 3.5v6M16 6.5h6"/></svg>';
const tools = el('div', { class: 'tools', id: 'tools', role: 'group', 'aria-label': 'Slide tool', hidden: true });
const toolBtn = (id, label, tip, icon, onclick) => { const b = el('button', { type: 'button', class: 'tool', id, 'aria-pressed': 'false', 'aria-label': tip, title: tip, onclick }, el('span', { class: 'tool-i', 'aria-hidden': 'true' }), el('span', { text: label })); b.firstChild.innerHTML = icon; return b; };   // icons are static strings from this file and people.js
const bSelect = toolBtn('tool-select', 'Select', 'Select (V)', POINTER, () => setTool('select'));
const bDraw = toolBtn('tool-draw', 'Draw', 'Draw focus step (D)', TOOL_DRAW, () => setTool('draw'));
tools.append(bSelect, bDraw);
$('stage').append(tools);
let abortDraw = () => false;   // cancels a drag in progress; true when there was one
const toolOn = () => !!deck && ['image', 'statement'].includes(cur()?.type) && !$('app').hidden;
function syncTool() {
  tools.hidden = !toolOn();
  bSelect.setAttribute('aria-pressed', String(!drawing)); bDraw.setAttribute('aria-pressed', String(drawing));
  $('ov').classList.toggle('draw', drawing && toolOn());
}
function setTool(mode) {
  const want = mode === 'draw'; if (!want) abortDraw();
  drawing = want; syncTool();
  if (cur() && cur().type !== 'pending') { renderOverlay(); drawHint(); }
}

/* drawing a focus box */
{
  const ov = $('ov'); let start = null, tmp = null;
  abortDraw = () => { const was = !!start; start = null; tmp?.remove(); tmp = null; return was; };
  const norm = (e) => { const r = ov.getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) }; };
  ov.addEventListener('pointerdown', (e) => {
    if (!drawing || !['image', 'statement'].includes(cur()?.type) || e.target !== ov || e.button) return;
    start = norm(e); ov.setPointerCapture(e.pointerId); tmp = el('div', { class: 'stepbox tmp', style: pos({ ...start, w: 0, h: 0 }) }); ov.appendChild(tmp);
  });
  ov.addEventListener('pointermove', (e) => {
    if (!start) return; const p = norm(e);
    tmp.style.cssText = pos({ x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) });
  });
  const end = (e) => {
    if (!start) return; const p = norm(e), r = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
    start = null; tmp?.remove(); tmp = null;
    if (r.w > 0.03 && r.h > 0.03) addStep(r); else renderOverlay();
  };
  ov.addEventListener('pointerup', end); ov.addEventListener('pointercancel', () => { start = null; tmp?.remove(); });
}

$('stage').addEventListener('dragstart', (e) => e.preventDefault());   // a drag on the slide in Select is not a drag of the slide's picture or text (the page would take it as a file drop)
$('stage').addEventListener('click', (e) => { if (!drawing && selStep >= 0 && !e.target.closest('.stepbox, .tools')) selectStep(-1); });   // Select: an empty click deselects

/* A short live preview of a step kind on the stage (hover or pick a kind, or select a step). */
let previewFocus = null, previewTok = 0, previewT = 0;
function stopPreview() { previewTok++; clearTimeout(previewT); previewFocus?.destroy(); previewFocus = null; $('edfs').replaceChildren(); }
async function previewStep(k, kind) {
  stopPreview(); const tok = previewTok, sl = cur(), st = sl?.steps?.[k];
  if (!st || !PREVIEW_KINDS.includes(kind)) return;
  const m = await import('../player/focus.js'); if (tok !== previewTok) return;
  const step = { ...st, kind }, tones = await m.tones(sl.type === 'image' ? urlOf(sl.asset) : '', [step]); if (tok !== previewTok) return;
  const host = $('edfs');
  const f = previewFocus = m.createFocus(host, { reduced: reduced(), accent: themeOf(deck, sl).accent, source: () => $('content').firstElementChild });
  f.build([step], sl.type === 'statement' ? [themeOf(deck, sl).bg] : tones);
  const reveal = kind === 'reveal';
  f.update(0, -1, true); host.offsetWidth;
  // pulse and count-up take a few seconds to play out; the others are done in about two
  previewT = setTimeout(() => { f.update(reveal ? 1 : 0, reveal ? -1 : 0); previewT = setTimeout(() => { if (tok === previewTok) stopPreview(); }, reveal ? 2200 : kind === 'pulse' ? 5600 : kind === 'note' || kind === 'stamp' ? 3600 : 2800); }, 450);
}

/* ---------------- the side panel ---------------- */
const field = (label, input) => el('label', { class: 'field' }, el('span', { text: label }), input);
const seg = (opts, value, on) => el('div', { class: 'seg', role: 'group' }, ...opts.map(([v, t]) => el('button', { type: 'button', text: t, 'aria-pressed': String(v === value), onclick: (e) => { on(v); e.currentTarget.parentElement.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(opts[i][0] === v))); } })));
const sec = (title, ...kids) => el('section', { class: 'sec' }, el('h2', { text: title }), ...kids);

/* Transition length: a slider over a list of values with finer steps at the short end (0.2 to 10 s). */
const MS = [...Array.from({ length: 9 }, (_, i) => 200 + i * 100), ...Array.from({ length: 10 }, (_, i) => 1200 + i * 200), ...Array.from({ length: 14 }, (_, i) => 3500 + i * 500)];
const msIndex = (ms) => MS.reduce((b, v, i) => (Math.abs(v - ms) < Math.abs(MS[b] - ms) ? i : b), 0);
const fmtS = (ms) => (Math.round(ms / 10) / 100).toString().replace(/^(\d+)$/, '$1.0') + ' s';

function renderPanel() {
  const p = $('panel'); p.replaceChildren();
  const sl = cur(); if (!sl) { p.appendChild(el('p', { class: 'muted', text: 'Import a PDF or add a statement slide to start.' })); return; }

  if (sl.type === 'pending') {
    p.appendChild(sec('Page not imported', el('p', { class: 'muted small', text: `Page ${sl.page} of the PDF could not be drawn in time, so the import carried on without it. Retry reads that page again from the same file.` }),
      el('button', { class: 'btn sm', type: 'button', id: 'pending-retry-panel', text: retrying.has(sl.id) ? 'Retrying…' : 'Retry this page', disabled: retrying.has(sl.id), onclick: () => retryPending(sl.id) })));
  } else if (sl.type === 'image') {
    if (sl.lo && !upgrade) p.appendChild(sec('Low resolution', el('p', { class: 'muted small', text: 'This slide is a quick preview. The full-quality version was not finished.' }), el('button', { class: 'btn sm', type: 'button', id: 'lowres-fix', text: 'Re-import for full quality', onclick: () => pickPdf() })));
    p.appendChild(sec('Slide', field('Title (used as alt text)', el('input', { type: 'text', 'data-fid': 'title', value: sl.title || '', maxLength: 140, oninput: (e) => { sl.title = e.target.value; touch(); updateStripLabel(); } }))));
  } else {
    const ta = el('textarea', { 'data-fid': 'lines', value: (sl.lines || []).join('\n'), rows: 5, 'aria-describedby': 'st-help', oninput: (e) => { sl.lines = e.target.value.split('\n').map((l) => l.trim()).filter(Boolean); touch(); refreshStatement(); } });
    const th = themeOf(deck, sl);
    p.appendChild(sec('Statement',
      field('Lines (one per advance)', ta), el('p', { id: 'st-help', class: 'muted small', text: 'Wrap a word in *stars* to colour it with the accent.' }),
      el('div', { class: 'row' }, seg([['left', 'Left'], ['center', 'Centre']], sl.align || 'left', (v) => { sl.align = v; touch(); refreshStatement(); }),
        seg([['m', 'M'], ['l', 'L'], ['xl', 'XL']], sl.size || 'l', (v) => { sl.size = v; touch(); refreshStatement(); })),
      el('div', { class: 'field' }, el('span', { text: 'Look' }), el('div', { class: 'presets' }, ...PRESETS.map((pr) => el('button', {
        type: 'button', class: 'preset', title: pr.name, 'aria-label': `${pr.name} look`, 'aria-pressed': String(pr.name === th.name && pr.bg === th.bg),
        style: `background:${pr.bg};color:${pr.ink};font-family:"${pr.font}",sans-serif`, onclick: () => { sl.theme = { ...pr }; loadFont(pr.font); touch(); renderPanel(); refreshStatement(); },
      }, el('span', { 'aria-hidden': 'true', text: 'Aa' }), el('span', { style: `color:${pr.accent}`, 'aria-hidden': 'true', text: '.' }))))),
      el('button', { class: 'btn sm', type: 'button', text: 'Use this look for every statement', onclick: () => { deck.theme = { ...themeOf(deck, sl) }; deck.slides.forEach((s) => { if (s.type === 'statement') delete s.theme; }); touch(); renderStrip(); renderStage(); toast('Look applied to all statement slides'); } })));
  }

  // transition
  const first = sel === 0, tr = sl.transition || (sl.transition = { effect: 'fade', duration: 1300 });
  const range = el('input', { type: 'range', min: 0, max: MS.length - 1, step: 1, value: msIndex(tr.duration || 1300), 'aria-label': 'Transition length', disabled: first || tr.effect === 'none' });
  const dur = el('output', { class: 'dur', text: fmtS(tr.duration || 1300), for: 'tr-len' }); range.id = 'tr-len';
  range.setAttribute('aria-valuetext', fmtS(tr.duration || 1300));
  range.oninput = () => { tr.duration = MS[+range.value]; dur.textContent = fmtS(tr.duration); range.setAttribute('aria-valuetext', dur.textContent); touch(); };
  const picker = effectPicker({
    effect: tr.effect, direction: tr.direction, disabled: first,
    onChange: (effect, direction) => { tr.effect = effect; if (direction) tr.direction = direction; else delete tr.direction; range.disabled = effect === 'none'; touch(); renderStrip(); },
  });
  p.appendChild(sec('Transition into this slide',
    first ? el('p', { class: 'muted small', text: 'The first slide has no slide before it. Select another slide to set how it arrives.' }) : null,
    picker.root,
    el('div', { class: 'applyall' }, el('button', { class: 'btn sm', type: 'button', id: 'apply-fx', text: 'Apply to all slides', disabled: first || deck.slides.length < 2, title: 'Use this effect on every slide except the first', onclick: () => applyAll('effect') })),
    el('div', { class: 'field' }, el('span', { text: 'Length' }), el('div', { class: 'row' }, range, dur),
      el('div', { class: 'applyall' }, el('button', { class: 'btn sm', type: 'button', id: 'apply-len', text: 'Apply to all', disabled: first || deck.slides.length < 2, title: 'Use this length on every slide except the first', onclick: () => applyAll('length') }))),
    el('button', { class: 'btn', type: 'button', id: 'btn-preview', text: 'Preview with previous slide', disabled: first, onclick: previewTransition }),
    el('p', { class: 'muted small', text: 'Going back is always a quick fade. With reduced motion on, every transition is a short crossfade.' })));

  if (sl.type === 'image' || sl.type === 'statement') {
    const list = el('ol', { class: 'steps', id: 'steps' });
    p.appendChild(sec('Focus steps',
      el('p', { class: 'muted small', text: sl.type === 'statement' ? 'After the last line, each advance plays the next step.' : 'Each advance moves to the next step, then back to the whole slide.' }),
      el('div', { class: 'row' }, el('button', { class: 'btn sm', type: 'button', text: 'Add step', onclick: () => addStep({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }) }), el('span', { class: 'muted small', text: 'Or use Draw focus step on the slide (D).' })), list));
    renderSteps();
  }

  const notes = el('textarea', { 'data-fid': 'notes', value: sl.notes || '', rows: 6, maxLength: LIMITS.notes, placeholder: 'Only you see these, in the presenter view.', oninput: (e) => { sl.notes = e.target.value; touch(); } });
  p.appendChild(sec('Speaker notes', notes, el('p', { class: 'muted small', text: cloud ? 'Only people who can edit this deck see notes. Viewers never do.' : 'Notes stay on this device.' })));
  people.afterPanel();
}

/* A step changed kind: it keeps what it can (the caption) and gets what the new kind needs (a count-up's numbers, a note's or stamp's text). */
function setKind(st, id) {
  const was = KIND_TEXT[st.kind];
  if (was && st.label === was.fallback) st.label = '';   // the text a note or stamp started with is not a caption for the next kind
  st.kind = id;
  if (KIND_TEXT[id] && !st.label) st.label = KIND_TEXT[id].fallback;
  if (st.label) st.label = st.label.slice(0, labelMax(id));
  if (id === 'countup') st.count = cleanCount(st.count); else delete st.count;
}
/* A count-up's numbers: from, to, decimals, and a prefix and suffix ($, %, k, ...). Typed values are kept within the limits as you type. */
function countFields(st, k) {
  const c = st.count || (st.count = cleanCount());
  const num = (key, label, lo, hi, step) => el('label', { class: 'cf' }, el('span', { text: label }),
    el('input', { type: 'number', value: c[key], min: lo, max: hi, step, inputMode: 'decimal', 'aria-label': `Count ${label.toLowerCase()} for step ${k + 1}`, onfocus: () => selectStep(k, false),
      oninput: (e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) { c[key] = key === 'decimals' ? Math.round(clamp(v, 0, 3)) : clamp(v, lo, hi); touch(); } } }));
  const txt = (key, label, hint) => el('label', { class: 'cf' }, el('span', { text: label }),
    el('input', { type: 'text', value: c[key], maxLength: 8, placeholder: hint, 'aria-label': `Count ${label.toLowerCase()} for step ${k + 1}`, onfocus: () => selectStep(k, false), oninput: (e) => { c[key] = e.target.value; touch(); } }));
  return el('div', { class: 'count', role: 'group', 'aria-label': `Numbers for step ${k + 1}` }, num('from', 'From', -COUNT_MAX, COUNT_MAX, 'any'), num('to', 'To', -COUNT_MAX, COUNT_MAX, 'any'), num('decimals', 'Decimals', 0, 3, 1), txt('prefix', 'Before', '$'), txt('suffix', 'After', '%'));
}

function renderSteps() {
  const list = $('steps'); if (!list) return; const sl = cur(); list.replaceChildren();
  sl.steps = sl.steps || [];
  sl.steps.forEach((st, k) => {
    const known = STEP_KINDS.includes(st.kind);
    const kindBtn = (id) => {
      const b = el('button', { type: 'button', class: 'kind', 'data-kind': id, 'aria-pressed': String(id === st.kind), title: KIND_INFO[id].tip,
        onclick: () => { setKind(st, id); touch(); renderSteps(); renderOverlay(); selectStep(k, false); previewStep(k, id); } },
      el('span', { class: 'ki', 'aria-hidden': 'true' }), el('span', { class: 'kl', text: KIND_INFO[id].label }), NEW_KINDS.includes(id) ? el('span', { class: 'kn', text: 'New' }) : null);
      b.querySelector('.ki').innerHTML = KIND_INFO[id].icon;
      b.addEventListener('pointerenter', () => { if (k === selStep) previewStep(k, id); });
      b.addEventListener('focus', () => { if (k === selStep) previewStep(k, id); });
      return b;
    };
    const picker = known ? el('div', { class: 'kinds', role: 'group', 'aria-label': `How step ${k + 1} looks` },
      ...KIND_GROUPS.map((g) => el('div', { class: 'kgroup', role: 'group', 'aria-label': g.name }, el('span', { class: 'kg', 'aria-hidden': 'true', text: g.name }), el('div', { class: 'kg-row' }, ...g.kinds.map(kindBtn))))) : null;
    const li = el('li', { class: 'step' + (k === selStep ? ' sel' : '') + (known ? '' : ' unknown') },
      el('div', { class: 'head' },
        el('span', { class: 'num k-' + st.kind, text: k + 1 }),
        el('span', { class: 'kname', text: known ? kindLabel(st.kind) : 'Unsupported step (kept)' }),
        el('span', { style: 'flex:1' }),
        el('button', { class: 'iconbtn', type: 'button', 'aria-label': `Move step ${k + 1} earlier`, disabled: k === 0, text: '↑', onclick: () => moveStep(k, k - 1) }),
        el('button', { class: 'iconbtn', type: 'button', 'aria-label': `Move step ${k + 1} later`, disabled: k === sl.steps.length - 1, text: '↓', onclick: () => moveStep(k, k + 1) }),
        el('button', { class: 'iconbtn', type: 'button', 'aria-label': `Delete step ${k + 1}`, text: '✕', onclick: () => delStep(k) })),
      picker,
      known ? el('input', { type: 'text', 'data-fid': 'step' + k, value: st.label || '', placeholder: KIND_TEXT[st.kind]?.hint || 'Caption (optional)', maxLength: labelMax(st.kind), 'aria-label': `${KIND_TEXT[st.kind]?.label || 'Caption'} for step ${k + 1}`, onfocus: () => selectStep(k, false), oninput: (e) => { st.label = e.target.value; touch(); } }) : null,
      known && st.kind === 'countup' ? countFields(st, k) : null);
    li.addEventListener('click', () => { if (selStep !== k) selectStep(k, false); });
    list.appendChild(li);
  });
  if (!sl.steps.length) list.appendChild(el('li', { class: 'muted small', text: 'No focus steps yet.' }));
  people.afterPanel();
}

function updateStripLabel() { renderStrip(); }
let refT = 0;
function refreshStatement() { renderStage(); clearTimeout(refT); refT = setTimeout(renderStrip, 250); }

/* ---------------- actions ---------------- */
function select(i, o = {}) { if (!o.keepSel && (selSet.size || selMode)) { selSet.clear(); selMode = false; } sel = clamp(i, 0, deck.slides.length - 1); selStep = -1; renderStrip(); renderStage(); renderPanel(); }
function selectStep(k, rerender = true) {
  const changed = selStep !== k; selStep = k; renderOverlay();
  const items = $('steps')?.children; if (items) [...items].forEach((li, n) => li.classList.toggle('sel', n === k));
  if (changed) { const st = cur().steps?.[k]; if (st && PREVIEW_KINDS.includes(st.kind)) previewStep(k, st.kind); else stopPreview(); }
}
function addStep(rect) { const sl = cur(); sl.steps.push({ kind: 'zoom', rect }); selStep = sl.steps.length - 1; touch(); renderOverlay(); renderSteps(); renderStrip(); }
function delStep(k) { cur().steps.splice(k, 1); selStep = -1; stopPreview(); touch(); renderOverlay(); renderSteps(); renderStrip(); }
function moveStep(a, b) { const s = cur().steps; s.splice(b, 0, s.splice(a, 1)[0]); selStep = b; touch(); renderOverlay(); renderSteps(); }


/* ---- multi-select: Shift-click a range, Ctrl/Cmd-click toggles, Ctrl/Cmd+A all, Esc clears, Shift+arrows extend ---- */
const anchorIdx = () => { const k = deck.slides.findIndex((s) => s.id === anchorId); return k >= 0 ? k : sel; };
function paintSel() {
  const strip = $('strip'), bar = $('selbar');
  for (const id of [...selSet]) if (!deck.slides.some((s) => s.id === id)) selSet.delete(id);   // a slide somebody else deleted
  const on = selSet.size > 0 || selMode;
  strip.classList.toggle('selecting', on);
  strip.querySelectorAll('.sl').forEach((li) => {
    const picked = selSet.has(li.dataset.sid);
    li.classList.toggle('multi', picked);
    li.querySelector('.sl-btn')?.setAttribute('aria-selected', String(picked || (!selSet.size && li.getAttribute('aria-current') === 'true')));
  });
  bar.hidden = !on;
  if (on) {
    $('sel-count').textContent = selSet.size ? `${selSet.size} selected` : 'Tap slides to select them';
    for (const id of ['sel-dup', 'sel-del', 'sel-apply']) $(id).disabled = !selSet.size;
  }
}
const announceSel = () => announce(selSet.size ? `${plural(selSet.size, 'slide')} selected` : 'Selection cleared');
function setRange(a, b) { selSet.clear(); for (const id of bulk.idsBetween(deck, a, b)) selSet.add(id); }
function clickSlide(i, e = {}) {
  if (e.shiftKey) { if (!selSet.size) anchorId = cur()?.id; setRange(anchorIdx(), i); select(i, { keepSel: true }); announceSel(); return; }
  if (e.ctrlKey || e.metaKey) { toggleSel(i); return; }
  if (selMode) { toggleSel(i, false); return; }
  select(i);
}
function toggleSel(i, forceOn) {
  const id = deck.slides[i]?.id; if (!id) return;
  if (!selSet.size && !selMode && cur() && cur().id !== id) selSet.add(cur().id);   // Ctrl-click on top of a single slide: that one counts too
  if (forceOn === true || !selSet.has(id)) selSet.add(id); else selSet.delete(id);
  anchorId = id; paintSel(); announceSel();
  if (selSet.has(id) && !selMode) select(i, { keepSel: true });
}
function clearSel() { if (!selSet.size && !selMode) return; selSet.clear(); selMode = false; paintSel(); announceSel(); }
function selectAll() { deck.slides.forEach((s) => selSet.add(s.id)); anchorId = deck.slides[0]?.id; paintSel(); announceSel(); }
function extendBy(d) {
  const to = clamp(sel + d, 0, deck.slides.length - 1);
  if (!selSet.size) anchorId = cur().id;
  setRange(anchorIdx(), to); select(to, { keepSel: true }); announceSel();
  $('strip').children[sel]?.querySelector('.sl-btn')?.focus({ preventScroll: true });
}
const orderedSel = () => deck.slides.filter((s) => selSet.has(s.id));
function delSelected() {
  const ids = orderedSel().map((s) => s.id); if (!ids.length) return;
  let gone = [];
  const first = deck.slides.findIndex((s) => s.id === ids[0]);
  selSet.clear(); selMode = false;
  undoable(`Deleted ${plural(ids.length, 'slide')}`, () => { gone = bulk.removeSlides(deck, ids); sel = clamp(first, 0, deck.slides.length - 1); selStep = -1; }, () => { bulk.reinsert(deck, gone); sel = clamp(first, 0, deck.slides.length - 1); });
}
function dupSelected() {
  const ids = orderedSel().map((s) => s.id); if (!ids.length) return;
  if (deck.slides.length + ids.length > LIMITS.slides) { toast(`Decks hold up to ${LIMITS.slides} slides.`); return; }
  let made = [];
  undoable(`Duplicated ${plural(ids.length, 'slide')}`, () => { made = bulk.duplicateSlides(deck, ids, rid); selSet.clear(); made.forEach((m) => selSet.add(m)); }, () => { bulk.removeSlides(deck, made); sel = clamp(sel, 0, deck.slides.length - 1); });
}
function moveGroup(ids, to) {
  const at = bulk.moveSlides(deck, ids, to); if (at < 0) return;
  sel = deck.slides.findIndex((s) => s.id === ids[0]); touch(); renderStrip(); renderStage(); renderPanel();
  announce(`${plural(ids.length, 'slide')} moved to position ${at + 1}`);
}
/* the selection's transition: the same effect picker as the panel, in a dialog */
function applySelected() {
  const ids = new Set(selSet), targets = () => deck.slides.filter((s, i) => ids.has(s.id) && i > 0);
  const n = targets().length;
  if (!n) { toast('The first slide has no transition into it. Select other slides.'); return; }
  const dlg = $('dlg-apply'), t0 = targets()[0].transition || {};
  let choice = { effect: t0.effect || 'fade', direction: t0.direction };
  const picker = effectPicker({ effect: choice.effect, direction: choice.direction, id: 'fxp-body-multi', open: true, onChange: (effect, direction) => { choice = { effect, direction }; } });
  $('ap-h').textContent = `Apply a transition to ${plural(n, 'slide')}`;
  $('ap-info').textContent = ids.has(deck.slides[0]?.id) ? 'The first slide has no slide before it, so it is left out.' : 'Each one keeps its own length.';
  $('ap-go').textContent = `Apply to ${plural(n, 'slide')}`;
  $('ap-body').replaceChildren(picker.root);
  $('ap-cancel').onclick = () => dlg.close();
  $('ap-go').onclick = () => {
    dlg.close(); let prev = [];
    const eff = choice.effect, dir = choice.direction;
    undoable(`Applied ${nice(eff)}${DIRECTIONS[eff] && dir ? ' · ' + directionLabel(dir) : ''} to ${plural(n, 'slide')}`, () => { prev = bulk.applyEffect(targets(), eff, dir); }, () => bulk.restoreTransitions(deck, prev));
  };
  dlg.onclose = () => picker.destroy();
  dlg.showModal();
}
$('sel-del').onclick = delSelected; $('sel-dup').onclick = dupSelected; $('sel-apply').onclick = applySelected; $('sel-clear').onclick = () => { clearSel(); $('strip').children[sel]?.querySelector('.sl-btn')?.focus({ preventScroll: true }); };

/* Apply to all slides (every slide but the first), one change in the document, with a prominent Undo */
function applyAll(what) {
  const src = { ...cur().transition }, n = deck.slides.length - 1;
  if (n < 1) return;
  let prev = [];
  const label = what === 'effect' ? `${nice(src.effect)}${DIRECTIONS[src.effect] && src.direction ? ' · ' + directionLabel(src.direction) : ''}` : fmtS(src.duration || 1300);
  undoable(`Applied ${label} to ${plural(n, 'slide')}`, () => { const t = bulk.allButFirst(deck); prev = what === 'effect' ? bulk.applyEffect(t, src.effect, src.direction) : bulk.applyDuration(t, src.duration || 1300); }, () => bulk.restoreTransitions(deck, prev));
}

/* Move a slide. `how`: 'key' keeps the keyboard focus on it and tells screen readers. */
function move(a, b, how) {
  if (a === b || a < 0 || b < 0 || b >= deck.slides.length) return;
  const [s] = deck.slides.splice(a, 1); deck.slides.splice(b, 0, s);
  sel = b; touch(); renderStrip(); renderStage(); renderPanel();
  announce(`Slide ${a + 1} moved to position ${b + 1}`);
  if (how === 'key') $('strip').children[b]?.querySelector('.sl-btn')?.focus({ preventScroll: true });
}
function addStatement(at = sel + 1) {
  if (!deck.slides.length) at = 0;
  const sl = { id: rid(), type: 'statement', lines: ['Say the big thing *first*', 'then everything else'], align: 'left', size: 'l', transition: { effect: 'fade', duration: 1000 }, steps: [], notes: '' };
  deck.slides.splice(at, 0, sl); sel = at; selStep = -1; touch(); renderAll();
  $('panel').querySelector('textarea')?.focus();
}
function dup(i, at = i + 1) {
  const c = JSON.parse(JSON.stringify(deck.slides[i])); c.id = rid(); deck.slides.splice(at, 0, c); sel = at; touch(); renderAll();
}
function del(i) {
  const sy = cloud?.sync;
  sy?.undo.stopCapturing();   // the delete is one step on this person's own undo stack
  const [gone] = deck.slides.splice(i, 1); sel = clamp(i, 0, deck.slides.length - 1); selStep = -1; touch(); renderAll();
  sy?.undo.stopCapturing();
  const depth = sy ? sy.undo.undoStack.length : -1;
  toast('Slide deleted', { label: 'Undo', run: async () => {
    // an account deck: undo through the document, which brings the slide back with whatever others typed in it meanwhile, and only
    // ever reverts this person's own last change; if they did something else since, put the slide back as a new edit instead
    if (sy && cloud?.sync === sy && sy.undo.undoStack.length === depth) { sy.undo.undo(); await applyRemote(); const k = deck.slides.findIndex((s) => s.id === gone.id); if (k >= 0) select(k); return; }
    if (deck.slides.some((s) => s.id === gone.id)) return;
    deck.slides.splice(Math.min(i, deck.slides.length), 0, gone); sel = deck.slides.indexOf(gone); touch(); renderAll();
  } });
}

$('drop-statement').onclick = () => addStatement(0);

/* ---- top bar: the deck menu (title), rename, Present split ---- */
let renameFrom = '';
function startRename() {
  const inp = $('title'); renameFrom = deck.title === 'Untitled deck' ? '' : deck.title;
  inp.value = renameFrom; $('title-btn').hidden = true; inp.hidden = false; inp.focus(); inp.select();
}
function endRename(commit, refocus = true) {
  const inp = $('title'); if (inp.hidden) return;
  if (!commit) { deck.title = renameFrom || 'Untitled deck'; inp.value = renameFrom; touch(); }
  inp.hidden = true; $('title-btn').hidden = false; setTitleUI();
  if (refocus) $('title-btn').focus();
}
$('title').addEventListener('input', (e) => { deck.title = e.target.value.trim() || 'Untitled deck'; touch(); });
$('title').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); endRename(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endRename(false); } });
$('title').addEventListener('blur', () => endRename(true, false));
$('title-btn').onclick = (e) => openMenu(e.currentTarget, [
  { label: 'Rename', onSelect: startRename },
  { label: 'Your decks…', onSelect: () => (account.email ? go('/') : showDecks()) },
  { label: 'New deck', onSelect: async () => { await flush(); await freshDeck(); $('title-btn').focus(); } },
  'sep',
  { label: 'Import PDF as a new deck…', onSelect: () => pickPdf({ fresh: true }) },
], { label: 'Deck' });
$('btn-present-menu').onclick = (e) => openMenu(e.currentTarget, [{ label: 'Presenter view', hint: 'Opens a second window', icon: ICON.present, onSelect: presenterView }], { label: 'Present', align: 'end' });

/* ---- keyboard ---- */
const inField = (t) => t instanceof Element && t.closest('input,textarea,select,.stepbox,[contenteditable],[role=menu],[role=separator],[role=radiogroup],.panel,dialog');
document.addEventListener('keydown', (e) => {
  if (!deck || !deck.slides.length || document.querySelector('dialog[open], .present-root')) return;
  const onStrip = e.target.closest?.('.sl, .sl-add, .selbar');
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a' && e.target.closest?.('.sl, .sl-add')) { e.preventDefault(); selectAll(); return; }
  if (e.ctrlKey || e.metaKey) return;
  if (toolOn() && !e.altKey && !e.shiftKey && !document.querySelector('.menu-layer') && !inField(e.target)) {   // tools: V select, D draw, Esc cancels drawing
    const k = e.key.toLowerCase();
    if (k === 'v' && !e.repeat) { e.preventDefault(); setTool('select'); return; }
    if (k === 'd' && !e.repeat) { e.preventDefault(); setTool('draw'); return; }
    if (e.key === 'Escape' && abortDraw()) { e.preventDefault(); return; }   // only the drag in progress; the tool stays
  }
  if (e.key === 'Escape' && (selSet.size || selMode) && !inField(e.target)) { e.preventDefault(); clearSel(); return; }
  // Alt + arrows moves the selected slide (up and down in the column, left and right in the sideways strip)
  if (e.altKey && !e.shiftKey && (onStrip || e.target === document.body || e.target.closest?.('.ed-stage'))) {
    const d = horizontal() ? { ArrowLeft: -1, ArrowRight: 1 }[e.key] : { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (d) { e.preventDefault(); move(sel, sel + d, 'key'); return; }
  }
  if (e.altKey || inField(e.target)) return;
  if (e.shiftKey && e.target.closest?.('.sl') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); extendBy(/Left|Up/.test(e.key) ? -1 : 1); return; }
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); select(sel - 1); if (onStrip) $('strip').children[sel]?.querySelector('.sl-btn')?.focus({ preventScroll: true }); }
  else if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); select(sel + 1); if (onStrip) $('strip').children[sel]?.querySelector('.sl-btn')?.focus({ preventScroll: true }); }
  else if (onStrip && e.key === 'ArrowUp') { e.preventDefault(); select(sel - 1); $('strip').children[sel]?.querySelector('.sl-btn')?.focus({ preventScroll: true }); }
  else if (onStrip && e.key === 'ArrowDown') { e.preventDefault(); select(sel + 1); $('strip').children[sel]?.querySelector('.sl-btn')?.focus({ preventScroll: true }); }
  else if (e.target.closest?.('.sl') && e.key === 'Delete') { e.preventDefault(); if (selSet.size) delSelected(); else del(sel); }
});

/* ---- the settings pane: drag, or use the keyboard, to make it wider or narrower (desktop) ---- */
{
  const PANE = { min: 280, def: 310, key: 'decks:pane' }, r = $('resizer'), app = $('app');
  const max = () => Math.max(PANE.min, Math.floor(Math.min(640, innerWidth * 0.5)));
  const desktop = () => matchMedia('(min-width: 1024px)').matches;
  let w = PANE.def;
  const set = (v, save = false) => {
    w = clamp(Math.round(v), PANE.min, max()); app.style.setProperty('--pane-w', w + 'px');
    r.setAttribute('aria-valuenow', String(w)); r.setAttribute('aria-valuemin', String(PANE.min)); r.setAttribute('aria-valuemax', String(max()));
    if (save) { try { localStorage.setItem(PANE.key, String(w)); } catch {} }
  };
  try { const v = +localStorage.getItem(PANE.key); if (Number.isFinite(v) && v > 0) w = v; } catch {}
  set(w);
  addEventListener('resize', () => set(w));
  r.addEventListener('pointerdown', (e) => {
    if (e.button || !desktop()) return; e.preventDefault(); r.setPointerCapture(e.pointerId); app.classList.add('resizing'); r.focus();
    const move = (ev) => set(app.getBoundingClientRect().right - ev.clientX - 4);
    const up = () => { r.removeEventListener('pointermove', move); r.removeEventListener('pointerup', up); r.removeEventListener('pointercancel', up); app.classList.remove('resizing'); set(w, true); };
    r.addEventListener('pointermove', move); r.addEventListener('pointerup', up); r.addEventListener('pointercancel', up);
  });
  r.addEventListener('keydown', (e) => {
    const v = { ArrowLeft: w + 16, ArrowRight: w - 16, Home: PANE.min, End: max() }[e.key];   // the handle sits on the pane's left edge: moving it left widens the pane
    if (v === undefined) return; e.preventDefault(); e.stopPropagation(); set(v, true);
  });
  r.addEventListener('dblclick', () => { set(PANE.def); try { localStorage.removeItem(PANE.key); } catch {} });
}

/* ---------------- transition preview ---------------- */
let previewing = false;
async function sourceOf(sl) {
  if (sl.type === 'image') { const im = new Image(); im.src = urlOf(sl.asset); await im.decode().catch(() => {}); return im; }
  const th = themeOf(deck, sl); await loadFont(th.font);
  const c = document.createElement('canvas'); c.width = 1920; c.height = 1080; return drawStatement(c, sl, th);
}
async function previewTransition() {
  if (previewing || sel === 0) return; previewing = true;
  const btn = $('btn-preview'); btn.disabled = true;
  const a = deck.slides[sel - 1], b = cur(), tr = b.transition;
  try {
    const [from, to] = await Promise.all([sourceOf(a), sourceOf(b)]);
    const content = $('content'); const keep = [...content.childNodes];
    const stand = el('div', { class: 'ed-content' }); stand.append(el('img', { src: from instanceof HTMLImageElement ? from.src : from.toDataURL(), alt: '' }));
    content.replaceChildren(stand); $('ov').style.visibility = 'hidden';
    const fx = playTransition($('edfx'), { effect: tr.effect, direction: tr.direction, from, to, duration: tr.duration, reduced: reduced(), swap: () => content.replaceChildren(...keep) });
    await fx.done; content.replaceChildren(...keep);
  } catch (e) { console.warn('preview failed', e); renderStage(); }
  $('ov').style.visibility = ''; previewing = false; btn.disabled = false;
}

/* ---------------- present + presenter view ---------------- */
let live = null;
async function present(withPresenter) {
  if (live || !playable(deck).length) return;
  cloud?.sync.live()?.set({ x: null, y: null });   // no cursor while presenting
  if (cloud) { try { await store.putDeck({ ...JSON.parse(JSON.stringify(deck)), cloud: true }); } catch {} }   // the presenter window reads from IndexedDB
  const root = el('div', { class: 'present-root', tabindex: '-1', style: 'position:fixed;inset:0;z-index:400;background:#000' });
  document.body.appendChild(root);
  // fullscreen first, then the popup, both while the click is still fresh (the popup would take the activation away)
  if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
  let popup = null;
  if (withPresenter) {
    popup = window.open(`/presenter?deck=${encodeURIComponent(deck.id)}`, 'decks-presenter', 'popup,width=1180,height=720');
    if (!popup) toast('Presenter view was blocked. Allow pop-ups for this site, then choose Present, Presenter view again.');
  }
  // nothing under the overlay may keep keyboard focus: the editor goes inert while presenting
  const under = [document.querySelector('.top'), $('app'), document.querySelector('.credits')].filter(Boolean);
  under.forEach((n) => n.setAttribute('inert', ''));
  document.activeElement?.blur?.();
  const refocus = () => { if (live) root.focus({ preventScroll: true }); };
  addEventListener('focus', refocus);
  let pollT = 0;
  if (popup) {
    const gone = () => { clearInterval(pollT); if (live) { toast('Presenter view closed. Press Esc or the Exit button to leave the presentation.'); refocus(); } };
    pollT = setInterval(() => { if (popup.closed) gone(); }, 1000);
  }
  await flush();
  let player = null;
  const sync = stageSync(deck.id, { cmd: (...a) => player?.cmd(...a), state: () => player?.state() }, () => { clearInterval(pollT); if (live) { toast('Presenter view closed. Press Esc or the Exit button to leave the presentation.'); refocus(); } });
  const close = () => {
    if (!live) return; live = null; clearInterval(pollT); removeEventListener('focus', refocus);
    player.destroy(); sync.close(); root.remove(); under.forEach((n) => n.removeAttribute('inert')); if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    $('btn-present').focus();
  };
  const startAt = deck.slides.slice(0, sel).filter((s) => s.type === 'image' || s.type === 'statement').length;
  player = createPlayer(root, deck, { assetUrl: urlOf, chrome: true, start: startAt, onExit: close, onState: (st) => sync.post(st) });
  live = { close, root };
  window.__player = player;
  await player.ready; root.focus();
}
function presenterView() { present(true); }
$('btn-present').onclick = () => present();

/* ---------------- import ---------------- */
let importing = false, picking = false, importMode = null, lastImport = null;
/* The PDFs picked in this tab, by SHA-256: while the tab lives a stopped import can continue and a skipped page can be retried. */
const sessionFiles = new Map();
const retrying = new Set();
const sha256 = async (file) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())), (b) => b.toString(16).padStart(2, '0')).join('');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/* Ask for a PDF. mode: { at } puts the pages at that position, { fresh } makes a new deck for them, nothing appends; { retry: slideId } re-reads one skipped page. */
function pickPdf(mode) { importMode = mode || null; $('file').click(); }

/* Which pages? "All pages" or a range such as 32-70 (validated). Resolves to { pages, trimmed } (sorted page list; trimmed: "all" was cut to what fits) or null when cancelled. */
function askPages({ name, numPages, room, prefill }) {
  return new Promise((resolve) => {
    const dlg = $('dlg-pages'), input = $('pg-range'), err = $('pg-err'), wrap = $('pg-range-wrap'), go = $('pg-go');
    let mode = 'all', done = false;
    const show = (m) => { err.hidden = !m; err.textContent = m || ''; input.setAttribute('aria-invalid', String(!!m)); };
    const parse = () => {
      const r = parsePageSpec(mode === 'all' ? 'all' : input.value, numPages);
      if (!r.ok) return r;
      if (mode === 'range' && r.pages.length > room) return { ok: false, error: `Decks hold up to ${LIMITS.slides} slides and this one has room for ${room} more. Choose ${room} pages or fewer.` };
      return r;
    };
    const paint = () => { const r = parse(), n = r.ok ? Math.min(r.pages.length, room) : 0; go.textContent = r.ok ? `Import ${plural(n, 'page')}` : 'Import'; go.setAttribute('aria-disabled', String(!r.ok)); };
    const select = createSelect({ id: 'pg-mode', label: 'Pages to import', value: 'all', options: [{ value: 'all', label: `All pages (${numPages})` }, { value: 'range', label: 'A range of pages…' }], onChange: (v) => { mode = v; wrap.hidden = v !== 'range'; show(null); paint(); if (v === 'range') input.focus(); } });
    const finish = (v) => { if (done) return; done = true; select.destroy(); dlg.close(); resolve(v); };
    $('pg-info').textContent = `${name} · ${plural(numPages, 'page')}`;
    select.el.setAttribute('aria-labelledby', 'pg-lab'); $('pg-select').replaceChildren(select.el);
    input.value = prefill || (numPages > 1 ? `1-${numPages}` : '1'); wrap.hidden = true; show(null);
    input.oninput = () => { const r = parse(); show(r.ok || !input.value.trim() ? null : r.error); paint(); };
    go.onclick = () => { const r = parse(); if (!r.ok) { show(r.error); input.focus(); return; } finish({ pages: r.pages.slice(0, room), trimmed: mode === 'all' && r.pages.length > room }); };
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } };
    $('pg-cancel').onclick = () => finish(null);
    dlg.onclose = () => finish(null);
    paint(); dlg.showModal(); go.focus();
  });
}
/* "This PDF is already in this deck (31 of 75 pages)": continue, import it all again, pick pages, or cancel. */
function askSame({ numPages, doneCount, nextPage }) {
  return new Promise((resolve) => {
    const dlg = $('dlg-same'); let fin = false;
    const finish = (v) => { if (fin) return; fin = true; dlg.close(); resolve(v); };
    const allIn = doneCount >= numPages;
    $('sm-msg').textContent = allIn ? `All ${plural(numPages, 'page')} of this PDF are already in this deck.` : `This PDF is already in this deck (${doneCount} of ${numPages} pages).`;
    const c = $('sm-continue'); c.hidden = allIn; c.textContent = `Continue from page ${nextPage}`;
    c.onclick = () => finish('continue'); $('sm-again').onclick = () => finish('again'); $('sm-choose').onclick = () => finish('choose'); $('sm-cancel').onclick = () => finish(null);
    dlg.onclose = () => finish(null);
    dlg.showModal(); (allIn ? $('sm-choose') : c).focus();
  });
}
const pendingSlide = (hash, page) => ({ id: rid(), type: 'pending', src: hash, page, transition: { effect: 'fade', duration: 1000 }, steps: [], notes: '' });
const imageSlide = (aid, pg) => ({ id: rid(), type: 'image', asset: aid, title: pg.title, hotspots: pg.hotspots, transition: { effect: 'fade', duration: 1000 }, steps: [], notes: '' });
async function keepImage(pg) {
  const aid = await hashBlob(pg.blob);   // the image's name is its content hash: the same picture is stored (and uploaded) once
  if (!blobs.has(aid)) { await store.putAsset(deck.id, aid, { blob: pg.blob, w: pg.w, h: pg.h }); blobs.set(aid, { blob: pg.blob, url: URL.createObjectURL(pg.blob) }); }
  deck.assets[aid] = { w: pg.w, h: pg.h, type: pg.type, size: pg.blob.size };
  return aid;
}
/* record in the deck (so co-editors and other devices know) which pages of this PDF are in */
function recordImport(hash, numPages, pages) {
  const im = (deck.imports ||= {});
  const done = new Set([...(parseRanges(im[hash]?.done) || []), ...pages]);
  if (!im[hash] && Object.keys(im).length >= MAX_IMPORTS) delete im[Object.keys(im)[0]];
  im[hash] = { pages: numPages, done: formatRanges([...done]) };
}

async function importFile(file, mode = {}) {
  if (importing || picking || !file) return;
  if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) { problem('import-failed', 'That is not a PDF', 'Export your slides as a PDF from PowerPoint, Keynote, Google Slides or Canva, then drop it here.'); return; }
  if (file.size > 120 * 1024 * 1024) { problem('too-many-pages', 'That PDF is too big', 'It is over 120 MB. Compress it, or split it into smaller decks, and try again.'); return; }
  picking = true;
  const dlg = $('dlg-import'), msg = $('imp-msg'), bar = $('imp-bar'), sub = $('imp-sub'), ac = new AbortController();
  let session = null, hash = '', numPages = 0;
  try {
    if (mode.fresh) { await flush(); await freshDeck(); } else if (!deck) await freshDeck();
    $('imp-cancel').onclick = () => { ac.abort(); msg.textContent = 'Stopping…'; };
    msg.textContent = 'Reading the PDF…'; sub.textContent = ''; bar.value = 0; bar.removeAttribute('value'); dlg.showModal();
    try {
      hash = await sha256(file);
      session = await openPdf(file, { signal: ac.signal });
      numPages = await session.open();
    } catch (e) {
      dlg.close(); session?.destroy(); session = null;
      if (e.code !== 'abort') { console.error(e); problem('import-failed', 'Could not read that PDF', 'If it is password protected, remove the password and try again. If you are offline, the PDF reader could not load.'); }
      return;
    }
    dlg.close();
    sessionFiles.set(hash, file); if (sessionFiles.size > 4) sessionFiles.delete(sessionFiles.keys().next().value);

    const had = deck.slides.length, room = LIMITS.slides - had;
    if (room <= 0) { problem('too-many-pages', 'This deck is full', `Decks hold up to ${LIMITS.slides} slides. Delete some slides, or import into a new deck.`); return; }
    const nice = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
    const rec = deck.imports?.[hash], doneBefore = new Set(rec ? parseRanges(rec.done) || [] : []);
    const all = Array.from({ length: numPages }, (_, i) => i + 1), left = all.filter((p) => !doneBefore.has(p));
    let choice = mode.choice, pages = null, trimmed = false;
    if (choice === undefined && doneBefore.size && !left.length && lowSlides(hash).length) { lowSlides(hash).forEach((s) => mine.add(s.id)); toast('Finishing the full-quality versions of this PDF’s pages…'); return; }   // (the upgrade starts when this returns)
    if (choice === undefined && doneBefore.size) { choice = await askSame({ numPages, doneCount: doneBefore.size, nextPage: left[0] ?? 1 }); if (choice === null) return; }
    if (choice === undefined) choice = 'choose';
    if (choice === 'continue') { pages = left.slice(0, room); trimmed = left.length > room; }
    else if (choice === 'again') { pages = all.slice(0, room); trimmed = all.length > room; }
    else {
      const r = await askPages({ name: nice || file.name, numPages, room, prefill: left.length && left.length < numPages ? `${left[0]}-${numPages}` : '' });
      if (!r) return;
      ({ pages, trimmed } = r);
    }
    if (!pages.length) return;
    if (deck.slides.length === 0 && (!deck.title || deck.title === 'Untitled deck')) { deck.title = nice.slice(0, 120) || 'Untitled deck'; $('title').value = deck.title; setTitleUI(); }
    importing = true; picking = false;
    await runImport({ session, hash, numPages, pages, base: mode.at == null ? deck.slides.length : clamp(mode.at, 0, deck.slides.length), ac, dlg, msg, bar, sub, file, trimmed });
  } finally { session?.destroy(); picking = false; importing = false; if (hash) maybeUpgrade(hash); }
}

/* the import itself. Progressive: every page is first drawn small (RENDER.previewWidth) so the deck is usable within seconds (the slides
   carry lo: true), then startUpgrade() replaces each with its full-size version in the background. Up to RENDER.concurrency PDF.js workers
   render ahead in parallel; the results are applied in page order. Each finished page is in IndexedDB at once (keepImage) and in the
   document (touch), and the cloud sync uploads it while the next pages render. */
async function runImport({ session, hash, numPages, pages, base, ac, dlg, msg, bar, sub, file, trimmed }) {
  const t0 = performance.now(), times = [], pageMs = [], conc = concurrencyFor(file);
  const preview = RENDER.progressive && widthFor() >= RENDER.previewWidth * 1.5;
  let added = 0, skipped = 0, fatal = null, tLast = performance.now();
  bar.max = pages.length; bar.value = 0; msg.textContent = `Page ${pages[0]} of ${numPages}`; dlg.showModal();
  const paintSub = (extra = '') => { sub.textContent = `${added} of ${pages.length} done${skipped ? ` · ${skipped} skipped` : ''}${extra}`; };
  paintSub();
  try {
    for await (const { n, r } of renderQueue(file, pages, { signal: ac.signal, concurrency: conc, width: preview ? RENDER.previewWidth : widthFor(), times, session, onRetry: () => paintSub(' · retrying a page') })) {
      if (ac.signal.aborted) break;
      if (r.fatal) { fatal = r.error; break; }
      let slide;
      if (r.ok) { slide = imageSlide(await keepImage(r.page), r.page); if (preview) { slide.lo = true; slide.src = hash; slide.page = n; } }
      else { skipped++; slide = pendingSlide(hash, n); console.warn(`page ${n} skipped: ${r.error?.message}`); }
      mine.add(slide.id);
      deck.slides.splice(base + added, 0, slide);
      added++; pageMs.push(Math.round(performance.now() - tLast)); tLast = performance.now();
      recordImport(hash, numPages, [n]);
      bar.value = added; paintSub();
      if (pages[added] !== undefined) msg.textContent = `Page ${pages[added]} of ${numPages}`;   // the page being waited for
      if (added === 1) { $('empty').hidden = true; $('work').hidden = false; sel = base; if (base === 0) deck.slides[0].transition.effect = 'none'; renderAll(); } else if (added % 3 === 0) renderStrip();
      touch();   // into the document (and so the upload queue) at once; the next page renders meanwhile
      if (!cloud && added % 5 === 0) await flush();
    }
    await flush();
    dlg.close();
    renderAll();
    const doneNow = new Set(parseRanges(deck.imports?.[hash]?.done) || []), next = Array.from({ length: numPages }, (_, i) => i + 1).find((p) => !doneNow.has(p));
    lastImport = { ms: Math.round(performance.now() - t0), added, skipped, pageMs, stopped: ac.signal.aborted, fatal: fatal?.message || null, preview, concurrency: conc };
    const goOn = next && sessionFiles.has(hash) ? { label: `Continue from page ${next}`, primary: true, ms: 20000, run: () => importFile(file, { choice: 'continue', at: base + added }) } : null;
    if (fatal) {
      problem('import-failed', added ? 'Import stopped early' : 'Could not read that PDF', `${added ? `Kept ${plural(added, 'slide')}. ` : ''}The PDF could not be read any further (${fatal.message}).${goOn ? ' You can continue from where it stopped.' : ''}`);
      $('note-ok').onclick = () => { $('dlg-note').close(); if (goOn) toast(`Stopped before page ${next}.`, goOn); };
    } else if (ac.signal.aborted) toast(`Stopped. Kept ${plural(added, 'slide')}.`, goOn || undefined);
    else if (trimmed) problem('too-many-pages', `Only ${plural(added, 'page')} fit`, `Decks hold up to ${LIMITS.slides} slides, so the rest of the pages were left out.`);
    else toast(`Imported ${plural(added - skipped, 'slide')}.${skipped ? ` ${plural(skipped, 'page')} could not be imported: open ${skipped === 1 ? 'it' : 'them'} to retry.` : ''}`, skipped ? { label: 'Show', ms: 12000, run: () => { const i = deck.slides.findIndex((s) => s.type === 'pending'); if (i >= 0) select(i); } } : undefined);
  } catch (e) {
    console.error(e);
    dlg.close(); problem('import-failed', added ? 'Import stopped early' : 'Could not read that PDF', added ? `Kept ${plural(added, 'slide')}. ${e.message || ''}` : 'If it is password protected, remove the password and try again. If you are offline, the PDF reader could not load.');
    renderAll();
  } finally { dlg.close(); await flush(); }
}

/* ---- quality upgrade: previews (lo) -> full size, in the background ---- */
let upgrade = null;   // { hash, ac, total, done, failed }
const lowSlides = (hash) => (deck?.slides || []).filter((s) => s.lo && (!hash || s.src === hash));
/* Only slides this tab put in (or that its user explicitly asked to finish) are ever upgraded from the PDF: a co-editor could otherwise add
   lo slides for pages the owner left out of the import, and this tab would render those pages and upload them into the shared deck. */
const mine = new Set();
const ownLow = (hash) => lowSlides(hash).filter((s) => mine.has(s.id));
function paintUpgrade() {
  const u = upgrade, n = $('upgrade');
  n.hidden = !u; if (u) $('up-text').textContent = `Improving quality… ${u.done} of ${u.total}`;
}
$('up-pause').onclick = () => { upgrade?.ac.abort(); };
function maybeUpgrade(hash) {
  if (!deck || upgrade || importing || retrying.size || !RENDER.progressive) return;
  const file = sessionFiles.get(hash); if (!file || !ownLow(hash).length) return;
  startUpgrade(hash, file);
}
async function startUpgrade(hash, file) {
  const deckId = deck.id, ac = new AbortController();
  const pagesTodo = [...new Set(ownLow(hash).map((s) => s.page))].sort((a, b) => a - b);
  const up = upgrade = { hash, ac, total: ownLow(hash).length, done: 0, failed: 0 };
  paintUpgrade(); renderStrip();
  let session; const t0 = performance.now();
  try {
    session = await openPdf(file, { signal: ac.signal }); await session.open();
    for await (const { n, r } of renderQueue(file, pagesTodo, { signal: ac.signal, concurrency: concurrencyFor(file), width: widthFor(), extras: false, session })) {
      if (ac.signal.aborted || !deck || deck.id !== deckId) break;
      const targets = deck.slides.filter((s) => s.lo && s.src === hash && s.page === n && mine.has(s.id));
      if (!r.ok) { up.failed += targets.length; continue; }
      if (!targets.length) continue;
      const aid = await keepImage(r.page);
      if (!deck || deck.id !== deckId) break;
      for (const sl of targets) {
        const old = sl.asset; sl.asset = aid; delete sl.lo; delete sl.src; delete sl.page;
        if (old !== aid && !deck.slides.some((s) => s.asset === old)) { delete deck.assets[old]; store.deleteAsset(deckId, old).catch(() => {}); }   // the preview is superseded: out of the deck (and so out of the quota and the upload queue)
      }
      touch(); up.done += targets.length; paintUpgrade();   // one document transaction per page: co-editors see each upgrade
      if (targets.some((t) => t.id === cur()?.id)) renderStage();
      if (up.done % 4 === 0) renderStrip();
    }
  } catch (e) { if (e.code !== 'abort') console.warn('upgrade stopped', e); }
  finally {
    session?.destroy(); upgrade = null; paintUpgrade();
    if (deck && deck.id === deckId) { await flush(); renderStrip(); renderPanel(); }
    if (lastImport && !ac.signal.aborted) lastImport.upgradeMs = Math.round(performance.now() - t0);
    if (!ac.signal.aborted && up.done > 0 && deck && ownLow(hash).length) setTimeout(() => maybeUpgrade(hash), 0);
  }
}

/* Retry a skipped page from its placeholder: re-read that page from the same File (kept while this tab is open). */
async function retryPending(id) {
  const sl = deck.slides.find((s) => s.id === id); if (!sl || sl.type !== 'pending') return;
  const file = sl.src && sessionFiles.get(sl.src);
  if (!file) { toast('Choose the same PDF again to retry this page.'); pickPdf({ retry: id }); return; }
  await retryPage(id, file, sl.src);
}
async function retryPage(id, file, hash) {
  const sl0 = deck.slides.find((s) => s.id === id);
  if (!sl0 || sl0.type !== 'pending') return;
  if (hash !== sl0.src) { toast('That is a different PDF, so this page cannot be read from it.'); return; }
  if (importing || retrying.size) { toast('Wait for the current import to finish, then retry.'); return; }
  const page = sl0.page;
  retrying.add(id); renderStage(); renderPanel();
  let session;
  try {
    session = await openPdf(file);
    await session.open();
    const r = await renderResilient(session, page, { generous: true });   // a retry gets the generous budget straight away
    const sl = deck.slides.find((s) => s.id === id);
    if (!sl || sl.type !== 'pending') return;   // deleted, or someone else already fixed it
    if (!r.ok) { toast(`Page ${page} still could not be imported.`); return; }
    const aid = await keepImage(r.page);
    sl.type = 'image'; sl.asset = aid; sl.hotspots = r.page.hotspots; sl.title = r.page.title; delete sl.src; delete sl.page;
    touch(); renderAll(); await flush();
    toast(`Page ${page} imported.`);
  } catch (e) { console.warn(e); toast(`Page ${page} still could not be imported.`); }
  finally { session?.destroy(); retrying.delete(id); if (deck.slides.some((s) => s.id === id)) { renderStage(); renderPanel(); } }
}

$('file').onchange = async (e) => {
  const m = importMode || {}; importMode = null; const f = e.target.files[0]; e.target.value = '';
  if (m.retry && f) {
    const sl = deck.slides.find((s) => s.id === m.retry); if (!sl) return;
    let h; try { h = await sha256(f); } catch { return; }
    if (h !== sl.src) { toast('That is a different PDF, so this page cannot be read from it.'); return; }
    sessionFiles.set(h, f); retryPage(m.retry, f, h); return;
  }
  importFile(f, m);
};
$('drop-choose').onclick = () => pickPdf();
{
  let depth = 0; const veil = $('veil');
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; veil.hidden = false; } });
  addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; veil.hidden = true; } });
  addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('drop', (e) => { depth = 0; veil.hidden = true; if (!hasFiles(e)) return; e.preventDefault(); importFile(e.dataTransfer.files[0]); });
}

/* ---------------- decks on this device (signed out) ---------------- */
async function showDecks() {
  await flush();
  const ul = $('decklist'); ul.replaceChildren();
  const all = await store.listDecks();
  if (!all.length) ul.appendChild(el('li', { class: 'muted', style: 'display:block;text-align:center;border:0;background:none' }, illo("empty-decks", 200, 130), 'No saved decks yet.'));
  for (const d of all) {
    const first = d.slides.find((s) => s.type === 'image'); const rec = first ? await store.getAsset(d.id, first.asset) : null;
    const th = el('span', { class: 'th' }); if (rec) { th.style.backgroundImage = `url(${URL.createObjectURL(rec.blob)})`; }
    ul.appendChild(el('li', {}, th,
      el('span', { class: 'nm' }, el('b', { text: d.title }), el('span', { text: `${d.slides.length} slide${d.slides.length === 1 ? '' : 's'} · ${new Date(d.updatedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}${d.id === deck.id ? ' · open' : ''}` })),
      el('button', { class: 'btn sm', type: 'button', text: 'Open', onclick: async () => { $('dlg-decks').close(); await openDeck(d); } }),
      el('button', { class: 'btn sm danger', type: 'button', text: 'Delete', 'aria-label': `Delete ${d.title}`, onclick: async (ev) => {
        if (!(await confirmDialog({ title: `Delete “${d.title}”?`, message: 'It is removed from this device.', confirm: 'Delete deck' }))) return;
        const row = ev.target.closest('li');
        await store.deleteDeck(d.id); if (d.id === deck.id) await freshDeck(); row.remove();
      } })));
  }
  $('dlg-decks').showModal();
}
$('dk-close').onclick = () => $('dlg-decks').close();
$('dk-new').onclick = async () => { await flush(); $('dlg-decks').close(); await freshDeck(); $('title-btn').focus(); };

/* ---------------- accounts, cloud decks, routing ---------------- */
const hashBlob = async (blob) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())).subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
const EXT = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };

/* Upload what the server does not have yet: one PUT per image, named by its content hash (same bytes, same name, stored once). */
async function uploadMissing(id, assets, force = false) {   // force: the server said an image is missing (its copy was cleaned up), so send those again whatever we remember
  const todo = [];
  for (const aid of Object.keys(assets)) { const rec = await store.getAsset(id, aid); if (rec && (force || !rec.up)) todo.push([aid, rec]); }
  todo.sort((a, b) => (a[1].w || 0) - (b[1].w || 0));   // previews (small) go first, so other devices can show the deck quickly; full-size replaces them
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(4, todo.length) }, async () => {
    while (i < todo.length) {
      const [aid, rec] = todo[i++];
      await api('PUT', `/api/decks/${id}/assets/${aid}`, rec.blob);
      await store.putAsset(id, aid, { ...rec, up: true });
    }
  }));
}
/* Images other people added: fetch what this device does not have, through the authenticated route, and keep it in IndexedDB. */
async function hydrateAssets(id, assets) {
  for (const [aid, a] of Object.entries(assets)) {
    if (await store.getAsset(id, aid)) continue;
    try {
      const r = await fetch(`/api/a/${id}/${aid}.${EXT[a.type] || 'webp'}`, { credentials: 'same-origin' });
      if (r.ok) await store.putAsset(id, aid, { blob: await r.blob(), w: a.w, h: a.h, up: true });
    } catch { /* offline: the slide shows "image missing" until it can be fetched */ }
  }
}

function setMode(m) {
  document.body.dataset.mode = m;
  $('btn-analytics').hidden = true;   // shown again once a cloud deck is open (enterEditor)
  $('home').hidden = m !== 'home'; $('analytics').hidden = m !== 'analytics'; $('account').hidden = m !== 'account'; $('app').hidden = m === 'home' || m === 'analytics' || m === 'account';
  if (m === 'home') { document.title = 'Your decks · Decks'; $('saved').textContent = ''; $('saved').dataset.state = ''; }
}
async function leaveEditor() {
  upgrade?.ac.abort();
  const c = cloud;
  if (!c) { if (deck && !isBlank()) await flush(); return; }
  clearTimeout(saveT); saveT = 0;
  try { await flushCloud(); } catch {}
  c.sync.destroy();
  if (cloud === c) { cloud = null; deck = null; conn = 'off'; people.set([]); }
}
function go(path, replace = false) { history[replace ? 'replaceState' : 'pushState'](null, '', path); return route(); }
addEventListener('popstate', () => route());
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a.brand'); if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  if (account.email) { e.preventDefault(); go('/'); }
});

const home = initHome({
  root: $('home'), go, toast,
  onNew: () => newCloudDeck(),
  onImport: () => pickPdf({ fresh: true }),
  onShare: (d) => openShare({ id: d.id, title: d.title, role: d.access, toast, onClose: () => home.refresh() }),
  onAnalytics: (d) => go(`/e/${d.id}/analytics`),
});
async function newCloudDeck() {
  try { const r = await api('POST', '/api/decks', {}); await go(`/e/${r.id}`); return true; }
  catch (e) { if (e.status === 403) confirmDialog({ title: 'Creating decks is in early access', message: 'You can open and present decks that are shared with you. If you need your own, ask the owner of Decks for early access.', confirm: 'OK', cancel: null, danger: false }); else toast('Could not create the deck. Check your connection.'); return false; }
}

function showNeedAccess(id) {
  setMode('home');
  const signedIn = !!account.email;
  $('home').replaceChildren(el('div', { class: 'home-in need' }, illo('not-found', 240, 156),
    el('h1', { id: 'need-h', text: signedIn ? "You don't have access to this deck" : 'You need access' }),
    el('p', { class: 'muted', text: signedIn ? 'Ask the owner to share it with you.' : 'Ask the owner to share this deck with you, or sign in with the email address they used. If the link is wrong or the deck was deleted, this page looks the same.' }),
    signedIn ? el('p', { class: 'muted small', text: `You are signed in as ${maskEmail(account.email)}.` }) : null,
    el('p', { class: 'drop-actions' },
      signedIn ? el('button', { class: 'btn primary', type: 'button', id: 'need-decks', text: 'Go to your decks', onclick: () => go('/') }) : null,
      el('button', { class: signedIn ? 'btn' : 'btn primary', type: 'button', id: 'need-signin', text: signedIn ? 'Use a different email' : 'Sign in', onclick: async () => {
        if (signedIn) { try { await api('POST', '/api/auth/logout', {}); } catch {} await purgeCache(); await refreshAccount(); paintAccount(); }
        const who = await signInDialog({ reason: 'Sign in with the email address the deck was shared with.' });
        if (who) { await afterSignIn(); }
      } }),
      signedIn ? null : el('a', { class: 'btn', href: '/', text: 'Back to Decks' }))));
}

/* Open an account deck in the editor. */
async function enterEditor(id) {
  await leaveEditor();
  setMode('editor');
  $('empty').hidden = true; $('work').hidden = true; setSaved('Opening…', 'saving');
  let meta = null;
  try { meta = await api('GET', `/api/decks/${id}`); }
  catch (e) {
    if (e.status === 401 || e.status === 403 || e.status === 404) { if (e.status === 401) await refreshAccount(); else await forgetDeck(id); return showNeedAccess(id); }
    try { meta = JSON.parse(localStorage.getItem('decks:meta:' + id)); } catch {}   // unreachable server: work from what this browser has
    if (!meta) { toast('Could not reach the server.'); return go('/', true); }
  }
  if (meta.role === 'view') { location.replace(`/d/${id}`); return; }
  try { localStorage.setItem('decks:meta:' + id, JSON.stringify({ id, role: meta.role, title: meta.title })); } catch {}
  rememberCloud(id);
  cstate = 'saving'; conn = 'off'; people.set([]);
  const c = cloud = { id, role: meta.role, meta, sync: null };
  const sy = c.sync = openDeckSync(id, {
    uploadAssets: (force) => uploadMissing(id, sy.toJson().assets, force),
    onBeforeRemote: () => { caret = takeCaret(); },
    onRemote: (by) => applyRemote({ remote: true, by }),
    onPeers: (list) => { if (cloud === c) people.set(list); },
    onConn: (s) => { if (cloud !== c) return; conn = s; paintCloud(); if (s === 'live') syncPresence(); },
    onStatus: (s, detail) => {
      if (cloud !== c) return;
      cstate = s; if (s === 'trouble') troubleDetail = String(detail || ''); paintCloud();
      if (s === 'error') toast(`This deck couldn’t be saved: ${detail}`);
      if (s === 'gone') {
        if (detail !== 401) forgetDeck(id);
        toast(detail === 401 ? 'You no longer have access to this deck.' : 'You no longer have edit access to this deck.');
        if (detail === 'view') setTimeout(() => { if (cloud === c) location.replace(`/d/${id}`); }, 1800); else go('/', true);
      }
    },
  });
  await sy.ready;
  if (cloud !== c) return;
  if (sy.state() === 'gone') return;
  const json = sy.toJson();
  await hydrateAssets(id, json.assets);
  if (cloud !== c) return;
  if (!(await openDeck({ ...json, id, updatedAt: Date.now() }))) { return go('/', true); }
  cstate = sy.state() || 'saved'; conn = sy.conn(); paintCloud();
  $('btn-share').textContent = c.role === 'owner' ? 'Share' : 'Share';
  $('btn-analytics').hidden = false;
  if (sessionStorage.getItem('decks:after') === 'share') { sessionStorage.removeItem('decks:after'); setTimeout(() => $('btn-share').click(), 200); }
}
const rememberCloud = (id) => { try { const s = new Set(JSON.parse(localStorage.getItem('decks:cloudids') || '[]')); s.add(id); localStorage.setItem('decks:cloudids', JSON.stringify([...s].slice(-300))); } catch {} };

/* ---- other people in the deck (live presence) ---- */
const people = createPeople({
  bar: $('people'), stage: $('stage'), cursors: $('cursors'), strip: $('strip'), panel: $('panel'), titleWrap: document.querySelector('.title-wrap'),
  slides: () => deck?.slides || [], meKey: () => cloud?.sync.live()?.me()?.k || null, jump: (sid) => { const i = deck?.slides.findIndex((s) => s.id === sid); if (i >= 0) select(i); }, reduced,
});
/* tell the stream where this person is: the slide, the field and the pointer (the server checks every part) */
function syncPresence() { cloud?.sync.live()?.set({ s: cur()?.id || null }); }
{
  const lv = () => cloud?.sync.live();
  const field = (t) => (t instanceof Element ? t.closest('[data-fid]')?.dataset.fid || null : null);
  for (const root of [$('panel'), $('title')]) {
    root.addEventListener('focusin', (e) => { const f = field(e.target); if (f) lv()?.set({ f }); });
    root.addEventListener('focusout', () => setTimeout(() => { if (!field(document.activeElement)) lv()?.set({ f: null }); }, 0));
  }
  const st = $('stage');
  st.addEventListener('pointermove', (e) => {
    if (!cloud || document.hidden || document.querySelector('.present-root')) return;
    const r = st.getBoundingClientRect(); if (!r.width || !r.height) return;
    lv()?.set({ x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) });
  });
  st.addEventListener('pointerleave', () => lv()?.set({ x: null, y: null }));
}

/* A change from somewhere else (another device, another person): merge it into what is on screen without losing what is typed.
   `info.remote` is true for a change somebody else made (as opposed to this person's own undo), `info.by` who (from the server). */
let applying = false, again = null, caret = null;
/* where the caret is in the focused panel field, as a position inside the field's text in the document (taken just before the change lands) */
function takeCaret() {
  const a = document.activeElement, fid = a?.dataset?.fid;
  if (!cloud || !fid || fid === 'dtitle' || !$('panel').contains(a) || !cur()) return null;
  try { return captureCaret(cloud.sync.doc, cur().id, fid, a); } catch { return null; }
}
const stripSig = (d) => JSON.stringify([d.theme, d.slides.map((s) => [s.id, s.type, s.asset, s.title, s.lines, s.align, s.size, s.theme, s.transition?.effect, s.steps?.length])]);
const slideSig = (sl, notes) => (sl ? JSON.stringify(notes ? sl : { ...sl, notes: undefined }) : '');
/* the slides in both lists that are in the same relative order (the rest moved) */
function stable(a, b) {
  const t = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const keep = new Set(); let i = 0, j = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { keep.add(a[i]); i++; j++; } else if (t[i + 1][j] >= t[i][j + 1]) i++; else j++; }
  return keep;
}
async function applyRemote(info = {}) {
  if (!cloud || importing) return;
  if (applying) { again = { remote: info.remote || again?.remote, by: info.by ?? again?.by }; return; }   // a burst: one more pass when this one is done
  applying = true;
  try { await applyOnce(info); } finally { applying = false; const n = again; again = null; if (n) applyRemote(n); }
}
const isObj = (v) => v && typeof v === 'object';
/* Make `dst` equal to `src` while keeping dst's nested objects and arrays (the panel's event handlers hold on to them: replacing the
   whole deck would leave them editing a copy nobody sees). */
function mergeInto(dst, src) {
  if (Array.isArray(dst) && Array.isArray(src)) {
    dst.length = Math.min(dst.length, src.length);
    src.forEach((v, i) => { if (i < dst.length && isObj(v) && isObj(dst[i]) && Array.isArray(v) === Array.isArray(dst[i])) mergeInto(dst[i], v); else dst[i] = v; });
    return;
  }
  for (const k of Object.keys(dst)) if (!(k in src)) delete dst[k];
  for (const [k, v] of Object.entries(src)) { if (isObj(v) && isObj(dst[k]) && Array.isArray(v) === Array.isArray(dst[k])) mergeInto(dst[k], v); else dst[k] = v; }
}
/* everything about a slide except the text people type (those fields are patched in place, the rest is drawn again) */
const shapeOf = (s) => (s ? JSON.stringify({ ...s, title: 0, notes: 0, lines: 0, steps: (s.steps || []).map((st) => ({ ...st, label: 0 })) }) : '');
const textOf = (s, fid) => (fid === 'title' ? s.title || '' : fid === 'notes' ? s.notes || '' : fid === 'lines' ? (s.lines || []).join('\n') : /^step\d+$/.test(fid) ? s.steps?.[+fid.slice(4)]?.label || '' : null);
async function applyOnce(info) {
  const c = cloud;
  const json = c.sync.toJson();
  if (Object.keys(json.assets).some((aid) => !blobs.has(aid))) await hydrateAssets(c.id, json.assets);   // no waiting at all in the common case
  if (cloud !== c) return;
  let d; try { d = cleanDeck({ ...json, id: c.id, updatedAt: Date.now() }, { local: true }); } catch { return; }
  for (const aid of Object.keys(d.assets)) if (!blobs.has(aid)) { const rec = await store.getAsset(c.id, aid); if (rec) blobs.set(aid, { blob: rec.blob, url: URL.createObjectURL(rec.blob) }); }
  if (cloud !== c) return;
  const before = cur(), curId = before?.id, oldIdx = sel, cap = caret; caret = null;
  const was = { strip: stripSig(deck), stage: slideSig(before, false), shape: shapeOf(before), ids: deck.slides.map((s) => s.id), steps: before?.steps?.length || 0, lines: [...(before?.lines || [])], gone: before ? JSON.parse(JSON.stringify(before)) : null };
  // merge the document's deck into the one on screen, slide by slide by id, so objects the panel holds stay the live ones
  const byId = new Map(deck.slides.map((s) => [s.id, s]));
  const slides = d.slides.map((ns) => { const o = byId.get(ns.id); if (!o) return ns; mergeInto(o, ns); return o; });
  const { slides: _s, ...rest } = d; mergeInto(deck, { ...rest, slides: deck.slides });   // (the slides array is spliced in place below)
  deck.slides.splice(0, deck.slides.length, ...slides);
  const at = deck.slides.findIndex((s) => s.id === curId);
  const gone = !!curId && at < 0;
  sel = at >= 0 ? at : clamp(oldIdx, 0, Math.max(0, deck.slides.length - 1));
  if (at < 0 || !cur()?.steps?.[selStep]) selStep = -1;
  if ($('title').hidden) { $('title').value = deck.title === 'Untitled deck' ? '' : deck.title; setTitleUI(); }
  $('empty').hidden = deck.slides.length > 0; $('work').hidden = !deck.slides.length;
  ['btn-present', 'btn-present-menu'].forEach((id) => { $(id).disabled = !deck.slides.length; });

  // what changed, so only that is drawn again (a keystroke from somebody else must not rebuild every thumbnail), and what arrived fades in
  const ids = deck.slides.map((s) => s.id), keep = stable(was.ids, ids);
  arriving.clear(); arrivingSteps.clear();
  if (info.remote && !reduced()) {
    for (const sid of ids) if (!keep.has(sid)) arriving.add(sid);
    if (at >= 0 && cur().steps.length > was.steps) for (let k = was.steps; k < cur().steps.length; k++) arrivingSteps.add(k);
  }
  const now = cur();
  if (stripSig(deck) !== was.strip || arriving.size || ids.join() !== was.ids.join()) renderStrip();
  arriving.clear();
  if ((at < 0 || slideSig(now, false) !== was.stage) && (!drawing || !document.querySelector('.stepbox.tmp'))) renderStage();
  arrivingSteps.clear();
  if (at < 0 || shapeOf(now) !== was.shape) {
    // something other than text changed on this slide (a step, the look, the transition): draw the panel again, keeping the caret
    const a = document.activeElement, fid = $('panel').contains(a) ? a?.dataset?.fid : null;
    renderPanel();
    if (fid) {
      const n = $('panel').querySelector(`[data-fid="${fid}"]`);
      if (n) { n.focus({ preventScroll: true }); const r = at >= 0 && cap && resolveCaret(c.sync.doc, cap, n.value); if (r) { try { n.setSelectionRange(r.start, r.end, r.dir); } catch {} } }
    }
  } else {
    // only text changed: patch the fields that differ and leave everything else alone (an open dropdown, a slider being dragged, the
    // spaces and empty lines somebody is in the middle of typing)
    for (const n of $('panel').querySelectorAll('[data-fid]')) {
      const fid = n.dataset.fid, want = textOf(now, fid); if (want == null) continue;
      const have = fid === 'lines' ? n.value.split('\n').map((l) => l.trim()).filter(Boolean).join('\n') : n.value;
      if (have === want) continue;
      const focused = n === document.activeElement, next = fid === 'lines' && focused ? mergeLines(n.value, was.lines, now.lines || []) : want;
      n.value = next;
      if (focused) { const r = cap && cap.fid === fid && resolveCaret(c.sync.doc, cap, next); if (r) { try { n.setSelectionRange(r.start, r.end, r.dir); } catch {} } }
    }
  }
  people.afterPanel();
  syncPresence();
  if (gone && info.remote && was.gone) {
    const who = info.by?.name || 'Someone', lost = was.gone;
    toast(`${who} deleted that slide`, { label: 'Undo', run: () => {   // put it back as this person's own edit
      if (deck.slides.some((s) => s.id === lost.id)) return;
      deck.slides.splice(Math.min(oldIdx, deck.slides.length), 0, lost); sel = deck.slides.indexOf(lost); touch(); renderAll();
    } });
    announce(`${who} deleted the slide you were on. Moved to slide ${sel + 1}.`);
  }
}

/* a deck this person can no longer open (deleted, access removed): its copy in this browser goes too */
async function forgetDeck(id) {
  try { indexedDB.deleteDatabase('decks-y:' + id); await store.deleteDeck(id); localStorage.removeItem('decks:meta:' + id); } catch {}
  try { const ids = JSON.parse(localStorage.getItem('decks:cloudids') || '[]').filter((x) => x !== id); localStorage.setItem('decks:cloudids', JSON.stringify(ids)); } catch {}
}
/* sign-out: nothing of the account stays readable on this browser */
async function purgeCache() {
  let ids = []; try { ids = JSON.parse(localStorage.getItem('decks:cloudids') || '[]'); } catch {}
  for (const id of ids) { try { indexedDB.deleteDatabase('decks-y:' + id); await store.deleteDeck(id); localStorage.removeItem('decks:meta:' + id); } catch {} }
  try { localStorage.removeItem('decks:cloudids'); localStorage.removeItem('decks:me'); } catch {}
}
async function signOut(everywhere = false) {   // this device; "all devices" lives on the Profile page (Devices)
  await leaveEditor();
  try { await api('POST', '/api/auth/logout', everywhere ? { everywhere: true } : {}); } catch {}
  await purgeCache();
  location.assign('/');
}

/* ---- the top bar ---- */
function paintAccount() {
  paintAccountButton($('acct'), {
    onSignIn: () => startSignIn(),
    onMenu: (anchor) => openMenu(anchor, [
      ...(account.nameSet ? [{ label: account.name, disabled: true }] : []),
      { label: account.email, disabled: true },
      { label: 'Profile', onSelect: () => go('/account') },
      ...(account.admin ? [{ label: 'Admin', onSelect: () => location.assign('/admin') }] : []),
      'sep',
      { label: 'Sign out', onSelect: () => signOut() },
    ], { label: 'Account', align: 'end' }),
  });
  $('btn-signin') && ($('btn-signin').hidden = false);
  paintNudge();
}
async function startSignIn({ reason, next = '' } = {}) {
  const who = await signInDialog({ reason });
  if (who) { await requireName(); await afterSignIn(); }   // a new account says what to call it before anything else
  return who;
}
$('saved-details').onclick = () => toast(`Details: ${troubleDetail || 'the server did not accept the save'}. Your changes are kept on this device and will be sent again automatically.`);
$('nudge').onclick = () => startSignIn({ reason: 'Your decks move into your account, stay private until you share them, and are there on every device you sign in on. We email you a 6-digit code, no password.' });

/* After sign-in: decks that only lived on this device move into the account (a deck that was published before keeps its link),
   then we go where the person was headed. */
async function afterSignIn() {
  markSignedIn();   // the passkey offer is shown once, after the page that follows has loaded
  paintAccount();
  if (!cloud && deck) { await flush(); clearTimeout(saveT); saveT = 0; deck = null; }   // the device copy must not be written again behind the move
  let moved = [];
  try { moved = await claimLocal(); } catch (e) { console.warn('claim failed', e); toast('Your decks are still on this device; moving them to your account will retry next time.'); }
  if (moved.length) toast(`${moved.length} deck${moved.length === 1 ? '' : 's'} moved to your account`);
  const last = (() => { try { return localStorage.getItem('decks:last'); } catch { return null; } })();
  const hit = moved.find((m) => m.from === last);
  const next = new URLSearchParams(location.search).get('next');
  if (next && /^\/(d|e)\/[A-Za-z0-9_-]{16}$/.test(next)) { location.assign(next); return; }
  let back = false; try { back = sessionStorage.getItem('decks:acct-delete') === '1'; } catch {}   // Google took the person away while they confirmed it is them to delete the account: back to Profile
  if (back) await go('/account', true); else if (hit) await go(`/e/${hit.to}`, true); else await go('/', true);
  if (!(await resumeAddPasskey({ go })) && !maybeOfferName({ toast })) maybeOfferPasskey({ toast, go });
}
async function claimLocal() {
  if (!account.email || !account.owner) return [];
  let locals; try { locals = (await store.listDecks()).filter((d) => d.slides?.length); } catch { return []; }
  if (!locals.length) return [];
  let existing = []; try { existing = (await api('GET', '/api/decks')).decks; } catch { /* the create below will fail the same way and we keep the local copy */ }
  const moved = [];
  for (const d of locals) {
    const target = d.published?.id && existing.some((x) => x.id === d.published.id && x.access === 'owner') ? d.published.id : (await api('POST', '/api/decks', {})).id;
    const map = {}, assets = {};
    for (const [aid, meta] of Object.entries(d.assets || {})) {
      const rec = await store.getAsset(d.id, aid); if (!rec) continue;
      const h = await hashBlob(rec.blob); map[aid] = h; assets[h] = { ...meta };
      await store.putAsset(target, h, { blob: rec.blob, w: rec.w, h: rec.h });
    }
    const slides = d.slides.filter((s) => s.type !== 'image' || map[s.asset]).map((s) => (s.asset ? { ...s, asset: map[s.asset] } : s));
    rememberCloud(target);
    const sy = openDeckSync(target, { uploadAssets: (force) => uploadMissing(target, sy.toJson().assets, force) });
    await sy.ready;
    sy.local({ ...d, assets, og: undefined, slides });
    const st = await sy.flush();
    sy.destroy();
    if (st !== 'saved') throw new Error('not saved');
    await store.deleteDeck(d.id);   // the account copy is complete: the device copy goes
    moved.push({ from: d.id, to: target });
  }
  return moved;
}

/* ---- the buttons that were Publish ---- */
$('btn-analytics').onclick = () => { if (cloud) go(`/e/${cloud.id}/analytics`); };
$('btn-share').onclick = async () => {
  if (!cloud) {
    await startSignIn({ reason: 'Sign in to share this deck. It moves into your account and stays private until you share it.' });
    return;
  }
  await flush();
  openShare({ id: cloud.id, title: deck.title, role: cloud.role, toast });
};

/* ---- routing ---- */
async function showAnalytics(id) {
  await leaveEditor();
  if (!account.email) { go('/', true); return; }
  let meta = null;
  try { meta = await api('GET', `/api/decks/${id}`); } catch { return showNeedAccess(id); }
  if (meta.role !== 'owner' && meta.role !== 'edit') { go(`/d/${id}`, true); return; }
  setMode('analytics');
  await renderAnalytics({ root: $('analytics'), id, title: meta.title, role: meta.role, go, toast, onShare: () => openShare({ id, title: meta.title, role: meta.role, toast }) });
}
async function showAccount() {
  await leaveEditor();
  setMode('account');
  const root = $('account');
  if (!account.email) {
    root.replaceChildren(el('div', { class: 'home-in need' }, el('h1', { id: 'acct-h', text: 'Profile' }), el('p', { class: 'muted', text: 'Sign in to manage your account.' }),
      el('p', { class: 'drop-actions' }, el('button', { class: 'btn primary', type: 'button', id: 'acct-signin', text: 'Sign in', onclick: async () => { if (await startSignIn({ reason: 'Sign in to manage your account.' })) showAccount(); } }))));
    return;
  }
  await renderAccount({ root, go, toast, onSignOutAll: () => signOut(true), onDeleted: async () => { await purgeCache(); await refreshAccount(); paintAccount(); } });
}
async function route() {
  if (/^\/account\/?$/.test(location.pathname)) return showAccount();
  const an = /^\/e\/([A-Za-z0-9_-]{16})\/analytics\/?$/.exec(location.pathname);
  if (an) return showAnalytics(an[1]);
  const m = /^\/e\/([A-Za-z0-9_-]{16})\/?$/.exec(location.pathname);
  if (m) return enterEditor(m[1]);
  if (account.email && account.configured) { await leaveEditor(); setMode('home'); home.show(); return; }
  await leaveEditor();
  setMode('editor');
  let start = null;
  try {
    const last = localStorage.getItem('decks:last'); if (last) start = await store.getDeck(last);
    if (start?.cloud) start = null;
    if (!start) start = (await store.listDecks())[0];
  } catch (e) { console.warn('storage unavailable', e); }
  if (!(start && await openDeck(start))) await freshDeck();
}

/* ---------------- boot ---------------- */
(async () => {
  await refreshAccount();
  await requireName();   // a brand-new account (code, link, Google without a usable name, passkey): one step, then the page the person came for
  const params = new URLSearchParams(location.search);
  paintAccount();
  onAccount(() => paintAccount());
  await route();
  document.documentElement.dataset.ready = '1';
  window.__editor = { lowres: () => lowSlides().length, upgrading: () => !!upgrade, get lastImport() { return lastImport; }, get selected() { return [...selSet]; }, get deck() { return deck; }, get cloud() { return cloud; }, select, present, flush, move, del, dup, closeMenu, go, account, home, applyRemote, people, get sel() { return sel; } };
  if (params.get('signin') === '1' && !account.email) {
    const next = params.get('next') || '';
    history.replaceState(null, '', location.pathname + (next ? `?next=${encodeURIComponent(next)}` : ''));
    startSignIn({ reason: 'Sign in to open this deck. We email you a 6-digit code, no password.', next });
  }
  if (params.get('signin') === 'done') {   // back from Google (api/auth/google/callback): carry on exactly as after the code dialog
    if (account.email) await afterSignIn(); else history.replaceState(null, '', '/');
  }
  if (!(await resumeAddPasskey({ go })) && !maybeOfferName({ toast })) maybeOfferPasskey({ toast, go });   // the name card first; the passkey offer waits for the next page
  if (params.get('signin') === '1' && account.email) { const next = params.get('next'); if (next && /^\/(d|e)\/[A-Za-z0-9_-]{16}$/.test(next)) location.replace(next); }
})();

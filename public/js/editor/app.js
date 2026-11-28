/* The editor. State lives in `deck` (plain JSON, see the format in lib/deckfmt.js) plus `blobs` (asset id -> image blob),
   both autosaved to IndexedDB. Rendering is small and direct: strip, stage, panel. */
import { store, newDeck, rid, pendingWrites } from './store.js';
import { pdfPages, MAX_PAGES } from './pdf.js';
import { PRESETS, themeOf, loadFont } from '../player/themes.js';
import { statementEl, drawStatement } from '../player/statement.js';
import { PACKS, playTransition } from '../player/fx.js';
import { createPlayer, playable } from '../player/player.js';
import { stageSync } from '../player/sync.js';
import { initPublish } from './publish.js';
import { cleanDeck } from '../player/schema.js';
import { illo } from './illo.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && k !== 'list' && k !== 'draggable') n[k] = v; else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter((x) => x != null && x !== false));
  return n;
};
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const EFFECT_NAMES = { none: 'None (cut)', fade: 'Fade' };
const nice = (e) => EFFECT_NAMES[e] || e[0].toUpperCase() + e.slice(1);

let deck = null, sel = 0, selStep = -1, drawing = matchMedia('(pointer: fine)').matches, saveT = 0, saving = Promise.resolve();
const blobs = new Map();   // asset id -> { blob, url }

/* ---------------- saving ---------------- */
const setSaved = (t) => { $('saved').textContent = t; };
const isBlank = () => !deck.slides.length && (!deck.title || deck.title === 'Untitled deck');
function touch() { setSaved('Saving…'); clearTimeout(saveT); saveT = setTimeout(flush, 400); }
function flush() {
  clearTimeout(saveT); saveT = 0;
  if (!deck || isBlank()) { setSaved(''); return saving; }
  deck.updatedAt = Date.now();
  const snapshot = JSON.parse(JSON.stringify(deck));
  saving = saving.then(() => store.putDeck(snapshot)).then(() => { setSaved('Saved on this device'); }, () => setSaved('Could not save (storage full?)'));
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
  const t = $('toast'); t.replaceChildren(msg, ...(action ? [' ', el('button', { class: 'btn sm', type: 'button', text: action.label, onclick: () => { action.run(); t.classList.remove('on'); } })] : []));
  t.style.pointerEvents = action ? 'auto' : 'none'; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), action ? 7000 : 3200);
}

/* ---------------- deck open / new ---------------- */
async function openDeck(raw) {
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
  $('title').value = deck.title === 'Untitled deck' ? '' : deck.title;
  try { localStorage.setItem('decks:last', deck.id); } catch {}
  renderAll();
  if (lost) toast(`${lost} slide${lost === 1 ? ' has' : 's have'} lost ${lost === 1 ? 'its' : 'their'} image on this device. Re-import the PDF to restore ${lost === 1 ? 'it' : 'them'}.`);
  return true;
}
const freshDeck = () => openDeck(newDeck());

/* ---------------- rendering ---------------- */
const cur = () => deck.slides[sel];
const urlOf = (aid) => blobs.get(aid)?.url || '';
const effectLabel = (sl, i) => (i === 0 ? '' : nice(sl.transition?.effect || 'fade'));

function renderAll() {
  const has = deck.slides.length > 0;
  $('empty').hidden = has; $('work').hidden = !has;
  ['btn-present', 'btn-presenter', 'btn-publish'].forEach((id) => { $(id).disabled = !has; });
  renderStrip(); renderStage(); renderPanel();
}

function thumbFor(sl) {
  if (sl.type === 'image' && !blobs.has(sl.asset)) return el('span', { class: 'missing', text: 'Image missing' });
  if (sl.type === 'image') return el('img', { src: urlOf(sl.asset), alt: '', decoding: 'async', draggable: false });
  const c = el('canvas', { width: 320, height: 180 }), th = themeOf(deck, sl);
  const paint = () => drawStatement(c, sl, th);
  paint(); loadFont(th.font).then(paint);
  c.dataset.sid = sl.id;
  return c;
}

let dragFrom = -1;
function renderStrip() {
  const list = $('strip'); list.replaceChildren();
  deck.slides.forEach((sl, i) => {
    const label = `Slide ${i + 1}${sl.title ? ': ' + sl.title : sl.type === 'statement' ? ': ' + (sl.lines?.[0] || 'statement').replace(/\*/g, '') : ''}`;
    const badges = [];
    if (i > 0 && sl.transition?.effect && sl.transition.effect !== 'none') badges.push(el('span', { class: 'sl-b', text: nice(sl.transition.effect) }));
    if (sl.steps?.length) badges.push(el('span', { class: 'sl-b', text: `${sl.steps.length} focus` }));
    const btn = el('button', { class: 'sl-btn', type: 'button', 'aria-label': label, onclick: () => select(i) },
      el('span', { class: 'sl-thumb' }, thumbFor(sl)),
      el('span', { class: 'sl-meta' }, el('span', { class: 'sl-n', text: i + 1 }), el('span', { class: 'sl-t', text: sl.title || (sl.type === 'statement' ? (sl.lines?.[0] || '').replace(/\*/g, '') : '') }), ...badges));
    const li = el('li', { class: 'sl', draggable: true, 'aria-current': i === sel ? 'true' : null }, btn);
    li.addEventListener('dragstart', (e) => { dragFrom = i; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); });
    li.addEventListener('dragend', () => { li.classList.remove('dragging'); list.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over')); });
    li.addEventListener('dragover', (e) => { if (dragFrom < 0) return; e.preventDefault(); li.classList.add('drag-over'); });
    li.addEventListener('dragleave', () => li.classList.remove('drag-over'));
    li.addEventListener('drop', (e) => { if (dragFrom < 0) return; e.preventDefault(); e.stopPropagation(); const f = dragFrom; dragFrom = -1; move(f, i); });
    list.appendChild(li);
  });
  list.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

const ro = new ResizeObserver(() => $('stage').style.setProperty('--u', $('stage').clientHeight / 100 + 'px'));
ro.observe($('stage'));

function renderStage() {
  const sl = cur(), content = $('content'), ov = $('ov');
  content.replaceChildren(); ov.replaceChildren();
  $('sb-up').disabled = sel === 0; $('sb-down').disabled = sel >= deck.slides.length - 1; $('sb-prev').disabled = sel === 0; $('sb-next').disabled = sel >= deck.slides.length - 1;
  if (!sl) return;
  if (sl.type === 'image' && !blobs.has(sl.asset)) {
    content.appendChild(el('div', { class: 'missing big', role: 'img', 'aria-label': 'Missing image' }, el('b', { text: "This slide's image is missing" }), el('span', { text: 'It is no longer stored on this device. Re-import the PDF to restore it, or delete this slide.' })));
    ov.className = 'ov';
  } else if (sl.type === 'image') {
    content.appendChild(el('img', { src: urlOf(sl.asset), alt: sl.title || `Slide ${sel + 1}`, draggable: false }));
    renderOverlay();
  } else if (sl.type === 'statement') {
    const th = themeOf(deck, sl); loadFont(th.font);
    const s = statementEl(sl, th); s.querySelectorAll('.dk-ln').forEach((l) => l.classList.add('on')); content.appendChild(s);
    ov.className = 'ov';
  }
  $('draw-hint').textContent = sl.type === 'image'
    ? (drawing ? 'Drag on the slide to add a focus step. Zoom glides the camera in; spotlight dims everything else.' : 'Drawing is off. Press "Add step" in the panel, or turn drawing on, then drag on the slide.')
    : 'Each line appears on its own when you advance. Wrap a word in *stars* to colour it.';
}

function renderOverlay() {
  const sl = cur(), ov = $('ov'); ov.replaceChildren();
  ov.className = 'ov' + (drawing && sl.type === 'image' ? ' draw' : '');
  for (const h of sl.hotspots || []) ov.appendChild(el('div', { class: 'hs-mark', style: pos(h), title: h.url }));
  (sl.steps || []).forEach((st, k) => {
    const b = el('button', {
      type: 'button', class: `stepbox ${st.kind === 'spotlight' ? 'spot' : ''} ${k === selStep ? 'sel' : ''}`, style: pos(st.rect),
      'aria-label': `Focus step ${k + 1}, ${st.kind}. Arrow keys move it, shift and arrows resize, Delete removes.`,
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

/* drawing a focus box */
{
  const ov = $('ov'); let start = null, tmp = null;
  const norm = (e) => { const r = ov.getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) }; };
  ov.addEventListener('pointerdown', (e) => {
    if (!drawing || cur()?.type !== 'image' || e.target !== ov || e.button) return;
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

/* ---------------- the side panel ---------------- */
const field = (label, input) => el('label', { class: 'field' }, el('span', { text: label }), input);
const seg = (opts, value, on) => el('div', { class: 'seg', role: 'group' }, ...opts.map(([v, t]) => el('button', { type: 'button', text: t, 'aria-pressed': String(v === value), onclick: (e) => { on(v); e.currentTarget.parentElement.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(opts[i][0] === v))); } })));
const sec = (title, ...kids) => el('section', { class: 'sec' }, el('h2', { text: title }), ...kids);

function renderPanel() {
  const p = $('panel'); p.replaceChildren();
  const sl = cur(); if (!sl) { p.appendChild(el('p', { class: 'muted', text: 'Import a PDF or add a statement slide to start.' })); return; }

  if (sl.type === 'image') {
    p.appendChild(sec('Slide', field('Title (used as alt text)', el('input', { type: 'text', value: sl.title || '', maxLength: 140, oninput: (e) => { sl.title = e.target.value; touch(); updateStripLabel(); } }))));
  } else {
    const ta = el('textarea', { value: (sl.lines || []).join('\n'), rows: 5, 'aria-describedby': 'st-help', oninput: (e) => { sl.lines = e.target.value.split('\n').map((l) => l.trim()).filter(Boolean); touch(); refreshStatement(); } });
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
  const select = el('select', { 'aria-label': 'Transition', disabled: first, onchange: (e) => { tr.effect = e.target.value; touch(); renderStrip(); range.disabled = ['none', 'fade'].includes(tr.effect); } },
    el('option', { value: 'none', text: 'None (cut)' }), el('option', { value: 'fade', text: 'Fade' }),
    ...Object.entries(PACKS).map(([pk, effs]) => el('optgroup', { label: pk[0].toUpperCase() + pk.slice(1) }, ...effs.map((e) => el('option', { value: e, text: nice(e) })))));
  select.value = tr.effect;
  const range = el('input', { type: 'range', min: 600, max: 3000, step: 100, value: tr.duration || 1300, 'aria-label': 'Transition length', disabled: first || ['none', 'fade'].includes(tr.effect), oninput: (e) => { tr.duration = +e.target.value; dur.textContent = (tr.duration / 1000).toFixed(1) + ' s'; touch(); } });
  const dur = el('span', { class: 'muted small', text: ((tr.duration || 1300) / 1000).toFixed(1) + ' s' });
  p.appendChild(sec('Transition into this slide',
    first ? el('p', { class: 'muted small', text: 'The first slide has no slide before it. Select another slide to set how it arrives.' }) : null,
    field('Effect', select), el('div', { class: 'field' }, el('span', { text: 'Length' }), el('div', { class: 'row' }, range, dur)),
    el('button', { class: 'btn', type: 'button', id: 'btn-preview', text: 'Preview with previous slide', disabled: first, onclick: previewTransition }),
    el('p', { class: 'muted small', text: 'Going back is always a quick fade. With reduced motion on, every transition is a crossfade.' })));

  if (sl.type === 'image') {
    const list = el('ol', { class: 'steps', id: 'steps' });
    p.appendChild(sec('Focus steps',
      el('p', { class: 'muted small', text: 'Each advance moves to the next step, then back to the whole slide.' }),
      el('div', { class: 'row' }, el('button', { class: 'btn sm', type: 'button', 'aria-pressed': String(drawing), text: 'Draw on slide', onclick: (e) => { drawing = !drawing; e.currentTarget.setAttribute('aria-pressed', String(drawing)); renderStage(); } }),
        el('button', { class: 'btn sm', type: 'button', text: 'Add step', onclick: () => addStep({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }) })), list));
    renderSteps();
  }

  const notes = el('textarea', { value: sl.notes || '', rows: 6, placeholder: 'Only you see these, in the presenter view.', oninput: (e) => { sl.notes = e.target.value; touch(); } });
  p.appendChild(sec('Speaker notes', notes, el('p', { class: 'muted small', text: 'Notes stay on this device and are not included when you publish.' })));
}

function renderSteps() {
  const list = $('steps'); if (!list) return; const sl = cur(); list.replaceChildren();
  sl.steps = sl.steps || [];
  sl.steps.forEach((st, k) => {
    const li = el('li', { class: 'step' + (k === selStep ? ' sel' : '') },
      el('div', { class: 'head' },
        el('span', { class: 'num' + (st.kind === 'spotlight' ? ' spot' : ''), text: k + 1 }),
        seg([['zoom', 'Zoom'], ['spotlight', 'Spotlight']], st.kind, (v) => { st.kind = v; touch(); renderSteps(); renderOverlay(); }),
        el('span', { style: 'flex:1' }),
        el('button', { class: 'iconbtn', type: 'button', 'aria-label': `Move step ${k + 1} earlier`, disabled: k === 0, text: '↑', onclick: () => moveStep(k, k - 1) }),
        el('button', { class: 'iconbtn', type: 'button', 'aria-label': `Move step ${k + 1} later`, disabled: k === sl.steps.length - 1, text: '↓', onclick: () => moveStep(k, k + 1) }),
        el('button', { class: 'iconbtn', type: 'button', 'aria-label': `Delete step ${k + 1}`, text: '✕', onclick: () => delStep(k) })),
      el('input', { type: 'text', value: st.label || '', placeholder: 'Caption (optional)', maxLength: 80, 'aria-label': `Caption for step ${k + 1}`, onfocus: () => selectStep(k, false), oninput: (e) => { st.label = e.target.value; touch(); } }));
    li.addEventListener('click', () => { if (selStep !== k) selectStep(k, false); });
    list.appendChild(li);
  });
  if (!sl.steps.length) list.appendChild(el('li', { class: 'muted small', text: 'No focus steps yet.' }));
}

function updateStripLabel() { renderStrip(); }
let refT = 0;
function refreshStatement() { renderStage(); clearTimeout(refT); refT = setTimeout(renderStrip, 250); }

/* ---------------- actions ---------------- */
function select(i) { sel = clamp(i, 0, deck.slides.length - 1); selStep = -1; renderStrip(); renderStage(); renderPanel(); }
function selectStep(k, rerender = true) { selStep = k; renderOverlay(); const items = $('steps')?.children; if (items) [...items].forEach((li, n) => li.classList.toggle('sel', n === k)); }
function addStep(rect) { const sl = cur(); sl.steps.push({ kind: 'zoom', rect }); selStep = sl.steps.length - 1; touch(); renderOverlay(); renderSteps(); renderStrip(); }
function delStep(k) { cur().steps.splice(k, 1); selStep = -1; touch(); renderOverlay(); renderSteps(); renderStrip(); }
function moveStep(a, b) { const s = cur().steps; s.splice(b, 0, s.splice(a, 1)[0]); selStep = b; touch(); renderOverlay(); renderSteps(); }

function move(a, b) {
  if (a === b || a < 0 || b < 0 || b >= deck.slides.length) return;
  const [s] = deck.slides.splice(a, 1); deck.slides.splice(b, 0, s);
  sel = b; touch(); renderStrip(); renderStage(); renderPanel();
}
function addStatement(at = sel + 1) {
  if (!deck.slides.length) at = 0;
  const sl = { id: rid(), type: 'statement', lines: ['Say the big thing *first*', 'then everything else'], align: 'left', size: 'l', transition: { effect: 'fade', duration: 1000 }, steps: [], notes: '' };
  deck.slides.splice(at, 0, sl); sel = at; selStep = -1; touch(); renderAll();
  $('panel').querySelector('textarea')?.focus();
}
function dup(i) {
  const c = JSON.parse(JSON.stringify(deck.slides[i])); c.id = rid(); deck.slides.splice(i + 1, 0, c); sel = i + 1; touch(); renderAll();
}
function del(i) {
  const [gone] = deck.slides.splice(i, 1); sel = clamp(i, 0, deck.slides.length - 1); selStep = -1; touch(); renderAll();
  toast('Slide deleted', { label: 'Undo', run: () => { deck.slides.splice(i, 0, gone); sel = i; touch(); renderAll(); } });
}

$('sb-prev').onclick = () => select(sel - 1); $('sb-next').onclick = () => select(sel + 1);
$('sb-up').onclick = () => move(sel, sel - 1); $('sb-down').onclick = () => move(sel, sel + 1);
$('sb-dup').onclick = () => dup(sel); $('sb-del').onclick = () => del(sel);
$('btn-statement').onclick = () => addStatement(); $('drop-statement').onclick = () => addStatement(0);
$('title').addEventListener('input', (e) => { deck.title = e.target.value.trim() || 'Untitled deck'; touch(); });
document.addEventListener('keydown', (e) => {   // left/right pick the slide when you are not typing
  if (!deck || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open], .present-root')) return;
  if (e.target.closest?.('input,textarea,select,.stepbox,[contenteditable]')) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { if (e.target.closest?.('.sl') || e.target === document.body) { e.preventDefault(); select(sel - 1); } }
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { if (e.target.closest?.('.sl') || e.target === document.body) { e.preventDefault(); select(sel + 1); } }
  if (e.target.closest?.('.sl') && (e.key === 'Delete')) { e.preventDefault(); del(sel); }
  if (e.target.closest?.('.sl') && e.altKey === false && e.shiftKey && e.key === 'ArrowUp') move(sel, sel - 1);
});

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
    const fx = playTransition($('edfx'), { effect: tr.effect, from, to, duration: tr.duration, reduced: reduced(), swap: () => content.replaceChildren(...keep) });
    await fx.done; content.replaceChildren(...keep);
  } catch (e) { console.warn('preview failed', e); renderStage(); }
  $('ov').style.visibility = ''; previewing = false; btn.disabled = false;
}

/* ---------------- present + presenter view ---------------- */
let live = null;
async function present(withPresenter) {
  if (live || !playable(deck).length) return;
  await flush();
  const root = el('div', { class: 'present-root', style: 'position:fixed;inset:0;z-index:400;background:#000' });
  document.body.appendChild(root);
  const wantFS = !!root.requestFullscreen;
  if (wantFS) try { await root.requestFullscreen(); } catch {}
  let player = null;
  const sync = stageSync(deck.id, { cmd: (...a) => player?.cmd(...a), state: () => player?.state() });
    const close = () => {
    if (!live) return; live = null; 
    player.destroy(); sync.close(); root.remove(); if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    $('btn-present').focus();
  };
  const startAt = deck.slides.slice(0, sel).filter((s) => s.type === 'image' || s.type === 'statement').length;
  player = createPlayer(root, deck, { assetUrl: urlOf, chrome: true, start: startAt, onExit: close, onState: (st) => sync.post(st) });
  live = { close, root };
  window.__player = player;
  await player.ready; root.focus();
}
$('btn-present').onclick = () => present();
$('btn-presenter').onclick = () => {
  window.open(`/presenter?deck=${encodeURIComponent(deck.id)}`, 'decks-presenter', 'popup,width=1180,height=720');
  present();
};

/* ---------------- import ---------------- */
let importing = false;
async function importFile(file) {
  if (importing || !file) return;
  if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) { problem('import-failed', 'That is not a PDF', 'Export your slides as a PDF from PowerPoint, Keynote, Google Slides or Canva, then drop it here.'); return; }
  if (file.size > 120 * 1024 * 1024) { problem('too-many-pages', 'That PDF is too big', 'It is over 120 MB. Compress it, or split it into smaller decks, and try again.'); return; }
  importing = true;
  if (!deck || (deck.slides.length === 0 && deck.title === 'Untitled deck')) { if (!deck) await freshDeck(); }
  const nice = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
  if (deck.slides.length === 0 && (!deck.title || deck.title === 'Untitled deck')) { deck.title = nice.slice(0, 120) || 'Untitled deck'; $('title').value = deck.title; }
  const dlg = $('dlg-import'), msg = $('imp-msg'), bar = $('imp-bar'), ac = new AbortController();
  $('imp-cancel').onclick = () => { ac.abort(); msg.textContent = 'Stopping…'; };
  msg.textContent = 'Loading the PDF reader…'; bar.value = 0; bar.removeAttribute('value'); dlg.showModal();
  let tooMany = 0, added = 0, total = 0, at = deck.slides.length;
  const had = deck.slides.length;
  try {
    for await (const pg of pdfPages(file, { signal: ac.signal, onTotal: (n, all) => { total = n; if (all > n) tooMany = all; } })) {
      const aid = rid();
      await store.putAsset(deck.id, aid, { blob: pg.blob, w: pg.w, h: pg.h });
      blobs.set(aid, { blob: pg.blob, url: URL.createObjectURL(pg.blob) });
      deck.assets[aid] = { w: pg.w, h: pg.h, type: pg.type, size: pg.blob.size };
      deck.slides.push({ id: rid(), type: 'image', asset: aid, title: pg.title, hotspots: pg.hotspots, transition: { effect: 'fade', duration: 1000 }, steps: [], notes: '' });
      added++; bar.max = total; bar.value = pg.index; msg.textContent = `Page ${pg.index} of ${total}`;
      setSaved('Saving…');
      if (added === 1) { $('empty').hidden = true; $('work').hidden = false; sel = at; renderAll(); } else if (added % 3 === 0) renderStrip();
      if (had === 0 && added === 1) deck.slides[0].transition.effect = 'none';
      await flush();   // the page's image is already committed (putAsset above); now the deck that points at it, so an interrupted import keeps every finished page
    }
    await flush();
    renderAll();
    if (tooMany) { dlg.close(); problem('too-many-pages', 'Only the first ' + MAX_PAGES + ' pages were imported', `Your PDF has ${tooMany} pages. Decks handle up to ${MAX_PAGES} slides, so the rest were left out.`); }
    else toast(ac.signal.aborted ? `Stopped. Kept ${added} slide${added === 1 ? '' : 's'}.` : `Imported ${added} slide${added === 1 ? '' : 's'}.`);
  } catch (e) {
    console.error(e);
    dlg.close(); problem('import-failed', added ? 'Import stopped early' : 'Could not read that PDF', added ? `Kept ${added} slides. ${e.message || ''}` : 'If it is password protected, remove the password and try again. If you are offline, the PDF reader could not load.');
    renderAll();
  } finally { dlg.close(); await flush(); importing = false; }
}
$('file').onchange = (e) => { importFile(e.target.files[0]); e.target.value = ''; };
$('btn-import').onclick = () => $('file').click(); $('drop-choose').onclick = () => $('file').click();
{
  let depth = 0; const veil = $('veil');
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; veil.hidden = false; } });
  addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; veil.hidden = true; } });
  addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('drop', (e) => { depth = 0; veil.hidden = true; if (!hasFiles(e)) return; e.preventDefault(); importFile(e.dataTransfer.files[0]); });
}

/* ---------------- decks list ---------------- */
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
        const pubd = d.published;
        if (!confirm(`Delete "${d.title}" from this device?${pubd ? ' It is also published, and the link keeps working unless you unpublish it.' : ''}`)) return;
        const row = ev.target.closest('li');
        await store.deleteDeck(d.id); if (d.id === deck.id) await freshDeck(); row.remove();
        if (pubd && confirm(`"${d.title}" is still published. Unpublish it now? The link stops working. (You can also do it later from the Published list.)`)) { if (await publish.unpublish(pubd.id, 'it')) fillPublished(); }
      } })));
  }
  $('dlg-decks').showModal();
  fillPublished();
}

/* The "Published" section: what is live on the server for this account, whether or not a local copy still exists. */
async function fillPublished() {
  const sec = $('pubsec'), ul = $('publist'); sec.hidden = true; ul.replaceChildren();
  let rows;
  try { rows = await publish.listPublished(); } catch { return; }   // not signed in, offline or not set up: nothing to show
  if (!rows.length) return;
  for (const r of rows) ul.appendChild(el('li', {},
    el('span', { class: 'nm' }, el('b', { text: r.title }), el('span', { text: `${r.published ? 'Live' : 'Unfinished upload'} · ${new Date(r.updated).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` })),
    r.published && deck?.published?.id === r.id ? el('button', { class: 'btn sm', type: 'button', text: 'Share', 'aria-label': `Share ${r.title}`, onclick: () => { $('dlg-decks').close(); publish.open(); } }) : null,
    r.published ? el('a', { class: 'btn sm', href: r.url, target: '_blank', rel: 'noopener', text: 'Open', 'aria-label': `Open ${r.title}` }) : null,
    el('button', { class: 'btn sm danger', type: 'button', text: 'Unpublish', 'aria-label': `Unpublish ${r.title}`, onclick: async (ev) => { if (await publish.unpublish(r.id, `"${r.title}"`)) { ev.target.closest('li').remove(); if (!ul.children.length) sec.hidden = true; } } })));
  sec.hidden = false;
}
$('btn-decks').onclick = showDecks; $('dk-close').onclick = () => $('dlg-decks').close();
$('dk-new').onclick = async () => { await flush(); $('dlg-decks').close(); await freshDeck(); $('title').focus(); };

/* ---------------- publish ---------------- */
const publish = initPublish({ getDeck: () => deck, blobs, save: flush, toast, urlOf });
$('btn-publish').onclick = () => publish.open();

/* ---------------- boot ---------------- */
(async () => {
  let start = null;
  try {
    const last = localStorage.getItem('decks:last'); if (last) start = await store.getDeck(last);
    if (!start) start = (await store.listDecks())[0];
  } catch (e) { console.warn('storage unavailable', e); }
  if (!(start && await openDeck(start))) await freshDeck();
  document.documentElement.dataset.ready = '1';
  window.__editor = { get deck() { return deck; }, select, present, flush };
})();

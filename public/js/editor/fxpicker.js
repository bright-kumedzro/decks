/* The transition picker: a summary of the current effect, and (opened) small tiles in groups that play a tiny preview of the
   effect on hover, focus or tap. The light effects preview with their real code (fx2.js) on two small coloured pictures; the
   Reveal effects (WebGL) get a light CSS look-alike, and "Preview with previous slide" plays the real thing.
   Keyboard: the tiles are one radio group (arrows move between tiles, Home/End, Space/Enter picks). */
import { DIRECTIONS } from '../player/schema.js';
import { PACKS } from '../player/fx.js';

const NAMES = { none: 'Cut', fade: 'Fade', push: 'Push', slideover: 'Slide over', wipe: 'Wipe', zoomin: 'Zoom in', zoomout: 'Zoom out', flip: 'Flip', cube: 'Cube', iris: 'Iris', blinds: 'Blinds', pixel: 'Pixel dissolve' };
export const effectName = (e) => NAMES[e] || e[0].toUpperCase() + e.slice(1);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
export const GROUPS = [
  { name: 'Simple', items: ['none', 'fade', 'push', 'slideover', 'wipe', 'zoomin', 'zoomout'] },
  { name: '3D', items: ['flip', 'cube'] },
  { name: 'Shapes', items: ['iris', 'blinds', 'pixel'] },
  { name: 'Cinematic', sub: Object.entries(PACKS).map(([k, v]) => ({ name: cap(k), pack: k, items: v })) },
];
const HUE = { fire: 18, water: 205, air: 175, earth: 32, lightning: 52, frost: 190, snow: 210, clone: 275, vortex: 255, spiral: 300, blade: 340, storm: 225, twister: 160, magma: 8, shuriken: 285, curl: 40, fold: 48, draw: 60 };
const DIR_LABEL = { l: 'Left', r: 'Right', u: 'Up', d: 'Down', h: 'Horizontal', v: 'Vertical' };
const DIR_GLYPH = { l: '←', r: '→', u: '↑', d: '↓', h: '↔', v: '↕' };
export const directionLabel = (d) => DIR_LABEL[d] || '';

const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k === 'style') n.style.cssText = v; else n.setAttribute(k, v === true ? '' : v); }
  n.append(...kids.flat().filter((x) => x != null && x !== false)); return n;
};

/* two tiny "slides" for the previews */
function mini(kind) {
  const c = document.createElement('canvas'); c.width = 128; c.height = 72; const x = c.getContext('2d');
  if (kind === 'a') { x.fillStyle = '#1f8fe6'; x.fillRect(0, 0, 128, 72); x.fillStyle = '#fff'; x.beginPath(); x.arc(40, 36, 17, 0, 7); x.fill(); x.fillRect(70, 26, 40, 7); x.fillRect(70, 40, 28, 7); }
  else { x.fillStyle = '#ff7a59'; x.fillRect(0, 0, 128, 72); x.fillStyle = '#1b1020'; x.fillRect(16, 14, 56, 9); x.fillRect(16, 30, 96, 7); x.fillRect(16, 44, 70, 7); x.fillStyle = '#fff'; x.fillRect(96, 12, 16, 16); }
  return c;
}

let fx2 = null;
const loadFx2 = () => (fx2 ||= import('../player/fx2.js').catch(() => null));

export function effectPicker({ effect, direction, disabled = false, onChange, id = 'fxp-body', open = false }) {
  let cur = effect, dir = direction || DIRECTIONS[effect]?.[0] || null;
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tiles = new Map();
  let playing = null;

  /* ----- previews ----- */
  async function play(name) {
    const t = tiles.get(name); if (!t || playing?.name === name) return;
    stop();
    const tp = t.querySelector('.tp'), token = {}; playing = { name, token, tp }; tp.classList.add('playing');
    if (reducedMotion()) { tp.classList.add('rm'); return; }
    const d = name === cur ? dir : DIRECTIONS[name]?.[0];
    const m = name !== 'none' && name !== 'fade' ? await loadFx2() : null;
    if (playing?.token !== token) return;
    if (m && m.EFFECTS.includes(name)) {
      const host = el('div', { class: 'tph' }); tp.appendChild(host);
      const drv = m.create(host, { effect: name, direction: d, from: mini('a'), to: mini('b') });
      playing.host = host; playing.drv = drv;
      const t0 = performance.now(), D = 1100;
      const tick = (now) => {
        if (playing?.token !== token) return;
        const p = Math.min(1, (now - t0) / D); drv.progress(p);
        if (p < 1) playing.raf = requestAnimationFrame(tick); else playing.timer = setTimeout(() => { if (playing?.token === token) stop(); }, 700);
      };
      playing.raf = requestAnimationFrame(tick);
    } else {   // fade, cut and the Reveal effects: a light CSS look-alike
      tp.classList.remove('go'); tp.offsetWidth; tp.classList.add('go');
      playing.timer = setTimeout(() => { if (playing?.token === token) stop(); }, 1700);
    }
  }
  function stop() {
    if (!playing) return;
    const p = playing; playing = null;
    cancelAnimationFrame(p.raf); clearTimeout(p.timer); p.drv?.destroy?.(); p.host?.remove(); p.tp.classList.remove('go', 'rm', 'playing');
  }
  /* Before any hover, every tile already shows its own effect caught half way (the real effect code, held still), so the tiles differ at a glance. */
  const frozen = [];
  async function freeze() {
    const m = await loadFx2(); if (!m) return;
    for (const [name, b] of tiles) {
      if (name === 'none' || name === 'fade' || !m.EFFECTS.includes(name)) continue;
      const tp = b.querySelector('.tp'); if (tp.querySelector('.frozen')) continue;
      const host = el('div', { class: 'tph frozen' }); tp.appendChild(host);
      try { const drv = m.create(host, { effect: name, direction: DIRECTIONS[name]?.[0], from: mini('a'), to: mini('b') }); drv.progress(0.5); frozen.push(drv); tp.classList.add('has-frozen'); } catch { host.remove(); }
    }
  }

  /* ----- pieces ----- */
  let kn = 0;
  const tileBody = (name, pack) => {
    const tp = el('span', { class: 'tp' + (pack ? ' gen gen-' + pack : name === 'fade' ? ' gen gen-fade' : name === 'none' ? ' gen gen-cut' : ''), style: (HUE[name] != null ? `--h:${HUE[name]};` : '') + `--k:${kn++ % 9}`, 'aria-hidden': 'true' }, el('i', { class: 'a' }), el('i', { class: 'b' }));
    if (!pack && name !== 'fade' && name !== 'none') { tp.replaceChildren(); const c = mini('a'); c.className = 'still'; tp.appendChild(c); }
    return [tp, el('span', { class: 'tl', text: effectName(name) })];
  };
  const tile = (name, pack) => {
    const b = el('button', { type: 'button', class: 'fxt', role: 'radio', 'data-effect': name, 'aria-checked': String(name === cur), tabindex: name === cur ? '0' : '-1', disabled: disabled || null, title: effectName(name) }, ...tileBody(name, pack));
    b.addEventListener('pointerenter', () => { if (!disabled) play(name); });
    b.addEventListener('pointerleave', stop);
    b.addEventListener('focus', () => { if (!disabled) play(name); });
    b.addEventListener('blur', stop);
    b.addEventListener('click', () => { if (disabled) return; choose(name); play(name); });
    tiles.set(name, b); return b;
  };

  const summary = el('div', { class: 'fxs' });
  const dirBox = el('div', { class: 'fxdir', role: 'group', 'aria-label': 'Direction' });
  const body = el('div', { class: 'fxp-body', id, hidden: !open });
  const toggle = el('button', { type: 'button', class: 'btn sm', 'aria-expanded': String(open), 'aria-controls': id, disabled: disabled || null, onclick: () => { const open = body.hidden; body.hidden = !open; toggle.setAttribute('aria-expanded', String(open)); toggle.textContent = open ? 'Done' : 'Change effect'; if (open) { search.focus(); freeze(); } } , text: open ? 'Done' : 'Change effect' });
  const search = el('input', { type: 'search', class: 'fxq', placeholder: 'Search effects', 'aria-label': 'Search effects', autocomplete: 'off', oninput: () => filter(search.value) });
  const groupsEl = el('div', { class: 'fxg-wrap', role: 'radiogroup', 'aria-label': 'Transition effect' });
  const none = el('p', { class: 'muted small', text: 'No effect matches.', hidden: true });

  for (const g of GROUPS) {
    const gEl = el('section', { class: 'fxg' }, el('h3', { text: g.name }));
    if (g.items) gEl.appendChild(el('div', { class: 'fxgrid' }, ...g.items.map((n) => tile(n))));
    else for (const sg of g.sub) gEl.append(el('h4', { text: sg.name }), el('div', { class: 'fxgrid' }, ...sg.items.map((n) => tile(n, sg.pack))));
    groupsEl.appendChild(gEl);
  }
  body.append(search, groupsEl, none);

  function filter(q) {
    q = q.trim().toLowerCase(); let any = false;
    for (const [n, b] of tiles) { const hit = !q || effectName(n).toLowerCase().includes(q) || n.includes(q); b.hidden = !hit; if (hit) any = true; }
    groupsEl.querySelectorAll('.fxg').forEach((g) => { g.hidden = ![...g.querySelectorAll('.fxt')].some((b) => !b.hidden); });
    groupsEl.querySelectorAll('.fxg h4').forEach((h) => { h.hidden = h.nextElementSibling.querySelectorAll('.fxt:not([hidden])').length === 0; });
    none.hidden = any;
  }

  function paint() {
    for (const [n, b] of tiles) { b.setAttribute('aria-checked', String(n === cur)); b.tabIndex = n === cur ? 0 : -1; }
    const dl = DIRECTIONS[cur];
    summary.replaceChildren(...[el('span', { class: 'fxs-name', text: effectName(cur) }), dl && dir ? el('span', { class: 'fxs-dir muted small', text: DIR_LABEL[dir] }) : null].filter(Boolean));
    dirBox.hidden = !dl;
    dirBox.replaceChildren(...(dl || []).map((d) => el('button', { type: 'button', class: 'dirb', 'aria-pressed': String(d === dir), 'aria-label': DIR_LABEL[d], title: DIR_LABEL[d], disabled: disabled || null, 'data-dir': d, text: DIR_GLYPH[d], onclick: () => { dir = d; paint(); onChange(cur, dir); replayCurrent(); } })));
  }
  const replayCurrent = () => { const t = tiles.get(cur); if (t && !body.hidden) { stop(); play(cur); } };

  function choose(name) {
    cur = name; dir = DIRECTIONS[name]?.[0] || null; paint(); onChange(cur, dir);
  }

  /* roving keyboard: arrows move over the visible tiles, by row for up/down */
  groupsEl.addEventListener('keydown', (e) => {
    const vis = [...tiles.values()].filter((b) => !b.hidden && !b.disabled); const i = vis.indexOf(document.activeElement); if (i < 0) return;
    const row = (b) => Math.round(b.getBoundingClientRect().top);
    const cols = vis.filter((b) => row(b) === row(vis[i])).length || 1;
    let j = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + cols, ArrowUp: i - cols, Home: 0, End: vis.length - 1 }[e.key];
    if (j === undefined) return;
    e.preventDefault(); e.stopPropagation(); j = Math.min(vis.length - 1, Math.max(0, j)); vis[j].focus();
  });
  // radio buttons are picked with Space or Enter (a native click)

  paint();
  if (open) freeze();
  const root = el('div', { class: 'fxp' }, el('div', { class: 'fxrow' }, summary, toggle), dirBox, body);
  return { root, setDisabled() {}, destroy() { stop(); frozen.forEach((d) => d.destroy?.()); } };
}

/* One styled, accessible dropdown for the whole app (there is no native select element anywhere: a test checks).
   A button shows the current value and a chevron; it opens a popover listbox that looks like the menus (menu.js): role="listbox"
   with role="option" rows, focus stays on the button and aria-activedescendant names the highlighted row (the ARIA "select-only
   combobox" pattern). Keyboard: Enter / Space / Down / Up open; Up, Down, Home, End move; typing jumps to a match; Enter or Space
   picks; Esc closes and keeps the focus; Tab closes and moves on. Mouse: click opens, click a row picks, click outside closes.
   The popover flips above the button when there is no room below, and is a bottom sheet on phones (640 px and narrower).
   Options: { value, label, description?, icon?, disabled? }; labels are set with textContent, icons are static SVG strings.
   createSelect({ options, value, label, onChange, id?, disabled?, className? }) -> { el, value, setValue, setOptions, setDisabled, open, close, destroy } */
const CHEVRON = '<svg class="caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
let uid = 0, openOne = null;
export const closeSelect = (refocus = false) => openOne?.close(refocus);

export function createSelect({ options = [], value, label = '', onChange, id, disabled = false, className = '' } = {}) {
  const n = ++uid, listId = `sel-list-${n}`, optId = (i) => `sel-${n}-o${i}`;
  let opts = options, cur = value ?? opts[0]?.value, active = -1, layer = null, list = null, typed = '', typedT = 0, dis = disabled;
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = `sel-btn ${className}`.trim(); if (id) btn.id = id;
  btn.setAttribute('role', 'combobox'); btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', listId);
  const txt = document.createElement('span'); txt.className = 'sel-v'; btn.append(txt);
  const chev = document.createElement('span'); chev.className = 'sel-c'; chev.innerHTML = CHEVRON; btn.append(chev);
  const idx = (v) => opts.findIndex((o) => o.value === v);
  const paint = () => {
    const o = opts[idx(cur)] || opts[0];
    txt.textContent = o ? o.label : '';
    btn.setAttribute('aria-label', label ? `${label}: ${o?.label || ''}` : o?.label || '');
    btn.disabled = dis; btn.setAttribute('aria-disabled', String(dis));
  };

  const enabled = () => opts.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
  const setActive = (i, scroll = true) => {
    if (!list) return;
    active = i;
    const rows = list.querySelectorAll('[role=option]');
    rows.forEach((c, k) => c.classList.toggle('active', k === i));
    if (i >= 0) { btn.setAttribute('aria-activedescendant', optId(i)); if (scroll) rows[i]?.scrollIntoView?.({ block: 'nearest' }); } else btn.removeAttribute('aria-activedescendant');
  };

  function place() {
    if (matchMedia('(max-width: 640px)').matches) return;   // the sheet is positioned by CSS
    const a = btn.getBoundingClientRect(), vh = innerHeight, vw = innerWidth, gap = 6;
    list.style.minWidth = Math.max(a.width, 220) + 'px';
    list.style.maxHeight = '';
    const h = list.offsetHeight, w = list.offsetWidth;
    const below = vh - a.bottom - gap - 8, above = a.top - gap - 8;
    const up = h > below && above > below;      // flip above when there is no room below and more room above
    const room = up ? above : below;
    if (h > room) list.style.maxHeight = Math.max(120, room) + 'px';
    const hh = Math.min(h, room);
    list.style.top = (up ? a.top - gap - hh : a.bottom + gap) + 'px';
    list.style.left = Math.min(Math.max(8, a.left), vw - w - 8) + 'px';
    list.classList.toggle('up', up);
  }

  function open() {
    if (dis || layer) return;
    openOne?.close(false);
    const phone = matchMedia('(max-width: 640px)').matches;
    layer = document.createElement('div'); layer.className = 'menu-layer sel-layer' + (phone ? ' is-sheet' : '');
    list = document.createElement('div'); list.className = 'menu sel-list' + (phone ? ' sheet' : ''); list.id = listId; list.setAttribute('role', 'listbox'); if (label) list.setAttribute('aria-label', label);
    if (phone && label) { const h = document.createElement('p'); h.className = 'menu-h'; h.textContent = label; list.append(h); }
    opts.forEach((o, i) => {
      const r = document.createElement('div'); r.className = 'menu-i sel-o' + (o.disabled ? ' off' : ''); r.id = optId(i); r.setAttribute('role', 'option'); r.setAttribute('aria-selected', String(o.value === cur));
      if (o.disabled) r.setAttribute('aria-disabled', 'true');
      if (o.icon) { const s = document.createElement('span'); s.className = 'menu-ic'; s.setAttribute('aria-hidden', 'true'); s.innerHTML = o.icon; r.append(s); }
      const t = document.createElement('span'); t.className = 'sel-t';
      const l = document.createElement('span'); l.className = 'sel-l'; l.textContent = o.label; t.append(l);
      if (o.description) { const d = document.createElement('span'); d.className = 'sel-d'; d.textContent = o.description; t.append(d); }
      r.append(t);
      const ck = document.createElement('span'); ck.className = 'sel-ck'; ck.setAttribute('aria-hidden', 'true'); ck.innerHTML = CHECK; r.append(ck);
      r.addEventListener('pointermove', () => { if (!o.disabled && active !== i) setActive(i, false); });
      r.addEventListener('click', (e) => { e.preventDefault(); if (!o.disabled) pick(i); });
      list.append(r);
    });
    if (phone) {
      const bg = document.createElement('div'); bg.className = 'sheet-bg'; bg.addEventListener('pointerdown', () => close(true)); layer.append(bg);
    }
    // a press on a row must not take the focus off the button: that blur would close the popover before the click completes (a held mouse button)
    layer.addEventListener('mousedown', (e) => { if (layer.contains(e.target)) e.preventDefault(); });
    layer.append(list);
    (btn.closest('dialog[open]') || document.body).append(layer);   // inside a modal dialog the popover must live in the dialog, or it would sit under it
    btn.setAttribute('aria-expanded', 'true');
    place();
    setActive(Math.max(0, idx(cur)));
    document.addEventListener('pointerdown', outside, true); addEventListener('resize', onResize); document.addEventListener('scroll', onResize, true);
    openOne = { close };
  }
  const outside = (e) => { if (!layer?.contains(e.target) && !btn.contains(e.target)) close(false); };
  const onResize = (e) => { if (e?.target instanceof Node && list?.contains(e.target)) return; close(false); };   // a window resize has the window as its target, which is not a Node
  function close(refocus = true) {
    if (!layer) return;
    layer.remove(); layer = null; list = null; active = -1; btn.setAttribute('aria-expanded', 'false'); btn.removeAttribute('aria-activedescendant');
    document.removeEventListener('pointerdown', outside, true); removeEventListener('resize', onResize); document.removeEventListener('scroll', onResize, true);
    if (openOne?.close === close) openOne = null;
    if (refocus) btn.focus({ preventScroll: true });
  }
  function pick(i) {
    const o = opts[i]; if (!o) return;
    const changed = o.value !== cur; cur = o.value; paint(); close(true);
    if (changed) onChange?.(cur, o);
  }

  btn.addEventListener('click', () => (layer ? close(true) : open()));
  btn.addEventListener('keydown', (e) => {
    if (dis || e.altKey || e.ctrlKey || e.metaKey) return;
    const en = enabled(), pos = en.indexOf(active);
    if (!layer) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); }
      else if (e.key.length === 1 && /\S/.test(e.key)) { e.preventDefault(); open(); type(e.key); }
      return;
    }
    const go = (k) => { e.preventDefault(); e.stopPropagation(); if (en.length) setActive(en[Math.min(en.length - 1, Math.max(0, k))]); };
    if (e.key === 'ArrowDown') go(pos + 1);
    else if (e.key === 'ArrowUp') go(pos < 0 ? en.length - 1 : pos - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(en.length - 1);
    else if (e.key === 'PageDown') go(pos + 5);
    else if (e.key === 'PageUp') go(pos - 5);
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (active >= 0) pick(active); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') close(false);
    else if (e.key.length === 1 && /\S/.test(e.key)) { e.preventDefault(); type(e.key); }
  });
  function type(ch) {
    clearTimeout(typedT); typed += ch.toLowerCase(); typedT = setTimeout(() => { typed = ''; }, 700);
    const en = enabled(), start = Math.max(0, en.indexOf(active));
    const from = typed.length > 1 ? start : start + 1;   // a repeated letter cycles; a longer prefix narrows from where you are
    const order = [...en.slice(from), ...en.slice(0, from)];
    const hit = order.find((i) => opts[i].label.toLowerCase().startsWith(typed));
    if (hit !== undefined) setActive(hit);
  }
  btn.addEventListener('blur', () => { setTimeout(() => { if (layer && document.activeElement !== btn && !layer.contains(document.activeElement)) close(false); }, 0); });
  paint();

  return {
    el: btn,
    get value() { return cur; },
    setValue(v) { cur = v; paint(); },
    setOptions(o, v) { opts = o; if (v !== undefined) cur = v; paint(); },
    setDisabled(b) { dis = !!b; if (dis) close(false); paint(); },
    open, close,
    destroy() { close(false); btn.remove(); },
  };
}

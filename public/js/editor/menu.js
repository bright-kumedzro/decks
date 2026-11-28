/* Small menus (and bottom sheets on phones) for the editor. role="menu": arrow keys, Home/End, Esc, Tab closes, focus goes back to
   the button that opened it. Labels are set with textContent only.
   openMenu(anchor, [{ label, hint?, icon?, onSelect, disabled?, danger? } | 'sep'], { sheet?, label?, align? }) */
let current = null;

export const closeMenu = (refocus = true) => current?.close(refocus);
export const menuOpen = () => !!current;

export function openMenu(anchor, items, { sheet = false, label = '', align = 'start' } = {}) {
  closeMenu(false);
  const layer = document.createElement('div'); layer.className = 'menu-layer' + (sheet ? ' is-sheet' : '');
  const menu = document.createElement('div'); menu.className = 'menu' + (sheet ? ' sheet' : ''); menu.setAttribute('role', 'menu'); if (label) menu.setAttribute('aria-label', label);
  if (sheet && label) { const h = document.createElement('p'); h.className = 'menu-h'; h.textContent = label; menu.appendChild(h); }
  const btns = [];
  for (const it of items) {
    if (it === 'sep') { const hr = document.createElement('div'); hr.className = 'menu-sep'; hr.setAttribute('role', 'separator'); menu.appendChild(hr); continue; }
    const b = document.createElement('button'); b.type = 'button'; b.className = 'menu-i' + (it.danger ? ' danger' : ''); b.setAttribute('role', 'menuitem'); b.tabIndex = -1;
    if (it.icon) { const s = document.createElement('span'); s.className = 'menu-ic'; s.setAttribute('aria-hidden', 'true'); s.innerHTML = it.icon; b.appendChild(s); }   // icons are static strings from this codebase
    const t = document.createElement('span'); t.className = 'menu-t'; t.textContent = it.label; b.appendChild(t);
    if (it.hint) { const h = document.createElement('span'); h.className = 'menu-k'; h.textContent = it.hint; b.appendChild(h); }
    if (it.disabled) { b.disabled = true; b.setAttribute('aria-disabled', 'true'); }
    b.addEventListener('click', () => { close(false); it.onSelect?.(); });
    menu.appendChild(b); if (!it.disabled) btns.push(b);
  }
  layer.appendChild(menu);
  if (sheet) { const bg = document.createElement('div'); bg.className = 'sheet-bg'; bg.addEventListener('pointerdown', () => close(true)); layer.prepend(bg); }
  document.body.appendChild(layer);
  anchor.setAttribute('aria-expanded', 'true');

  /* placement: under the button (or above when there is no room), kept inside the window */
  if (!sheet) {
    const a = anchor.getBoundingClientRect(), m = menu.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
    let left = align === 'end' ? a.right - m.width : a.left, top = a.bottom + 6;
    if (top + m.height > vh - 8) top = Math.max(8, a.top - m.height - 6);
    left = Math.min(Math.max(8, left), vw - m.width - 8);
    menu.style.left = left + 'px'; menu.style.top = top + 'px';
  }

  let n = 0;
  const focusAt = (k) => { n = (k + btns.length) % btns.length; btns[n]?.focus(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') close(true);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); focusAt(btns.indexOf(document.activeElement) + 1); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); focusAt(btns.indexOf(document.activeElement) - 1 + (btns.indexOf(document.activeElement) < 0 ? 1 : 0)); }
    else if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); focusAt(0); }
    else if (e.key === 'End') { e.preventDefault(); e.stopPropagation(); focusAt(btns.length - 1); }
  };
  menu.addEventListener('keydown', onKey);
  const outside = (e) => { if (!menu.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(false); };
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  const onResize = () => close(false);
  addEventListener('resize', onResize);

  function close(refocus) {
    if (current?.layer !== layer) return;
    current = null;
    document.removeEventListener('pointerdown', outside, true); removeEventListener('resize', onResize);
    layer.remove(); anchor.setAttribute('aria-expanded', 'false');
    if (refocus && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  current = { layer, close };
  focusAt(0);
  return { close };
}

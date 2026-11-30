/* A small explanation that opens from a button: on hover (mouse), on keyboard focus, and on tap or Enter/Space (it stays until you tap
   away, press Escape or the button again), so it works without a mouse and on a phone, unlike title=. The text is linked to the button
   with aria-describedby and is a role="tooltip"; the button reports aria-expanded. Text is set with textContent only.
   attachTip(button, text, id) -> { tip, close } ; the tip is a sibling after the button, placed with position: fixed, kept inside the window. */
export function attachTip(btn, text, id) {
  const tip = document.createElement('div');
  tip.className = 'tip'; tip.id = id; tip.setAttribute('role', 'tooltip'); tip.hidden = true; tip.textContent = text;
  btn.after(tip);
  btn.setAttribute('aria-describedby', id); btn.setAttribute('aria-expanded', 'false');
  let hover = false, focus = false, pin = false;
  const place = () => {
    const a = btn.getBoundingClientRect(), w = Math.min(300, innerWidth - 24);
    tip.style.width = w + 'px';
    tip.style.left = Math.max(12, Math.min(a.left, innerWidth - w - 12)) + 'px';
    const h = tip.offsetHeight, below = a.bottom + 8;
    tip.style.top = (below + h > innerHeight - 8 && a.top - h - 8 > 8 ? a.top - h - 8 : below) + 'px';
  };
  const sync = () => {
    const open = hover || focus || pin;
    if (open && tip.hidden) { tip.hidden = false; place(); }
    else if (!open && !tip.hidden) tip.hidden = true;
    btn.setAttribute('aria-expanded', String(open));
  };
  const close = () => { hover = focus = pin = false; sync(); };
  btn.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { hover = true; sync(); } });
  btn.addEventListener('pointerleave', () => { hover = false; sync(); });
  btn.addEventListener('focus', () => { if (btn.matches(':focus-visible')) { focus = true; sync(); } });
  btn.addEventListener('blur', () => { focus = false; sync(); });
  btn.addEventListener('click', () => { if (pin) close(); else { pin = true; sync(); } });   // a click keeps it open; the next one closes it
  btn.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !tip.hidden) { e.stopPropagation(); close(); } });
  document.addEventListener('pointerdown', (e) => { if (!tip.hidden && e.target !== btn && !btn.contains(e.target) && !tip.contains(e.target)) close(); }, true);
  addEventListener('resize', close); addEventListener('scroll', close, true);
  return { tip, close };
}

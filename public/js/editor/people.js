/* Who else is in the deck, drawn calmly: the avatar stack in the top bar, a coloured outline and tiny avatars on the filmstrip, live
   cursors on the stage, and a ring plus name chip on a field somebody else is editing.

   Everything shown comes from the server's presence (lib/collab.js): names, initials and colours are derived there from the account,
   and this file only ever puts them in the page with textContent. Nothing here is sent: the editor tells the stream where you are
   (slide, field, pointer) through live.set().

   createPeople({ bar, stage, cursors, strip, panel, titleWrap, slides(), jump(id), reduced() }) ->
     { set(peers), afterStrip(), afterPanel(), peers() } */
import { el } from './account.js';
import { openMenu } from './menu.js';

const MAX_AVATARS = 4, IDLE_MS = 3000, FIELD_NAME = { title: 'the title', notes: 'notes', lines: 'the lines', dtitle: 'the deck title' };
const fieldName = (f) => FIELD_NAME[f] || (/^step\d+$/.test(f) ? `step ${+f.slice(4) + 1}` : 'a field');
const POINTER = '<svg viewBox="0 0 20 22" aria-hidden="true"><path d="M2 1.5v16l4.4-4.1 3 6.6 3-1.4-3-6.4h6.1z" fill="currentColor" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';

export function createPeople({ bar, stage, cursors, strip, panel, titleWrap, slides, jump, reduced }) {
  let peers = [];
  const sig = { bar: '', strip: '', cursors: '', fields: '' };
  const idx = (sid) => slides().findIndex((s) => s.id === sid);
  /* one person once, however many tabs: the most recently heard from */
  const people = () => { const by = new Map(); for (const p of peers) { const o = by.get(p.k); if (!o || (p.at || 0) >= (o.at || 0)) by.set(p.k, p); } return [...by.values()].sort((a, b) => a.name.localeCompare(b.name) || a.k.localeCompare(b.k)); };
  const where = (p) => { const i = idx(p.s); return i >= 0 ? `slide ${i + 1}` : 'another slide'; };

  /* ---- top bar ---- */
  function paintBar() {
    const list = people();
    const key = list.map((p) => `${p.k}|${p.name}|${p.color}|${p.s}`).join(',') + '|' + slides().map((s) => s.id).join(',');
    if (key === sig.bar) return; sig.bar = key;
    bar.replaceChildren(); bar.hidden = !list.length;
    if (!list.length) return;
    const shown = list.slice(0, MAX_AVATARS), more = list.slice(MAX_AVATARS);
    for (const p of shown) {
      const b = el('button', { class: 'pav', type: 'button', 'data-k': p.k, style: `--pc:${p.color}`, 'aria-label': `${p.name}, ${p.email}, is on ${where(p)}. Go to their slide.`,
        onclick: () => { if (p.s && idx(p.s) >= 0) jump(p.s); } },
      el('span', { class: 'pav-i', 'aria-hidden': 'true', text: p.initial }), el('span', { class: 'pav-dot', 'aria-hidden': 'true' }),
      el('span', { class: 'pav-tip', 'aria-hidden': 'true' }, el('b', { text: p.name }), el('small', { text: `${p.email} · ${where(p)}` })));
      bar.append(b);
    }
    if (more.length) {
      bar.append(el('button', { class: 'pav pav-more', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `${more.length} more ${more.length === 1 ? 'person' : 'people'} here`,
        onclick: (e) => openMenu(e.currentTarget, list.map((p) => ({ label: `${p.name} · ${where(p)}`, hint: p.email, onSelect: () => { if (p.s && idx(p.s) >= 0) jump(p.s); } })), { label: 'People in this deck' }) },
      el('span', { class: 'pav-i', 'aria-hidden': 'true', text: `+${more.length}` })));
    }
  }

  /* ---- filmstrip ---- */
  function paintStrip(force) {
    const by = new Map();
    for (const p of people()) if (p.s) { if (!by.has(p.s)) by.set(p.s, []); by.get(p.s).push(p); }
    const key = [...by].map(([s, l]) => s + ':' + l.map((p) => p.k + p.color).join('.')).join(',') + '|' + slides().map((s) => s.id).join(',');
    if (key === sig.strip && !force) return; sig.strip = key;
    for (const li of strip.querySelectorAll('.sl')) {
      li.classList.remove('has-peer'); li.style.removeProperty('--pc'); li.querySelector('.sl-peers')?.remove();
      const l = by.get(li.dataset.sid); if (!l) continue;
      li.classList.add('has-peer'); li.style.setProperty('--pc', l[0].color);
      const box = el('span', { class: 'sl-peers', title: l.map((p) => p.name).join(', ') });
      for (const p of l.slice(0, 3)) box.append(el('span', { class: 'mini', style: `--pc:${p.color}`, 'aria-hidden': 'true', text: p.initial }));
      if (l.length > 3) box.append(el('span', { class: 'mini more', 'aria-hidden': 'true', text: `+${l.length - 3}` }));
      box.append(el('span', { class: 'sr', text: `${l.map((p) => p.name).join(', ')} ${l.length === 1 ? 'is' : 'are'} on this slide` }));
      li.append(box);
    }
  }

  /* ---- cursors: smoothed by CSS, faded after a few seconds without movement ---- */
  const nodes = new Map();
  function paintCursors() {
    const cur = slides().find((s) => s.id === stage.dataset.sid)?.id || stage.dataset.sid;
    const here = people().filter((p) => p.s === cur && p.x != null && p.y != null);
    const seen = new Set();
    for (const p of here) {
      seen.add(p.k);
      let n = nodes.get(p.k);
      if (!n) {
        n = { root: el('div', { class: 'pc', style: `--pc:${p.color}` }, el('span', { class: 'pc-a' }), el('span', { class: 'pc-l' })), at: 0 };
        n.root.querySelector('.pc-a').innerHTML = POINTER; n.root.querySelector('.pc-l').textContent = p.name;
        n.root.style.left = p.x * 100 + '%'; n.root.style.top = p.y * 100 + '%';
        cursors.append(n.root); nodes.set(p.k, n);
        requestAnimationFrame(() => n.root.classList.add('on'));
      }
      n.root.style.left = p.x * 100 + '%'; n.root.style.top = p.y * 100 + '%';
      n.moved = p.moved || Date.now();
      n.root.classList.toggle('idle', Date.now() - n.moved > IDLE_MS);
    }
    for (const [k, n] of nodes) if (!seen.has(k)) { n.root.remove(); nodes.delete(k); }
  }
  setInterval(() => { for (const n of nodes.values()) n.root.classList.toggle('idle', Date.now() - n.moved > IDLE_MS); }, 500);

  /* ---- fields somebody else is in ---- */
  function paintFields(force) {
    const cur = stage.dataset.sid || '';
    const list = people().filter((p) => p.f && (p.f === 'dtitle' || p.s === cur));
    const key = cur + '|' + list.map((p) => `${p.k}:${p.f}`).join(',');
    if (key === sig.fields && !force) return; sig.fields = key;
    document.querySelectorAll('.peer-ring').forEach((n) => { n.classList.remove('peer-ring'); n.style.removeProperty('--pc'); });
    document.querySelectorAll('.peer-chip').forEach((n) => n.remove());
    for (const p of list) {
      const target = p.f === 'dtitle' ? titleWrap.querySelector('#title-btn') : panel.querySelector(`[data-fid="${p.f}"]`);
      if (!target) continue;
      target.classList.add('peer-ring'); target.style.setProperty('--pc', p.color);
      const host = p.f === 'dtitle' ? titleWrap : target.closest('.sec, .step') || target.parentElement;
      host.classList.add('peer-host');
      host.append(el('span', { class: 'peer-chip' + (p.f === 'dtitle' ? ' below' : ''), style: `--pc:${p.color}`, role: 'status' }, el('i', { 'aria-hidden': 'true', text: p.initial }), `${p.name} is editing ${fieldName(p.f)}`));
    }
  }

  return {
    set(list) { peers = list || []; paintBar(); paintStrip(); paintCursors(); paintFields(); },
    afterStrip() { paintStrip(true); },
    afterPanel() { paintFields(true); },
    afterStage() { paintCursors(); },
    peers: () => people(),
    resetSigs() { sig.bar = sig.strip = sig.cursors = sig.fields = ''; },
  };
}

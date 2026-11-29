/* The Share dialog, like Google Sheets: People (invite by email as Can view or Can edit), General access (Restricted, or
   Anyone with the link can view) and Copy link. Only the owner changes anything; editors see it read-only.
   openShare({ id, title, role, url, toast, onClose }) */
import { el, api, avatar, account } from './account.js';
import { createSelect } from '../ui/select.js';
import { mountLinks } from './share-links.js';

const MAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/, MAX_TO = 10, NOTE_MAX = 280;
const ROLE_OPTS = [{ value: 'view', label: 'Can view' }, { value: 'edit', label: 'Can edit' }];
const ACCESS_OPTS = [
  { value: 'restricted', label: 'Restricted', description: 'Only people with access can open it' },
  { value: 'link_view', label: 'Anyone with the link', description: 'Anyone with the link can view, no sign-in' },
];
const LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const GLOBE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/></svg>';

let dlg = null;
export async function openShare({ id, title, role, toast, onClose }) {
  if (dlg) { try { dlg.close(); } catch {} dlg.remove(); }
  const isOwner = role === 'owner';
  const d = dlg = el('dialog', { class: 'dlg wide share', id: 'dlg-share', 'aria-labelledby': 'sh-title' });
  const link = `${location.origin}/d/${id}`;
  let state = { owner: '', general: 'restricted', members: [] };
  const msg = el('p', { class: 'muted small', role: 'status', id: 'sh-msg', text: '' });
  const people = el('ul', { class: 'people', id: 'sh-people', 'aria-label': 'People with access' });
  const generalBox = el('div', { class: 'general', id: 'sh-general' });
  const links = isOwner ? mountLinks({ id, msg, toast }) : null;
  const close = el('button', { class: 'btn primary', type: 'button', id: 'sh-done-btn', text: 'Done', onclick: () => d.close() });
  d.append(el('h2', { id: 'sh-title', text: `Share “${title || 'Untitled deck'}”` }));

  /* ---- add people (owner only) ---- */
  const pending = [];
  let add = null, roleSel = null;
  if (isOwner) {
    const chips = el('div', { class: 'chips', id: 'sh-chips' });
    const input = el('input', { type: 'text', id: 'sh-in', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, placeholder: 'Add people by email', 'aria-label': 'Email addresses to share with' });
    roleSel = createSelect({ options: ROLE_OPTS, value: 'view', label: 'Role for the people you add', id: 'sh-role', className: 'sm' });
    const note = el('textarea', { id: 'sh-note', rows: 2, maxLength: NOTE_MAX, placeholder: 'Add a note (optional)', 'aria-label': 'Note (optional, up to 280 characters)' });
    const count = el('span', { class: 'muted small', text: `0 / ${NOTE_MAX}` });
    const notify = el('input', { type: 'checkbox', id: 'sh-notify', checked: true });
    const send = el('button', { class: 'btn primary', type: 'button', id: 'sh-send', text: 'Share', disabled: true });
    const draw = () => {
      for (const c of [...chips.querySelectorAll('.chip')]) c.remove();
      for (const e of pending) input.before(el('span', { class: 'chip' }, e, el('button', { type: 'button', class: 'chip-x', 'aria-label': `Remove ${e}`, text: '×', onclick: () => { pending.splice(pending.indexOf(e), 1); draw(); input.focus(); } })));
      if (!input.isConnected) chips.append(input);
      send.disabled = !pending.length && !input.value.trim();
      detail.hidden = !pending.length && !input.value.trim();
    };
    /* what was typed or pasted becomes chips (space, comma, semicolon, new line); the last word stays in the box until Enter or blur */
    const take = (final) => {
      const parts = input.value.split(/[\s,;]+/), tail = final ? [] : [parts.pop()], keep = []; let full = false;
      for (const t of parts.filter(Boolean)) {
        const e = t.toLowerCase();
        if (e.length > 254 || !MAIL_RE.test(e)) { keep.push(t); continue; }
        if (pending.includes(e)) continue;
        if (pending.length >= MAX_TO) { full = true; keep.push(t); continue; }
        pending.push(e);
      }
      input.value = [...keep, ...tail].join(' ');
      msg.className = keep.length ? 'err small' : 'muted small';
      msg.textContent = full ? `Up to ${MAX_TO} people at a time.` : keep.length ? `Not an email address: ${keep.slice(0, 3).join(', ')}${keep.length > 3 ? '…' : ''}` : '';
      draw();
    };
    input.addEventListener('input', () => take(false));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); take(true); }
      else if (e.key === 'Backspace' && !input.value && pending.length) { pending.pop(); draw(); }
    });
    input.addEventListener('blur', () => take(true));
    chips.addEventListener('click', (e) => { if (e.target === chips) input.focus(); });
    note.addEventListener('input', () => { count.textContent = `${[...note.value].length} / ${NOTE_MAX}`; });
    send.onclick = async () => {
      take(true);
      if (!pending.length) { msg.className = 'err small'; msg.textContent = 'Add at least one email address.'; return; }
      send.disabled = true; msg.className = 'muted small'; msg.textContent = 'Sharing…';
      try {
        const r = await api('POST', `/api/decks/${id}/members`, { emails: pending, role: roleSel.value, note: note.value, notify: notify.checked });
        state.members = r.members; drawPeople();
        msg.textContent = `Shared with ${pending.length} ${pending.length === 1 ? 'person' : 'people'}${r.notified ? ` and notified ${r.notified}` : ''}.${r.rejected ? ` ${r.rejected} did not look like an address and was skipped.` : ''}`;
        pending.length = 0; input.value = ''; note.value = ''; count.textContent = `0 / ${NOTE_MAX}`; draw();
      } catch (e) { msg.className = 'err small'; msg.textContent = e.message || 'Could not share. Try again.'; send.disabled = false; }
    };
    const detail = el('div', { class: 'sh-detail', hidden: true }, el('div', { class: 'sh-note' }, note, count), el('div', { class: 'sh-row' }, el('label', { class: 'chk' }, notify, el('span', { text: 'Notify people' })), send));
    add = el('div', { class: 'sh-add' }, el('div', { class: 'sh-addrow' }, chips, roleSel.el), detail);
    draw();
  }

  /* ---- who has access ---- */
  function drawPeople() {
    const mine = state.owner === account.email, oName = mine ? account.nameSet ? account.name : '' : state.ownerName || '';
    const rows = [el('li', { class: 'person owner' }, avatar(state.owner, 32, oName), el('span', { class: 'pe' }, el('b', {}, oName || state.owner, oName && mine ? el('span', { class: 'you', text: ' (you)' }) : null), el('span', { class: 'muted small', text: oName ? state.owner : mine ? 'You' : 'Owner' })), el('span', { class: 'role-fixed', text: 'Owner' }))];
    for (const m of state.members) {
      const right = isOwner
        ? (() => { const s = createSelect({ options: [...ROLE_OPTS, { value: 'remove', label: 'Remove access' }], value: m.role, label: `Access for ${m.email}`, className: 'sm', onChange: (v) => change(m, v) }); return s.el; })()
        : el('span', { class: 'role-fixed', text: m.role === 'edit' ? 'Can edit' : 'Can view' });
      rows.push(el('li', { class: 'person', 'data-email': m.email }, avatar(m.email, 32, m.name), el('span', { class: 'pe' }, el('b', { text: m.name || m.email }), m.name ? el('span', { class: 'muted small', text: m.email }) : null), right));
    }
    people.replaceChildren(...rows);
  }
  async function change(m, v) {
    try {
      if (v === 'remove') { await api('DELETE', `/api/decks/${id}/members/${encodeURIComponent(m.email)}`); state.members = state.members.filter((x) => x.email !== m.email); msg.className = 'muted small'; msg.textContent = `${m.email} no longer has access.`; }
      else { await api('PATCH', `/api/decks/${id}/members/${encodeURIComponent(m.email)}`, { role: v }); m.role = v; msg.className = 'muted small'; msg.textContent = `${m.email} can now ${v === 'edit' ? 'edit' : 'view'}.`; }
    } catch (e) { msg.className = 'err small'; msg.textContent = e.message || 'Could not change that.'; }
    drawPeople();
  }

  /* ---- general access ---- */
  function drawGeneral() {
    const open = state.general === 'link_view';
    const explain = el('p', { class: 'muted small', id: 'sh-explain', text: open ? 'Anyone on the internet with the link can view this deck, without signing in. Only the people above can edit it.' : 'Only the owner and the people above can open this deck. They sign in with the email you shared it with.' });
    const icon = el('span', { class: 'ga-ic', 'aria-hidden': 'true' }); icon.innerHTML = open ? GLOBE : LOCK;
    const sel = isOwner ? createSelect({ options: ACCESS_OPTS, value: state.general, label: 'General access', id: 'sh-access', onChange: async (v) => {
      try { await api('PATCH', `/api/decks/${id}`, { general: v }); state.general = v; msg.className = 'muted small'; msg.textContent = v === 'link_view' ? 'Anyone with the link can now view.' : 'Back to restricted: only people with access can open it.'; }
      catch (e) { msg.className = 'err small'; msg.textContent = e.message || 'Could not change that.'; sel.setValue(state.general); }
      drawGeneral();
    } }) : null;
    links?.setGeneral(state.general);
    generalBox.replaceChildren(icon, el('div', { class: 'ga-t' }, isOwner ? sel.el : el('b', { id: 'sh-access-ro', text: ACCESS_OPTS.find((o) => o.value === state.general).label }), explain,
      isOwner ? null : el('p', { class: 'muted small', id: 'sh-ro-note', text: 'Only the owner can change access.' })));
  }

  const copy = el('button', { class: 'btn', type: 'button', id: 'sh-copy', text: 'Copy link' });
  let ct = 0;
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(link); } catch { const t = el('input', { value: link }); d.append(t); t.select(); try { document.execCommand('copy'); } catch {} t.remove(); }
    copy.textContent = 'Copied ✓'; copy.classList.add('copied'); toast?.('Link copied');
    clearTimeout(ct); ct = setTimeout(() => { copy.textContent = 'Copy link'; copy.classList.remove('copied'); }, 2200);
  };
  const linkNote = el('p', { class: 'muted small', id: 'sh-link-note', text: '' });
  const paintLinkNote = () => { linkNote.textContent = state.general === 'link_view' ? 'The link works for anyone.' : 'With Restricted, the link only works for people who have access.'; };

  d.append(...[add].filter(Boolean), el('h3', { class: 'subh', text: 'People with access' }), people, el('h3', { class: 'subh', text: 'General access' }), generalBox, ...(links ? [el('h3', { class: 'subh', text: 'Links' }), links.box] : []), msg,
    el('div', { class: 'dlg-actions sh-foot' }, el('div', { class: 'sh-linkbox' }, copy, linkNote), close));
  document.body.append(d);
  d.addEventListener('close', () => { d.remove(); if (dlg === d) dlg = null; onClose?.(state); });
  d.showModal();
  try {
    const r = await api('GET', `/api/decks/${id}/members`);
    state = { owner: r.owner, ownerName: r.ownerName || '', general: r.general, members: r.members };
  } catch (e) { msg.className = 'err small'; msg.textContent = 'Could not load who has access.'; }
  drawPeople(); drawGeneral(); paintLinkNote(); links?.load();
  const gen = generalBox; new MutationObserver(paintLinkNote).observe(gen, { childList: true });
  return d;
}

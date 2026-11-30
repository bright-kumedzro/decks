/* The Links part of the Share dialog (owner only): named links, one per recipient, each with its own switch, optional expiry and
   optional "ask for email" gate; plus the deck's settings (how you hear about views; ask for email on the general link).
   No native select and no browser dialogs: custom select, styled text date input, confirmDialog.
   mountLinks({ id, dlg, msg, toast }) -> { box, setGeneral(value), load() } */
import { el, api } from './account.js';
import { createSelect } from '../ui/select.js';
import { confirmDialog } from '../ui/confirm.js';
import { MODES, modeHint } from '../doc/notify.js';

const EXP = [{ value: 'none', label: 'No expiry' }, { value: '1', label: '1 day' }, { value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: 'custom', label: 'Pick a date…' }];
const fmt = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
/* an expiry choice to an ISO time: null = none, undefined = not valid. A typed date means the end of that day. */
export function expiryOf(choice, typed) {
  if (choice === 'none') return null;
  if (choice !== 'custom') return new Date(Date.now() + Number(choice) * 86400_000).toISOString();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(typed).trim());
  if (!m) return undefined;
  const d = new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59);
  return d.getMonth() === +m[2] - 1 && d.getTime() > Date.now() ? d.toISOString() : undefined;
}
const sw = (id, text, checked, onchange) => { const i = el('input', { type: 'checkbox', id, role: 'switch', checked: !!checked, onchange: () => onchange(i) }); return { i, el: el('label', { class: 'sw' }, i, el('span', { text })) }; };

export function mountLinks({ id, msg, toast }) {
  let links = [], set = { mode: 'links', askEmail: false }, general = 'restricted', adding = false;
  const list = el('div', { class: 'sh-links', id: 'sh-links' });
  const addBtn = el('button', { class: 'btn', type: 'button', id: 'sh-addlink', text: 'Add a link', onclick: () => { adding = true; draw(); list.querySelector('#lk-new input[type=text]')?.focus(); } });
  const say = (t, err) => { msg.className = (err ? 'err' : 'muted') + ' small'; msg.textContent = t; };
  /* how the owner hears about views: one mode per deck (public/js/doc/notify.js); a custom select, never a native one */
  const modeNote = el('p', { class: 'muted small', id: 'sh-notify-hint', text: modeHint('links') });
  const modeSel = createSelect({ options: MODES.map((m) => ({ value: m.value, label: m.label, description: m.hint })), value: 'links', label: 'Emails about views', id: 'sh-notify-mode', onChange: async (v) => {
    const was = set.mode;
    try { set = await api('PATCH', `/api/decks/${id}/settings`, { mode: v }); modeNote.textContent = modeHint(set.mode); say(set.mode === 'off' ? 'No more emails about views.' : 'Saved.'); }
    catch (e) { modeSel.setValue(was); modeNote.textContent = modeHint(was); say(e.message, true); }
  } });
  const notify = { el: el('div', { class: 'sh-mode' }, el('span', { class: 'sh-mode-l', id: 'sh-notify-l', text: 'Emails about views' }), modeSel.el, modeNote) };
  const gate = sw('sh-gate-main', 'Ask for email before viewing, on the general link', false, async (i) => { try { set = await api('PATCH', `/api/decks/${id}/settings`, { askEmail: i.checked }); say(set.askEmail ? 'Viewers on the general link are asked for an email first. It is not verified.' : 'The general link no longer asks for an email.'); } catch (e) { i.checked = !i.checked; say(e.message, true); } });
  const settings = el('div', { class: 'sh-set' }, notify.el, gate.el);

  /* the editor of one link (or of a new one) */
  function editor(l) {
    const name = el('input', { type: 'text', maxLength: 60, value: l?.name || '', placeholder: 'Name, for example Investor, Acme', 'aria-label': 'Link name' });
    const sel = createSelect({ options: EXP, value: l?.expires ? 'custom' : 'none', label: 'Expires', className: 'sm', onChange: (v) => { date.hidden = v !== 'custom'; if (v === 'custom') date.focus(); } });
    const date = el('input', { type: 'text', inputMode: 'numeric', placeholder: 'YYYY-MM-DD', maxLength: 10, 'aria-label': 'Expiry date, year-month-day', hidden: !l?.expires, value: l?.expires ? l.expires.slice(0, 10) : '' });
    const ask = sw(l ? `ask-${l.id}` : 'ask-new', 'Ask for email before viewing', l?.askEmail, () => {});
    const save = el('button', { class: 'btn primary sm', type: 'button', text: l ? 'Save' : 'Create link' });
    const cancel = el('button', { class: 'btn sm', type: 'button', text: l ? 'Close' : 'Cancel', onclick: () => { adding = false; open = null; draw(); } });
    save.onclick = async () => {
      const exp = sel.value === 'custom' && l?.expires && date.value === l.expires.slice(0, 10) ? l.expires : expiryOf(sel.value, date.value);
      if (exp === undefined) return say('Enter a date in the future as YYYY-MM-DD, for example 2027-01-31.', true);
      if (!name.value.trim()) return say('Give the link a name.', true);
      save.disabled = true;
      try {
        const body = { name: name.value, expires: exp, askEmail: ask.i.checked };
        if (l) { const r = await api('PATCH', `/api/decks/${id}/links/${l.id}`, body); links = links.map((x) => (x.id === l.id ? r.link : x)); say('Link saved.'); }
        else { const r = await api('POST', `/api/decks/${id}/links`, body); links.push(r.link); adding = false; say(`Link “${r.link.name}” created. Copy it and send it to them.`); }
        open = null; draw();
      } catch (e) { say(e.message || 'Could not save.', true); save.disabled = false; }
    };
    const del = l ? el('button', { class: 'btn sm danger', type: 'button', text: 'Delete link', onclick: async () => {
      if (!(await confirmDialog({ title: `Delete the link “${l.name}”?`, message: 'It stops working at once. Visits already recorded stay in Analytics.', confirm: 'Delete link' }))) return;
      try { await api('DELETE', `/api/decks/${id}/links/${l.id}`); links = links.filter((x) => x.id !== l.id); open = null; say('Link deleted.'); draw(); } catch (e) { say(e.message, true); }
    } }) : null;
    return el('div', { class: 'lk-edit', id: l ? `lk-edit-${l.id}` : 'lk-new' }, name, el('div', { class: 'lk-row' }, sel.el, date), ask.el, el('div', { class: 'lk-row' }, save, cancel, del));
  }

  let open = null;
  const copy = (l, b) => async () => {
    try { await navigator.clipboard.writeText(l.url); } catch { const t = el('input', { value: l.url }); document.body.append(t); t.select(); try { document.execCommand('copy'); } catch {} t.remove(); }
    b.textContent = 'Copied ✓'; toast?.('Link copied'); setTimeout(() => { b.textContent = 'Copy link'; }, 2000);
  };
  function row(l) {
    const on = el('input', { type: 'checkbox', role: 'switch', checked: l.enabled, 'aria-label': `Link “${l.name}” is on`, onchange: async () => {
      try { const r = await api('PATCH', `/api/decks/${id}/links/${l.id}`, { enabled: on.checked }); links = links.map((x) => (x.id === l.id ? r.link : x)); say(on.checked ? `“${l.name}” is on.` : `“${l.name}” is off: it shows a “turned off” page.`); draw(); }
      catch (e) { on.checked = !on.checked; say(e.message, true); }
    } });
    const cp = el('button', { class: 'btn sm', type: 'button', text: 'Copy link' }); cp.onclick = copy(l, cp);
    const bits = [`${l.opens} ${l.opens === 1 ? 'open' : 'opens'}`, l.expires ? `${l.state === 'expired' ? 'Expired' : 'Expires'} ${fmt(l.expires)}` : 'No expiry', l.askEmail ? 'Asks for email' : ''].filter(Boolean).join(' · ');
    const ed = el('button', { class: 'btn sm ghost', type: 'button', 'aria-expanded': String(open === l.id), text: 'Edit', onclick: () => { open = open === l.id ? null : l.id; adding = false; draw(); } });
    return el('div', { class: 'lk', 'data-id': l.id }, el('div', { class: 'lk-top' }, el('span', { class: 'lk-name', text: l.name }), el('span', { class: 'lk-state ' + l.state, text: l.state === 'on' ? 'On' : l.state === 'off' ? 'Off' : 'Expired' }), el('label', { class: 'sw' }, on), cp, ed),
      el('div', { class: 'lk-meta', text: bits }), open === l.id ? editor(l) : null);
  }
  function draw() {
    list.replaceChildren(...[...links.map(row), adding ? editor(null) : null, adding ? null : el('div', {}, addBtn),
      links.length || adding ? null : el('p', { class: 'muted small', text: 'A named link is for one person or company. It opens the deck even when General access is Restricted, and you can see who used it in Analytics.' })].filter(Boolean));
  }
  const box = el('div', { id: 'sh-linksec' }, list, settings);
  return {
    box,
    setGeneral(v) { general = v; gate.el.hidden = v !== 'link_view'; },
    async load() {
      try { [links, set] = await Promise.all([api('GET', `/api/decks/${id}/links`).then((r) => r.links), api('GET', `/api/decks/${id}/settings`)]); modeSel.setValue(set.mode); modeNote.textContent = modeHint(set.mode); gate.i.checked = set.askEmail; }
      catch { say('Could not load links.', true); }
      gate.el.hidden = general !== 'link_view'; draw();
    },
  };
}

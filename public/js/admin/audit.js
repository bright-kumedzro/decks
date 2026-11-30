/* Audit: the security log. Filter by person, deck, what happened and dates; newest first; CSV. auditTable() is also used for a person's or a deck's History tab. */
import { el, num, stamp, actionName, detailText, who, place, link, field, saveText, qs, debounce, empty, table } from './common.js';
import { createSelect } from '../ui/select.js';

const rowActor = (r) => (r.actor.id ? link('/admin/users/' + r.actor.id, who(r.actor) || r.actor.email) : r.actor.label);
const rowTarget = (r) => {
  const t = r.target;
  if (!t) return r.deck ? link('/admin/decks/' + r.deck, 'Deck ' + r.deck.slice(0, 8) + '…', { class: 'mono' }) : '';
  if (t.kind === 'user') return t.email ? link('/admin/users/' + t.id, who(t)) : t.label;
  if (t.kind === 'deck') return link('/admin/decks/' + t.id, 'Deck ' + t.id.slice(0, 8) + '…', { class: 'mono' });
  return `${t.kind} ${String(t.id).slice(0, 10)}`;
};
const rowDetails = (r) => [detailText(r.details), r.reason ? `Reason given: ${r.reason}` : ''].filter(Boolean).join(' · ') || '';

/* { call, fixed?: { user? | deck? }, exportable?, toast, id? } -> an element holding the filters, the table and "Show older" */
export function auditTable({ call, fixed = null, exportable = true, toast, id = 'au', sync = null, initial = {} }) {
  const st = { person: initial.person || '', deck: initial.deck || '', action: initial.action || '', from: initial.from || '', to: initial.to || '' };
  const root = el('div', { id }), list = el('div', { 'aria-live': 'polite' });
  let rows = [], next = null, actions = [];
  const args = () => ({ ...st, ...(fixed || {}) });
  const actSel = createSelect({ options: [{ value: '', label: 'Anything' }], value: '', label: 'What happened', id: id + '-action', onChange: (v) => { st.action = v; reload(); } });
  const mk = (key, label, type, cls = '') => field(label, el('input', { type, id: `${id}-${key}`, value: st[key], autocomplete: 'off', ...(type === 'date' ? { onchange: (e) => { st[key] = e.target.value; reload(); } } : { oninput: debounce((e) => { st[key] = e.target.value.trim(); reload(); }) }) }), cls);
  const exp = el('button', { class: 'btn', type: 'button', id: id + '-export', text: 'Download CSV', onclick: async () => {
    exp.disabled = true;
    try { const r = await call('POST', 'audit/export', args()); saveText(r.filename, r.csv); toast(`Downloaded ${num(r.count)} entries`); }
    catch (e) { toast(e.status === 429 ? 'You can download a few times an hour. Try again later.' : 'Could not download. Try again.'); }
    exp.disabled = false;
  } });
  if (!fixed) root.append(el('div', { class: 'adm-filters' }, mk('person', 'Person (name, email or id)', 'search', 'grow'), mk('deck', 'Deck id', 'search'), el('div', { class: 'field' }, el('span', { text: 'What happened' }), actSel.el), mk('from', 'From', 'date', 'date'), mk('to', 'To', 'date', 'date'), exportable ? exp : null));
  root.append(list);

  async function fetchRows(before) {
    const r = await call('GET', 'audit' + qs({ ...args(), user: fixed?.user, before }));
    if (r.actions && r.actions.length !== actions.length) { actions = r.actions; actSel.setOptions([{ value: '', label: 'Anything' }, { value: 'admin.*', label: 'Everything an admin did' }, ...actions.map((a) => ({ value: a, label: actionName(a) }))], st.action); }
    return r;
  }
  async function reload() {
    sync?.(st);
    list.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
    try { const r = await fetchRows(); rows = r.rows; next = r.next; paint(); } catch (e) { list.replaceChildren(el('p', { class: 'err', role: 'alert', text: 'Could not load the log. Try again.' })); }
  }
  async function more() {
    try { const r = await fetchRows(next); rows = rows.concat(r.rows); next = r.next; paint(); } catch { toast('Could not load more.'); }
  }
  function paint() {
    list.replaceChildren(...[rows.length ? table({ caption: 'Security log, newest first', id: id + '-table', tight: true, rows, cols: [
      { label: 'When', cell: (r) => stamp(r.at) }, { label: 'Who', cell: rowActor }, { label: 'What', cell: (r) => actionName(r.action) }, { label: 'About', cell: rowTarget },
      { label: 'Details', wide: true, cell: (r) => el('span', { class: 'wrap', text: rowDetails(r) }) }, { label: 'From', cell: (r) => [place(r.country), r.device].filter(Boolean).join(' · ') }] }) : empty('Nothing matches.'),
    next ? el('p', {}, el('button', { class: 'btn', type: 'button', id: id + '-more', text: 'Show older entries', onclick: more })) : null].filter(Boolean));
  }
  reload();
  return root;
}

export async function auditPage(ctx) {
  const { main, call, params } = ctx;
  const initial = { person: params.get('person') || '', deck: params.get('deck') || '', action: params.get('action') || '', from: params.get('from') || '', to: params.get('to') || '' };
  const t = auditTable({ call, toast: ctx.toast, id: 'au', initial, sync: (s) => history.replaceState(null, '', location.pathname + qs(s)) });
  main.replaceChildren(el('div', { class: 'adm-head' }, el('div', {}, el('h1', { text: 'Audit' }), el('p', { class: 'muted', text: 'The security log: who did what, newest first. Kept for 24 months.' }))), t);
}

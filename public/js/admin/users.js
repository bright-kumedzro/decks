/* Users: the full list (search, filter, sort, pages, CSV) and one person's page (profile, activity, decks, devices, passkeys, Pro list, History, and the actions). */
import { el, num, ago, day, stamp, methodName, place, tag, link, field, card, note, kv, table, pager, empty, saveText, qs, debounce, bytes, dayShort } from './common.js';
import { weekBars } from './charts.js';
import { createSelect } from '../ui/select.js';
import { confirmDialog } from '../ui/confirm.js';
import { auditTable } from './audit.js';

const FILTERS = [{ value: 'all', label: 'Everyone' }, { value: 'active', label: 'Active this week' }, { value: 'inactive', label: 'Not active in 30+ days' }, { value: 'pro', label: 'On the Pro list' }, { value: 'suspended', label: 'Suspended' }];
const REASONS = [{ value: 'abuse', label: 'Abuse' }, { value: 'security', label: 'Security concern' }, { value: 'request', label: 'They asked for it' }, { value: 'other', label: 'Something else' }];
const REASON_TEXT = Object.fromEntries(REASONS.map((r) => [r.value, r.label]));

export async function usersPage(ctx) {
  if (ctx.id) return userPage(ctx);
  const { main, call, params } = ctx;
  const st = { q: params.get('q') || '', filter: FILTERS.some((f) => f.value === params.get('filter')) ? params.get('filter') : 'all', sort: params.get('sort') || 'created', dir: params.get('dir') === 'asc' ? 'asc' : 'desc', page: Math.max(1, +params.get('page') || 1) };
  const sync = () => history.replaceState(null, '', location.pathname + qs({ q: st.q, filter: st.filter === 'all' ? '' : st.filter, sort: st.sort === 'created' ? '' : st.sort, dir: st.dir === 'desc' ? '' : st.dir, page: st.page > 1 ? st.page : '' }));
  const search = el('input', { type: 'search', id: 'us-q', autocomplete: 'off', placeholder: 'Name or email', value: st.q, oninput: debounce((e) => { st.q = e.target.value.trim(); st.page = 1; load(); }) });
  const sel = createSelect({ options: FILTERS, value: st.filter, label: 'Show', id: 'us-filter', onChange: (v) => { st.filter = v; st.page = 1; load(); } });
  const exp = el('button', { class: 'btn', type: 'button', id: 'us-export', text: 'Download CSV', onclick: async () => {
    exp.disabled = true;
    try { const r = await call('POST', 'users/export', { q: st.q, filter: st.filter, sort: st.sort, dir: st.dir }); saveText(r.filename, r.csv); ctx.toast(`Downloaded ${num(r.count)} people`); }
    catch (e) { ctx.toast(e.status === 429 ? 'You can download a few times an hour. Try again later.' : 'Could not download. Try again.'); }
    exp.disabled = false;
  } });
  const body = el('div', { id: 'us-body', 'aria-live': 'polite' });
  main.replaceChildren(el('div', { class: 'adm-head' }, el('div', {}, el('h1', { text: 'Users' }), el('p', { class: 'muted', text: 'Everyone with an account.' })), el('div', { class: 'adm-acts' }, exp)),
    el('div', { class: 'adm-filters' }, field('Search', search, 'grow'), el('div', { class: 'field' }, el('span', { text: 'Show' }), sel.el)), body);

  async function load() {
    sync();
    let d;
    try { d = await call('GET', 'users' + qs({ q: st.q, filter: st.filter, sort: st.sort, dir: st.dir, page: st.page })); } catch (e) { if (ctx.alive()) body.replaceChildren(ctx.failed(e, load)); return; }
    if (!ctx.alive()) return;
    const onSort = (k) => { if (st.sort === k) st.dir = st.dir === 'asc' ? 'desc' : 'asc'; else { st.sort = k; st.dir = k === 'name' || k === 'email' ? 'asc' : 'desc'; } st.page = 1; load(); };
    body.replaceChildren(d.users.length || d.total ? table({ caption: 'People, one row each', id: 'us-table', sort: st.sort, dir: st.dir, onSort, tight: true, rows: d.users, cols: [
      { label: 'Name', sort: 'name', cell: (u) => link('/admin/users/' + u.id, u.name || 'No name yet', { class: u.name ? '' : 'muted' }) },
      { label: 'Email', sort: 'email', cell: (u) => u.email },
      { label: 'Signed up', sort: 'created', cell: (u) => day(u.createdAt) },
      { label: 'Signs in with', cell: (u) => u.methods.map(methodName).join(', ') || 'Not recorded' },
      { label: 'Last active', sort: 'last', cell: (u) => ago(u.lastActive) },
      { label: 'Plan', sort: 'plan', cell: (u) => el('span', { class: 'adm-tags' }, u.plan, u.pro ? tag('On Pro list', 'pro') : null, u.suspended ? tag('Suspended', 'bad') : null) },
      { label: 'Decks', sort: 'decks', num: true, cell: (u) => num(u.decks) },
      { label: 'Shared', sort: 'shared', num: true, cell: (u) => num(u.shared) },
      { label: 'Viewer visits', sort: 'visits', num: true, cell: (u) => num(u.visits) }] }) : empty('No one matches.'),
    pager({ ...d, onPage: (p) => { st.page = p; load(); }, what: 'people' }));
  }
  await load();
}

/* ---------------- one person ---------------- */
async function userPage(ctx) {
  const { main, call, id } = ctx;
  let d, tab = 'details';
  const head = el('div', { class: 'adm-head' }), tabs = el('div', { class: 'tabs adm-tabs', role: 'tablist', 'aria-label': 'This person' }), panel = el('div', { id: 'up-panel' });
  main.replaceChildren(head, tabs, panel);
  async function load() {
    try { d = await call('GET', 'users/' + id); } catch (e) { if (ctx.alive()) main.replaceChildren(ctx.failed(e, load)); return; }
    if (!ctx.alive()) return;
    paint();
  }
  function paint() {
    const u = d.user;
    head.replaceChildren(el('div', {}, el('a', { class: 'btn ghost sm adm-back', href: '/admin/users', 'data-r': '', text: '‹ All users' }), el('h1', { id: 'up-h', text: u.name || u.email }), el('p', { class: 'muted', id: 'up-sub', text: u.name ? u.email : 'No name set' })),
      el('div', { class: 'adm-acts adm-tags' }, u.suspendedAt ? tag('Suspended', 'bad') : tag('Active', 'ok'), u.admin ? tag('Admin') : null, u.proListedAt ? tag('On Pro list', 'pro') : null));
    tabs.replaceChildren(...['details', 'history'].map((k) => el('button', { type: 'button', role: 'tab', class: 'tab', id: 'up-tab-' + k, 'aria-selected': String(k === tab), text: k === 'details' ? 'Details' : 'History', onclick: () => { tab = k; paint(); } })));
    panel.replaceChildren(...(tab === 'details' ? details() : [card('History', 'Everything this person did, and everything done to their account, newest first.', auditTable({ call, fixed: { user: id }, toast: ctx.toast, exportable: false, id: 'up-history' }))]));
  }
  function details() {
    const u = d.user;
    const profile = card('Profile', '', kv([['Name', u.name || 'Not set'], ['Email', u.email], ['Signed up', stamp(u.createdAt)], ['Last active', u.lastActive ? `${ago(u.lastActive)} (${day(u.lastActive)})` : '–'], ['Signs in with', u.methods.map(methodName).join(', ') || 'Not recorded'],
      ['Plan', u.plan], ['Pro list', u.proListedAt ? `Joined ${day(u.proListedAt)}` : 'Not on it'],
      ['Early access', u.access.open ? 'Open to everyone' : [u.access.database ? 'On the list in the database' : null, u.access.env ? 'On the list set in Vercel' : null].filter(Boolean).join(', ') || 'Not on the list'],
      ['Viewer visits received', num(u.visitsReceived)], u.suspendedAt ? ['Suspended', `${day(u.suspendedAt)}, reason: ${REASON_TEXT[u.suspendedReason] || 'not recorded'}`] : null]));
    const act = card('Activity', 'Over the past 13 weeks.', el('h3', { text: 'Days active each week' }),
      weekBars(d.activity.map((w) => ({ week: w.week, n: w.seen })), { cls: 'a', unit: 'Days active', caption: 'Days active each week', summary: `Days active each week: ${d.activity.map((w) => `week of ${w.week} ${w.seen}`).join(', ')}.` }),
      el('h3', { text: 'Days they made or edited a deck' }), weekBars(d.activity.map((w) => ({ week: w.week, n: w.made })), { cls: 'b', unit: 'Days with deck work', caption: 'Days they made or edited a deck, each week', summary: `Days with deck work each week: ${d.activity.map((w) => `week of ${w.week} ${w.made}`).join(', ')}.` }));
    const decks = card('Decks', 'Details only. A private deck’s title and slides are not shown here.', d.decks.length ? table({ caption: 'Decks owned', tight: true, rows: d.decks, cols: [
      { label: 'Deck', cell: (k) => el('span', {}, link('/admin/decks/' + k.id, k.id.slice(0, 8) + '…', { class: 'mono' }), ' ', k.takenDown ? tag('Taken down', 'bad') : null, k.deleted ? tag('In the bin') : null) },
      { label: 'Last edited', cell: (k) => ago(k.updatedAt) }, { label: 'Slides', num: true, cell: (k) => num(k.slides) }, { label: 'Sharing', cell: (k) => (k.general === 'link_view' ? 'Anyone with the link' : 'Restricted') },
      { label: 'Visits', num: true, cell: (k) => num(k.visits) }] }) : empty('No decks.'));
    const devs = card('Devices signed in', '', d.sessions.length ? el('ul', { class: 'adm-list' }, ...d.sessions.map((s) => el('li', {}, el('span', {}, el('b', { text: s.device }), el('span', { class: 'sub', text: [place(s.country), `Signed in ${day(s.createdAt)}`, `Last active ${ago(s.lastActive)}`].filter(Boolean).join(' · ') }))))) : empty('Not signed in anywhere.'));
    const keys = card('Passkeys', '', d.passkeys.length ? el('ul', { class: 'adm-list' }, ...d.passkeys.map((p) => el('li', {}, el('span', {}, el('b', { text: p.name }), el('span', { class: 'sub', text: `Added ${day(p.createdAt)}${p.lastUsed ? ` · last used ${ago(p.lastUsed)}` : ' · never used'}` }))))) : empty('No passkeys.'));
    return [el('div', { class: 'adm-cols' }, el('div', {}, profile, act, decks), el('div', {}, actions(), devs, keys))];
  }

  /* ---- actions: each asks first, needs a fresh sign-in (call() handles it), and is written to the security log ---- */
  async function run(path, body, done) {
    try { const r = await call('POST', 'users/' + id + '/' + path, body || {}); ctx.toast(done); return r; }
    catch (e) { ctx.toast(e.status === 409 || e.status === 400 ? e.message : e.status === 429 ? 'Too many actions just now. Try again later.' : 'That did not work. Nothing was changed.'); return null; }
  }
  function actions() {
    const u = d.user, row = (t, desc, btn, off = '') => el('div', { class: 'adm-action' + (off ? ' off' : '') }, el('span', {}, el('span', { class: 't', text: t }), el('span', { class: 'd', text: off || desc })), btn);
    const b = (text, onclick, extra = {}) => el('button', { class: 'btn sm' + (extra.danger ? ' danger' : ''), type: 'button', text, onclick, ...extra.attrs });
    const rows = [
      row('Sign out everywhere', 'Ends every session on every device. They can sign in again.', b('Sign out everywhere', async () => {
        if (!(await confirmDialog({ title: 'Sign this person out everywhere?', message: 'Every device is signed out now. They can sign in again.', confirm: 'Sign out everywhere', danger: false }))) return;
        if (await run('signout', {}, 'Signed out everywhere')) load();
      }, { attrs: { id: 'act-signout' } })),
      row('Remove all passkeys', d.passkeys.length ? `Removes ${d.passkeys.length} passkey${d.passkeys.length === 1 ? '' : 's'}. They can add new ones.` : 'They have no passkeys.', b('Remove passkeys', async () => {
        if (!(await confirmDialog({ title: 'Remove all of their passkeys?', message: 'They can still sign in with a code or Google, and can add new passkeys.', confirm: 'Remove passkeys' }))) return;
        if (await run('passkeys', {}, 'Passkeys removed')) load();
      }, { danger: true, attrs: { id: 'act-passkeys', disabled: !d.passkeys.length } })),
      u.suspendedAt
        ? row('Unsuspend', 'Lets them sign in again.', b('Unsuspend', async () => {
          if (!(await confirmDialog({ title: 'Unsuspend this account?', message: 'They can sign in again straight away.', confirm: 'Unsuspend', danger: false }))) return;
          if (await run('unsuspend', {}, 'Account unsuspended')) load();
        }, { attrs: { id: 'act-unsuspend' } }))
        : row('Suspend', u.admin ? 'An admin account cannot be suspended.' : 'They cannot sign in, and are signed out now. Their shared decks stay up unless you take them down.', b('Suspend…', () => suspendDialog(), { danger: true, attrs: { id: 'act-suspend', disabled: u.admin } })),
      row('Download their data', 'Account details and deck details as JSON: no titles, slides, notes or other people’s addresses. Need everything, including slides? The person can download it themselves from Profile → Your data.', b('Download data', async () => {
        try { const r = await call('POST', 'users/' + id + '/export', {}); saveText('decks-data-' + id.slice(0, 8) + '.json', JSON.stringify(r.data ?? stripOk(r), null, 2), 'application/json'); ctx.toast('Downloaded their data'); }
        catch (e) { ctx.toast(e.status === 429 ? 'You can download a few times an hour. Try again later.' : 'Could not download. Try again.'); }
      }, { attrs: { id: 'act-export' } })),
      row('Delete account and data', u.admin ? 'An admin account cannot be deleted here.' : 'Deletes their decks, files, analytics, passkeys and sessions for good.', b('Delete…', () => deleteDialog(), { danger: true, attrs: { id: 'act-delete', disabled: u.admin } })),
    ];
    const plan = ['Grant or extend Pro or a Pitch Pass', 'Cancel a plan', 'Refund', 'Resend a receipt'].map((t) => row(t, '', b('Not available', () => {}, { attrs: { disabled: true } }), 'Available when billing launches'));
    return card('Actions', 'Each one asks first and is recorded in the security log.', el('div', { class: 'adm-actions', id: 'up-actions' }, ...rows), el('h3', { text: 'Plans' }), el('div', { class: 'adm-actions', id: 'up-plans' }, ...plan));
  }
  const stripOk = (r) => { const { ok, ...rest } = r; return rest; };

  function suspendDialog() {
    const dlg = el('dialog', { class: 'dlg adm-dlg', id: 'dlg-suspend', 'aria-labelledby': 'sus-h' });
    const sel = createSelect({ options: REASONS, value: 'abuse', label: 'Reason', id: 'sus-reason' });
    const go = el('button', { class: 'btn danger-solid', type: 'submit', id: 'sus-go', text: 'Suspend account' });
    const err = el('p', { class: 'err small', role: 'alert' });
    dlg.append(el('h2', { id: 'sus-h', text: 'Suspend this account?' }), el('p', { class: 'muted', text: 'They are signed out now and cannot sign in by any method. They see “This account is unavailable.” Their shared decks stay up unless you take them down separately.' }),
      el('form', { novalidate: true, onsubmit: async (e) => { e.preventDefault(); go.disabled = true; const r = await run('suspend', { reason: sel.value }, 'Account suspended'); if (r) { dlg.close(); load(); } else go.disabled = false; } },
        el('div', { class: 'field' }, el('span', { text: 'Reason (kept in the security log)' }), sel.el), err, el('div', { class: 'dlg-actions' }, el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => dlg.close() }), go)));
    dlg.addEventListener('close', () => dlg.remove()); dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    document.body.append(dlg); dlg.showModal();
  }
  function deleteDialog() {
    const u = d.user;
    const dlg = el('dialog', { class: 'dlg adm-dlg', id: 'dlg-adm-delete', 'aria-labelledby': 'adel-h' });
    const input = el('input', { type: 'text', id: 'adel-email', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, placeholder: u.email });
    const go = el('button', { class: 'btn danger-solid', type: 'submit', id: 'adel-go', text: 'Delete account', disabled: true });
    const err = el('p', { class: 'err small', role: 'alert' });
    const match = () => input.value.trim().toLowerCase() === u.email.toLowerCase();
    input.addEventListener('input', () => { go.disabled = !match(); });
    dlg.append(el('h2', { id: 'adel-h', text: 'Delete this account and its data?' }), el('p', { class: 'muted', text: 'This cannot be undone. Their decks, files, analytics, passkeys and sessions are deleted for good. Decks other people shared with them stay with their owners.' }),
      el('form', { novalidate: true, onsubmit: async (e) => { e.preventDefault(); if (!match()) return; go.disabled = true; const r = await run('delete', { email: input.value.trim() }, 'Account deleted'); if (r) { dlg.close(); ctx.go('/admin/users'); } else go.disabled = false; } },
        field('Type their email address to confirm', input), el('p', { class: 'muted small' }, 'Type ', el('b', { text: u.email }), '.'), err, el('div', { class: 'dlg-actions' }, el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => dlg.close() }), go)));
    dlg.addEventListener('close', () => dlg.remove()); dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    document.body.append(dlg); dlg.showModal(); setTimeout(() => input.focus(), 30);
  }
  void bytes; void dayShort; void note;
  await load();
}

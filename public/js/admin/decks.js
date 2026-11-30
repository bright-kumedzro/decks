/* Decks: the list (details only: a private deck's title is never shown) and one deck's page: details, History, actions, and "Open for support", which asks for a
   written reason first, is recorded, and then shows the title and a read-only look at the slides for 15 minutes. */
import { el, num, ago, day, stamp, tag, link, field, card, note, kv, table, pager, empty, qs, debounce, bytes, dur, who } from './common.js';
import { createSelect } from '../ui/select.js';
import { confirmDialog } from '../ui/confirm.js';
import { auditTable } from './audit.js';

const FILTERS = [{ value: 'all', label: 'All decks' }, { value: 'link', label: 'Anyone with the link' }, { value: 'restricted', label: 'Restricted' }, { value: 'taken_down', label: 'Taken down' }, { value: 'bin', label: 'In the bin' }];
const CATEGORIES = [{ value: 'support', label: 'Support request' }, { value: 'abuse', label: 'Abuse report' }, { value: 'legal', label: 'Legal request' }, { value: 'other', label: 'Something else' }];
const TAKEDOWN = [{ value: 'abuse', label: 'Abuse report' }, { value: 'illegal', label: 'Illegal content' }, { value: 'copyright', label: 'Copyright' }, { value: 'other', label: 'Something else' }];
const TAKEDOWN_TEXT = Object.fromEntries(TAKEDOWN.map((t) => [t.value, t.label]));
const sharing = (g) => (g === 'link_view' ? 'Anyone with the link' : 'Restricted');
const effectsText = (e) => (!e.counted ? 'Not counted yet' : e.count ? `${e.count} used` : 'None');

export async function decksPage(ctx) {
  if (ctx.id) return deckPage(ctx);
  const { main, call, params } = ctx;
  const st = { q: params.get('q') || '', filter: FILTERS.some((f) => f.value === params.get('filter')) ? params.get('filter') : 'all', sort: params.get('sort') || 'edited', dir: params.get('dir') === 'asc' ? 'asc' : 'desc', page: Math.max(1, +params.get('page') || 1) };
  const sync = () => history.replaceState(null, '', location.pathname + qs({ q: st.q, filter: st.filter === 'all' ? '' : st.filter, sort: st.sort === 'edited' ? '' : st.sort, dir: st.dir === 'desc' ? '' : st.dir, page: st.page > 1 ? st.page : '' }));
  const search = el('input', { type: 'search', id: 'dk-q', autocomplete: 'off', placeholder: 'Deck id, owner name or email', value: st.q, oninput: debounce((e) => { st.q = e.target.value.trim(); st.page = 1; load(); }) });
  const sel = createSelect({ options: FILTERS, value: st.filter, label: 'Show', id: 'dk-filter', onChange: (v) => { st.filter = v; st.page = 1; load(); } });
  const body = el('div', { id: 'dk-body', 'aria-live': 'polite' });
  main.replaceChildren(el('div', { class: 'adm-head' }, el('div', {}, el('h1', { text: 'Decks' }), el('p', { class: 'muted', text: 'Details only. Titles and slides of private decks are hidden; open one for support to see them.' }))),
    el('div', { class: 'adm-filters' }, field('Search', search, 'grow'), el('div', { class: 'field' }, el('span', { text: 'Show' }), sel.el)), body);
  async function load() {
    sync();
    let d;
    try { d = await call('GET', 'decks' + qs({ q: st.q, filter: st.filter, sort: st.sort, dir: st.dir, page: st.page })); } catch (e) { if (ctx.alive()) body.replaceChildren(ctx.failed(e, load)); return; }
    if (!ctx.alive()) return;
    const onSort = (k) => { if (st.sort === k) st.dir = st.dir === 'asc' ? 'desc' : 'asc'; else { st.sort = k; st.dir = k === 'owner' ? 'asc' : 'desc'; } st.page = 1; load(); };
    body.replaceChildren(d.decks.length ? table({ caption: 'Decks, one row each', id: 'dk-table', sort: st.sort, dir: st.dir, onSort, tight: true, rows: d.decks, cols: [
      { label: 'Deck', cell: (k) => el('span', { class: 'adm-tags' }, link('/admin/decks/' + k.id, k.id.slice(0, 8) + '…', { class: 'mono' }), k.takenDown ? tag('Taken down', 'bad') : null, k.deleted ? tag('In the bin') : null) },
      { label: 'Owner', sort: 'owner', cell: (k) => link('/admin/users/' + k.owner.id, who(k.owner)) },
      { label: 'Created', sort: 'created', cell: (k) => day(k.createdAt) }, { label: 'Last edited', sort: 'edited', cell: (k) => ago(k.updatedAt) },
      { label: 'Slides', sort: 'slides', num: true, cell: (k) => num(k.slides) },
      { label: 'Effects', cell: (k) => el('span', { class: 'adm-tags' }, effectsText(k.effects), k.effects.pro ? tag('Pro', 'pro') : null) },
      { label: 'Sharing', cell: (k) => sharing(k.general) }, { label: 'Named links', num: true, cell: (k) => num(k.links) }, { label: 'Members', num: true, cell: (k) => num(k.members) },
      { label: 'Visits', sort: 'visits', num: true, cell: (k) => num(k.visits) }, { label: 'Data size', sort: 'size', num: true, cell: (k) => bytes(k.bytes) }] }) : empty('No decks match.'),
    pager({ ...d, onPage: (p) => { st.page = p; load(); }, what: 'decks' }),
    note('Data size is what the deck takes in the database (slides, text and settings). Image files are kept in Blob storage, which can only be listed one deck at a time, so their size shows on the deck’s own page.'));
  }
  await load();
}

async function deckPage(ctx) {
  const { main, call, id } = ctx;
  let d, tab = 'details', prev = null, timer = 0;
  const head = el('div', { class: 'adm-head' }), tabs = el('div', { class: 'tabs adm-tabs', role: 'tablist', 'aria-label': 'This deck' }), panel = el('div', { id: 'dp-panel' });
  main.replaceChildren(head, tabs, panel);
  async function load() {
    try { d = await call('GET', 'decks/' + id); } catch (e) { if (ctx.alive()) main.replaceChildren(ctx.failed(e, load)); return; }
    if (!ctx.alive()) return;
    prev = null; paint();
  }
  function paint() {
    clearInterval(timer);
    head.replaceChildren(el('div', {}, el('a', { class: 'btn ghost sm adm-back', href: '/admin/decks', 'data-r': '', text: '‹ All decks' }), el('h1', { id: 'dp-h', text: prev?.title ? prev.title : 'Private deck' }), el('p', { class: 'muted mono', id: 'dp-sub', text: d.id })),
      el('div', { class: 'adm-acts adm-tags' }, d.takenDown ? tag('Taken down', 'bad') : null, d.deleted ? tag('In the bin') : null, tag(sharing(d.general))));
    tabs.replaceChildren(...['details', 'history'].map((k) => el('button', { type: 'button', role: 'tab', class: 'tab', id: 'dp-tab-' + k, 'aria-selected': String(k === tab), text: k === 'details' ? 'Details' : 'History', onclick: () => { tab = k; paint(); } })));
    panel.replaceChildren(...(tab === 'details' ? details() : [card('History', 'Sharing changes, link changes, take-downs and every time an admin opened this deck, newest first.', auditTable({ call, fixed: { deck: id }, toast: ctx.toast, exportable: false, id: 'dp-history' }))]));
    if (tab === 'details' && d.support) countdown();
  }
  function details() {
    const used = d.effects.used;
    const info = card('Details', '', kv([['Owner', link('/admin/users/' + d.owner.id, who(d.owner))], ['Created', stamp(d.createdAt)], ['Last edited', `${ago(d.updatedAt)} (${day(d.updatedAt)})`], ['Slides', num(d.slides)], ['Sharing', sharing(d.general)],
      ['Named links', `${num(d.links.total)} (${num(d.links.on)} on${d.links.gated ? `, ${d.links.gated} ask for an email` : ''})`], ['People invited', `${num(d.members.total)}${d.members.editors ? ` (${d.members.editors} can edit)` : ''}`],
      ['Viewer visits', `${num(d.visits.total)} (${num(d.visits.last30)} in the last 30 days, ${num(d.visits.viewers)} different viewers)`], ['Typical view time', d.visits.total ? dur(d.visits.medianMs) : '–'],
      ['Stored', `${bytes(d.storage.dataBytes)} of deck data${d.storage.images ? ` and ${bytes(d.storage.images.bytes)} in ${d.storage.images.files} image file${d.storage.images.files === 1 ? '' : 's'}` : ''}`],
      d.takenDown ? ['Taken down', `${day(d.takenDown.at)}, reason: ${TAKEDOWN_TEXT[d.takenDown.reason] || 'not recorded'}`] : null, d.deleted ? ['In the bin', 'The owner deleted it. It is removed for good a week after.'] : null]));
    const eff = card('Effects used', d.effects.counted ? '' : 'Not counted yet. They are counted the next time the deck is edited, or from the Overview page.', used.length ? table({ caption: 'Effects used by this deck', tight: true, rows: used, cols: [{ label: 'Effect', cell: (r) => el('span', { class: 'adm-tags' }, r.name, r.pro ? tag('Pro', 'pro') : null) }, { label: 'Kind', cell: (r) => r.kind }, { label: 'Uses', num: true, cell: (r) => num(r.uses) }] }) : empty('No transitions or focus steps.'));
    return [el('div', { class: 'adm-cols' }, el('div', {}, info, eff, supportCard()), el('div', {}, actions()))];
  }

  async function run(path, body, done) {
    try { const r = await call('POST', 'decks/' + id + '/' + path, body || {}); ctx.toast(done); return r; }
    catch (e) { ctx.toast(e.status === 400 || e.status === 409 ? e.message : e.status === 429 ? 'Too many actions just now. Try again later.' : 'That did not work. Nothing was changed.'); return null; }
  }
  function actions() {
    const row = (t, desc, btn) => el('div', { class: 'adm-action' }, el('span', {}, el('span', { class: 't', text: t }), el('span', { class: 'd', text: desc })), btn);
    const on = d.general === 'link_view' || d.links.on > 0;
    return card('Actions', 'Each one asks first and is recorded in the security log.', el('div', { class: 'adm-actions', id: 'dp-actions' },
      row('Turn off all links', on ? 'The general link goes back to Restricted and every named link is switched off. People invited by email keep their access.' : 'No link is on.', el('button', { class: 'btn sm danger', type: 'button', id: 'act-links', text: 'Turn off links', disabled: !on, onclick: async () => {
        if (!(await confirmDialog({ title: 'Turn off all links for this deck?', message: 'Nobody can open it with a link any more. People invited by email keep their access.', confirm: 'Turn off links' }))) return;
        if (await run('links-off', {}, 'Links turned off')) load();
      } })),
      d.takenDown
        ? row('Restore', 'Makes the deck available again to everyone it was shared with.', el('button', { class: 'btn sm', type: 'button', id: 'act-restore', text: 'Restore deck', onclick: async () => {
          if (!(await confirmDialog({ title: 'Restore this deck?', message: 'Viewers and invited people can open it again, as before.', confirm: 'Restore deck', danger: false }))) return;
          if (await run('restore', {}, 'Deck restored')) load();
        } }))
        : row('Take down', 'Viewers and invited people see “This deck isn’t available”. The owner sees a notice with our contact address.', el('button', { class: 'btn sm danger', type: 'button', id: 'act-takedown', text: 'Take down…', disabled: d.deleted, onclick: () => takedownDialog() }))));
  }
  function takedownDialog() {
    const dlg = el('dialog', { class: 'dlg adm-dlg', id: 'dlg-takedown', 'aria-labelledby': 'td-h' });
    const sel = createSelect({ options: TAKEDOWN, value: 'abuse', label: 'Reason', id: 'td-reason' });
    const go = el('button', { class: 'btn danger-solid', type: 'submit', id: 'td-go', text: 'Take down deck' });
    dlg.append(el('h2', { id: 'td-h', text: 'Take down this deck?' }), el('p', { class: 'muted', text: 'Viewers and invited people see “This deck isn’t available”. The owner sees a notice with our contact address. You can restore it later.' }),
      el('form', { novalidate: true, onsubmit: async (e) => { e.preventDefault(); go.disabled = true; if (await run('takedown', { reason: sel.value }, 'Deck taken down')) { dlg.close(); load(); } else go.disabled = false; } },
        el('div', { class: 'field' }, el('span', { text: 'Reason (kept in the security log)' }), sel.el), el('div', { class: 'dlg-actions' }, el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => dlg.close() }), go)));
    dlg.addEventListener('close', () => dlg.remove()); dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    document.body.append(dlg); dlg.showModal();
  }

  /* ---- open for support ---- */
  function supportCard() {
    if (d.support) return previewCard();
    const b = el('button', { class: 'btn', type: 'button', id: 'dp-open', text: 'Open for support…', disabled: d.deleted, onclick: () => openDialog() });
    return card('Title and slides', 'Hidden, because this deck is private. To see them you must say why. The reason is recorded with your name and the time, and the owner’s privacy policy says so.', el('p', {}, b));
  }
  function openDialog() {
    const dlg = el('dialog', { class: 'dlg adm-dlg', id: 'dlg-open', 'aria-labelledby': 'op-h', 'aria-describedby': 'op-p' });
    const sel = createSelect({ options: CATEGORIES, value: 'support', label: 'Why', id: 'op-category' });
    const ta = el('textarea', { id: 'op-reason', rows: 4, maxLength: 500, 'aria-describedby': 'op-count op-err', placeholder: 'For example: the owner wrote to ask why a slide does not show.' });
    const count = el('p', { class: 'adm-counter', id: 'op-count', text: '0 of 10 characters needed' });
    const err = el('p', { class: 'err small', id: 'op-err', role: 'alert' });
    const go = el('button', { class: 'btn primary', type: 'submit', id: 'op-go', text: 'Open for 15 minutes', disabled: true });
    ta.addEventListener('input', () => { const n = ta.value.trim().length; go.disabled = n < 10; count.textContent = n < 10 ? `${n} of 10 characters needed` : `${n} of 500 characters`; err.textContent = ''; });
    dlg.append(el('h2', { id: 'op-h', text: 'Open this deck for support?' }), el('p', { class: 'muted', id: 'op-p', text: 'You will see its title and a read-only look at its slides for 15 minutes. What you type here is stored, and shown only to admins, as the reason for opening it.' }),
      el('form', { novalidate: true, onsubmit: async (e) => {
        e.preventDefault(); if (ta.value.trim().length < 10) return; go.disabled = true;
        try { await call('POST', 'decks/' + id + '/open', { category: sel.value, reason: ta.value }); dlg.close(); await load(); await showPreview(); }
        catch (x) { go.disabled = false; err.textContent = x.status === 400 ? x.message : 'Could not open it. Nothing was recorded. Try again.'; }
      } }, el('div', { class: 'field' }, el('span', { text: 'Why' }), sel.el), field('What are you looking into?', ta), count, err, el('div', { class: 'dlg-actions' }, el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => dlg.close() }), go)));
    dlg.addEventListener('close', () => dlg.remove()); dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    document.body.append(dlg); dlg.showModal(); setTimeout(() => ta.focus(), 30);
  }
  async function showPreview() {
    try { prev = await call('GET', 'decks/' + id + '/preview'); d.support = { until: prev.until }; }
    catch { prev = null; d.support = null; ctx.toast('The access window has ended.'); }
    paint();
  }
  function previewCard() {
    const c = card('Title and slides', '', el('p', { class: 'adm-callout', id: 'dp-until', role: 'status' }), prev ? el('div', {}, el('p', {}, el('b', { id: 'dp-title', text: prev.title })), el('ul', { class: 'adm-previews', id: 'dp-slides' }, ...prev.slides.map((s) => el('li', {},
      s.image ? el('img', { src: `/api/admin/decks/${id}/image/${s.image}`, alt: `Slide ${s.n}${s.title ? ': ' + s.title : ''}`, loading: 'lazy' }) : el('div', { class: 'txt', 'aria-hidden': 'true', text: (s.lines || []).join(' ') }),
      el('div', { class: 'cap', text: `${s.n}. ${s.title || (s.type === 'statement' ? 'Statement' : 'Image')}` }))))) : el('p', {}, el('button', { class: 'btn', type: 'button', id: 'dp-show', text: 'Show the slides', onclick: showPreview })));
    return c;
  }
  function countdown() {
    const tick = () => {
      const p = document.getElementById('dp-until'); if (!p) return clearInterval(timer);
      const ms = Date.parse(d.support.until) - Date.now();
      if (ms <= 0) { clearInterval(timer); d.support = null; prev = null; ctx.toast('The access window has ended.'); paint(); return; }
      p.textContent = `Open for support until ${new Date(d.support.until).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} (${Math.ceil(ms / 60000)} min left). Read only.`;
    };
    tick(); timer = setInterval(tick, 15000);
  }
  await load();
}

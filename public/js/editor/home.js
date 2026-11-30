/* The Decks home for signed-in people: "My decks" and "Shared with me", a grid of cards (cover, title, last edited, shared
   indicator), search, New deck, Import PDF. Every string from the server is shown with textContent. */
import { el, api, account, avatar } from './account.js';
import { illo } from './illo.js';
import { openMenu } from './menu.js';
import { confirmDialog } from '../ui/confirm.js';
import { FONT_NAMES } from '../player/schema.js';

const PEOPLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 5.2a3 3 0 0 1 0 5.6M18 14c2 .6 3 2.2 3 5"/></svg>';
const GLOBE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/></svg>';
const MORE = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>';
const rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;
export function ago(ms) {
  const s = Math.round((ms - Date.now()) / 1000), a = Math.abs(s);
  if (!rtf) return new Date(ms).toLocaleDateString();
  if (a < 45) return 'just now';
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), 'day');
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/* No cover image: the deck's first statement slide, small, in its own theme; a deck with none shows its title in type. The server
   only sends validated colours and a theme font name; they are checked again here before they reach a style. */
const HEX = /^#[0-9a-fA-F]{6}$/;
function placeholder(d) {
  const p = d.preview || {};
  const bg = HEX.test(p.bg) ? p.bg : '#0c0c0c', ink = HEX.test(p.ink) ? p.ink : '#f4f4f5', font = FONT_NAMES.includes(p.font) ? `'${p.font}', ` : '';
  const lines = Array.isArray(p.lines) && p.lines.some(Boolean) ? p.lines.filter((l) => typeof l === 'string' && l).slice(0, 3) : [d.title || 'Untitled deck'];
  return el('span', { class: 'dc-ph' + (p.align === 'center' ? ' center' : ''), 'aria-hidden': 'true', style: `background:${bg};color:${ink};font-family:${font}system-ui,sans-serif` }, ...lines.map((l) => el('span', { class: 'dc-ph-l', text: l })));
}

export function initHome({ root, go, onNew, onImport, onShare, onAnalytics, toast }) {
  let tab = 'mine', q = '', rows = { mine: null, shared: null };
  const grid = el('ul', { class: 'dgrid', id: 'dgrid', 'aria-live': 'polite' });
  const search = el('input', { type: 'search', id: 'dsearch', class: 'dsearch', placeholder: 'Search decks', 'aria-label': 'Search decks', autocomplete: 'off', oninput: (e) => { q = e.target.value.trim().toLowerCase(); paint(); } });
  const tabs = ['mine', 'shared'].map((k) => el('button', { type: 'button', role: 'tab', id: 'tab-' + k, class: 'tab', 'aria-selected': String(k === tab), text: k === 'mine' ? 'My decks' : 'Shared with me', onclick: () => select(k) }));
  const canOwn = () => account.owner !== false;
  /* an account that can open shared decks but not own any yet: a calm notice, never a sign-in prompt */
  const earlyAccess = () => confirmDialog({ title: 'Creating decks is in early access', message: 'You can open and present decks that are shared with you. If you need your own, ask the owner of Decks for early access.', confirm: 'OK', cancel: null, danger: false });
  const newBtn = el('button', { class: 'btn primary', type: 'button', id: 'home-new', text: 'New deck', onclick: () => (canOwn() ? onNew() : earlyAccess()) });
  const impBtn = el('button', { class: 'btn', type: 'button', id: 'home-import', text: 'Import PDF', onclick: () => (canOwn() ? onImport() : earlyAccess()) });
  const head = el('div', { class: 'home-head' }, el('h1', { id: 'home-h', text: 'Your decks' }), el('div', { class: 'home-acts' }, impBtn, newBtn));
  const bar = el('div', { class: 'home-bar' }, el('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Decks' }, ...tabs), search);
  root.replaceChildren(el('div', { class: 'home-in' }, head, bar, grid));
  tabs.forEach((t) => t.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const k = tab === 'mine' ? 'shared' : 'mine'; select(k); tabs[k === 'mine' ? 0 : 1].focus(); } }));

  function select(k) { tab = k; tabs.forEach((t, i) => t.setAttribute('aria-selected', String(['mine', 'shared'][i] === k))); grid.setAttribute('aria-labelledby', 'tab-' + k); load(k); paint(); }
  async function load(k, force = false) {
    if (rows[k] && !force) return;
    try { rows[k] = (await api('GET', '/api/decks' + (k === 'shared' ? '?scope=shared' : ''))).decks; }
    catch (e) { rows[k] = rows[k] || []; toast?.(e.status === 401 ? 'Sign in again to see your decks.' : 'Could not load your decks. Check your connection.'); }
    if (tab === k) paint();
  }

  function card(d) {
    const edit = d.access === 'owner' || d.access === 'edit';
    const href = edit ? `/e/${d.id}` : `/d/${d.id}`;
    const cover = d.cover ? el('img', { src: d.cover, alt: '', loading: 'lazy', decoding: 'async', draggable: false }) : placeholder(d);
    const badges = [];
    if (d.general === 'link_view') badges.push(el('span', { class: 'dc-b', title: 'Anyone with the link can view' }, Object.assign(el('span', { class: 'dc-bi', 'aria-hidden': 'true' }), { innerHTML: GLOBE }), 'Link'));
    else if (d.shared) badges.push(el('span', { class: 'dc-b', title: 'Shared with people' }, Object.assign(el('span', { class: 'dc-bi', 'aria-hidden': 'true' }), { innerHTML: PEOPLE }), 'Shared'));
    if (d.takenDown) badges.splice(0, badges.length, el('span', { class: 'dc-b', title: 'This deck was taken down. Contact contact@brightkumedzro.com to ask why.' }, 'Taken down'));
    const sub = d.access === 'owner' ? `Edited ${ago(d.updated)}` : `${d.owner} · ${d.access === 'edit' ? 'Can edit' : 'Can view'}`;
    const a = el('a', { class: 'dc-main', href, 'aria-label': `${d.title}. ${sub}${d.takenDown ? '. Taken down' : d.shared ? '. Shared' : ''}`, onclick: (e) => { if (edit && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); go(href); } } },
      el('span', { class: 'dc-cover' }, cover), el('span', { class: 'dc-t' }, el('b', { text: d.title }), el('span', { class: 'muted small', text: sub })));
    const more = el('button', { class: 'ib dc-more', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Actions for ${d.title}`, onclick: (e) => menu(e.currentTarget, d) });
    more.innerHTML = MORE;
    return el('li', { class: 'dcard', 'data-id': d.id }, a, el('span', { class: 'dc-badges' }, ...badges), more);
  }
  function menu(anchor, d) {
    const own = d.access === 'owner', edit = own || d.access === 'edit';
    openMenu(anchor, [
      { label: edit ? 'Open' : 'View', onSelect: () => (edit ? go(`/e/${d.id}`) : location.assign(`/d/${d.id}`)) },
      { label: 'Share…', onSelect: () => onShare(d) },
      ...(edit ? [{ label: 'Analytics', onSelect: () => onAnalytics(d) }] : []),
      { label: 'Copy link', onSelect: async () => { try { await navigator.clipboard.writeText(`${location.origin}/d/${d.id}`); toast?.(d.general === 'link_view' ? 'Link copied' : 'Link copied. It works for people who have access.'); } catch { toast?.('Could not copy the link.'); } } },
      ...(own ? ['sep', { label: 'Delete', danger: true, onSelect: async () => {
        if (!(await confirmDialog({ title: `Delete “${d.title}”?`, message: 'It disappears for everyone it was shared with.', confirm: 'Delete deck' }))) return;
        try { await api('DELETE', `/api/decks/${d.id}`); rows.mine = rows.mine.filter((x) => x.id !== d.id); paint(); toast?.('Deck deleted'); } catch { toast?.('Could not delete the deck.'); }
      } }] : []),
    ], { label: d.title });
  }

  function paint() {
    const list = rows[tab];
    if (!list) { grid.replaceChildren(...Array.from({ length: 6 }, () => el('li', { class: 'dcard sk', 'aria-hidden': 'true' }, el('span', { class: 'dc-cover' }), el('span', { class: 'dc-t' }, el('b', { text: ' ' }))))); return; }
    const shown = q ? list.filter((d) => d.title.toLowerCase().includes(q) || (d.owner || '').toLowerCase().includes(q)) : list;
    if (!shown.length) {
      const none = el('li', { class: 'dempty', id: 'dempty' }, illo('empty-decks', 220, 143),
        el('p', { class: 'dempty-h', text: q ? 'No decks match that search.' : tab === 'mine' ? (canOwn() ? 'No decks yet' : 'Nothing shared with you yet') : 'Nothing has been shared with you yet' }),
        el('p', { class: 'muted', text: q ? 'Try a different word.' : tab === 'mine' ? (canOwn() ? 'Import the PDF of a presentation you already have, or start from a blank statement slide.' : 'Creating decks is in early access. When someone shares a deck with this email address, it shows up under Shared with me.') : 'When someone shares a deck with this email address, it shows up here.' }),
        !q && tab === 'mine' && canOwn() ? el('p', { class: 'drop-actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Import a PDF', onclick: () => onImport() }), el('button', { class: 'btn', type: 'button', text: 'New deck', onclick: () => onNew() })) : null);
      grid.replaceChildren(none); return;
    }
    grid.replaceChildren(...shown.map(card));
  }

  return {
    show() { root.hidden = false; rows = { mine: null, shared: null }; paint(); load('mine', true); load('shared', true); },
    hide() { root.hidden = true; },
    refresh() { return load(tab, true); },
    count: () => rows.mine?.length || 0,
  };
}

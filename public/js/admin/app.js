/* The admin dashboard shell: sections, the router (real URLs under /admin, back and forward work), and the "Confirm it's you" step.
   The server decides who may see anything (lib/adminroutes.js): this page only asks. A request that needs a fresh sign-in is answered 401 { error: 'fresh' }; the sign-in
   dialog opens, and once the person has signed in again the same request is tried once more. */
import { el, api, account, refreshAccount, signInDialog } from '../editor/account.js';
import { toast } from './common.js';

const SECTIONS = [['', 'Overview'], ['money', 'Money'], ['users', 'Users'], ['decks', 'Decks'], ['audit', 'Audit'], ['system', 'System'], ['access', 'Access']];
const main = document.getElementById('adm-main'), nav = document.getElementById('adm-nav');
let gen = 0;

/* every data call goes through here */
export async function call(method, path, body) {
  for (let i = 0; ; i++) {
    try { return await api(method, '/api/admin/' + path, body); }
    catch (e) {
      if (e.status === 401 && e.body?.error === 'fresh' && i === 0) {
        const person = await signInDialog({ reason: 'To keep the admin pages safe, confirm it’s you. Sign in again the way you usually do.' });
        if (!person) throw e;
        await refreshAccount(); continue;
      }
      throw e;
    }
  }
}
export const go = (path, replace = false) => { if (path === location.pathname + location.search) return route(); history[replace ? 'replaceState' : 'pushState'](null, '', path); route(); };
export const setQuery = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== '' && v != null) p.set(k, String(v)); history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p : '')); };

function paintNav(seg) {
  nav.replaceChildren(...SECTIONS.map(([k, label]) => el('a', { href: '/admin' + (k ? '/' + k : ''), 'data-r': '', text: label, ...(k === seg ? { 'aria-current': 'page' } : {}) })));
}
/* what to show when a request failed */
export function failed(e, again) {
  if (e?.status === 401 && e.body?.error === 'fresh') {
    return el('div', { class: 'adm-state', id: 'adm-fresh' }, el('h1', { text: 'Confirm it’s you' }), el('p', { text: 'You signed in a while ago. Sign in again to keep going.' }),
      el('p', {}, el('button', { class: 'btn primary', type: 'button', id: 'adm-confirm', text: 'Confirm it’s you', onclick: again })));
  }
  if (e?.status === 404) return el('div', { class: 'adm-state', id: 'adm-missing' }, el('h1', { text: 'Not found' }), el('p', { text: 'There is nothing here.' }), el('p', {}, el('a', { class: 'btn', href: '/admin', 'data-r': '', text: 'Back to the overview' })));
  if (e?.status === 429) return el('div', { class: 'adm-state', role: 'alert' }, el('p', { text: 'Too many requests. Wait a little and try again.' }), el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: again }));
  return el('div', { class: 'adm-state', role: 'alert' }, el('p', { text: 'Could not load this page.' }), el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: again }));
}

const pages = {
  '': () => import('./overview.js').then((m) => m.overviewPage),
  money: () => import('./money.js').then((m) => m.moneyPage),
  users: () => import('./users.js').then((m) => m.usersPage),
  decks: () => import('./decks.js').then((m) => m.decksPage),
  audit: () => import('./audit.js').then((m) => m.auditPage),
  system: () => import('./system.js').then((m) => m.systemPage),
  access: () => import('./access.js').then((m) => m.accessPage),
};
async function route() {
  const my = ++gen;
  const parts = location.pathname.replace(/^\/admin\/?/, '').split('/').filter(Boolean), seg = parts[0] || '';
  paintNav(pages[seg] ? seg : null);
  const load = pages[seg];
  if (!load || parts.length > 2) { main.replaceChildren(failed({ status: 404 })); return; }
  main.replaceChildren(el('p', { class: 'muted', text: 'Loading…' }));
  try {
    const render = await load();
    const ctx = { main, call, go, toast, id: parts[1] || '', params: new URLSearchParams(location.search), alive: () => my === gen, failed, retry: route };
    await render(ctx);
    if (my !== gen) return;
    const h = main.querySelector('h1'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
    document.title = `${h?.textContent || 'Admin'} · Admin · Decks`;
  } catch (e) { if (my === gen) main.replaceChildren(failed(e, route)); }
}

document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[data-r]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  e.preventDefault(); go(a.getAttribute('href'));
});
addEventListener('popstate', route);

await refreshAccount();
const who = document.getElementById('adm-who'); if (who) who.textContent = account.email || '';
route();

/* Access: the early-access list (kept in the database here; the list set in Vercel is shown read only) and the Pro list. */
import { el, num, day, tag, link, field, card, note, table, empty, saveText, who } from './common.js';
import { confirmDialog } from '../ui/confirm.js';

export async function accessPage(ctx) {
  const { main, call } = ctx;
  const host = el('div', { id: 'ac-body', 'aria-live': 'polite' });
  main.replaceChildren(el('div', { class: 'adm-head' }, el('div', {}, el('h1', { text: 'Access' }), el('p', { class: 'muted', text: 'Who can sign in and make decks, and who is waiting for Pro.' }))), host);

  async function load() {
    let a, p;
    try { [a, p] = await Promise.all([call('GET', 'access'), call('GET', 'pro')]); } catch (e) { if (ctx.alive()) host.replaceChildren(ctx.failed(e, load)); return; }
    if (!ctx.alive()) return;
    host.replaceChildren(early(a), pro(p));
  }

  function early(a) {
    const input = el('input', { type: 'email', id: 'ac-email', autocomplete: 'off', placeholder: 'name@example.com' });
    const err = el('p', { class: 'err small', id: 'ac-err', role: 'alert' });
    const form = el('form', { class: 'adm-form', novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      try { await call('POST', 'access/add', { email: input.value }); ctx.toast('Added to the early-access list'); load(); }
      catch (x) { err.textContent = x.status === 400 || x.status === 409 ? x.message : 'Could not add it. Try again.'; }
    } }, field('Add an email address', input), el('button', { class: 'btn primary', type: 'submit', id: 'ac-add', text: 'Add' }));
    return card('Early access', a.open ? 'Sign-up is open to everyone, so this list is not needed right now.' : 'People on this list can sign in and make decks. Anyone invited to a deck can sign in to open it.',
      form, err,
      el('h3', { text: 'In the database' }),
      a.database.length ? table({ caption: 'Early-access list', id: 'ac-list', tight: true, rows: a.database, cols: [{ label: 'Email', cell: (r) => (r.userId ? link('/admin/users/' + r.userId, r.email) : r.email) }, { label: 'Added', cell: (r) => day(r.addedAt) },
        { label: 'Manage', cell: (r) => el('button', { class: 'btn sm danger', type: 'button', text: 'Remove', 'aria-label': `Remove ${r.email} from the early-access list`, onclick: async () => {
          if (!(await confirmDialog({ title: 'Remove from the early-access list?', message: 'They can no longer start new sign-ins or make decks, unless they are invited to a deck. Decks they made stay as they are.', confirm: 'Remove' }))) return;
          try { await call('POST', 'access/remove', { email: r.email }); ctx.toast('Removed'); load(); } catch { ctx.toast('Could not remove it. Try again.'); }
        } }) }] }) : empty('No one is on the list in the database yet.'),
      el('h3', { text: 'Set in Vercel' }),
      a.env.length ? el('ul', { class: 'adm-list', id: 'ac-env' }, ...a.env.map((e) => el('li', {}, el('span', { text: e }), tag('Set in Vercel')))) : el('p', { class: 'muted small', text: 'Nothing is set there.' }),
      note('The list in Vercel is read only here. Change it in the Vercel settings; it is used alongside the list above.'));
  }

  function pro(p) {
    const exp = el('button', { class: 'btn', type: 'button', id: 'pro-export', text: 'Download CSV', onclick: async () => {
      exp.disabled = true;
      try { const r = await call('POST', 'pro/export', {}); saveText(r.filename, r.csv); ctx.toast(`Downloaded ${num(r.count)} people`); } catch (e) { ctx.toast(e.status === 429 ? 'You can download a few times an hour. Try again later.' : 'Could not download. Try again.'); }
      exp.disabled = false;
    } });
    return card('Pro list', `${num(p.total)} ${p.total === 1 ? 'person is' : 'people are'} waiting for Pro.${p.total > p.shown ? ` Showing the latest ${p.shown}.` : ''}`, el('p', {}, exp),
      p.people.length ? table({ caption: 'People on the Pro list', id: 'pro-list', tight: true, rows: p.people, cols: [{ label: 'Name', cell: (r) => link('/admin/users/' + r.id, r.name || 'No name yet') }, { label: 'Email', cell: (r) => r.email }, { label: 'Joined', cell: (r) => day(r.joinedAt) },
        { label: 'Manage', cell: (r) => el('button', { class: 'btn sm danger', type: 'button', text: 'Remove', 'aria-label': `Remove ${who(r)} from the Pro list`, onclick: async () => {
          if (!(await confirmDialog({ title: 'Remove from the Pro list?', message: 'They lose their place on the list. They can join again from their Profile page.', confirm: 'Remove' }))) return;
          try { await call('POST', 'pro/remove', { id: r.id }); ctx.toast('Removed'); load(); } catch { ctx.toast('Could not remove them. Try again.'); }
        } }) }] }) : empty('No one has joined yet.'));
  }
  await load();
}

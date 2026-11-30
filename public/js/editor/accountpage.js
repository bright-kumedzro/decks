/* Profile (route /account): a calm page, same header as home. Sections: Profile (name, email), Signing in (Google status, passkeys),
   Devices (every active session: sign one or all the others out), Notifications (default for new decks), Pro, Your data (download, delete).
   Everything the server sends is put in the page with textContent. Each write goes through the existing CSRF-protected API (lib/accountroutes.js).
   renderAccount({ root, go, toast, onDeleted }) */
import { el, api, account, refreshAccount, signInDialog } from './account.js';
import { nameForm } from './name.js';
import { passkeysSection } from './passkeyui.js';
import { proControls } from './pro.js';
import { confirmDialog } from '../ui/confirm.js';
import { createSelect } from '../ui/select.js';
import { MODES, modeHint } from '../doc/notify.js';
import { ago } from './home.js';
import { passkeysSupported, listPasskeys, removePasskey } from '../passkeys.js';

const region = (() => { try { return new Intl.DisplayNames(undefined, { type: 'region' }); } catch { return null; } })();
const place = (c) => (c ? (region?.of(c) || c) : '');
const day = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return ''; } };
const RESUME_DELETE = 'decks:acct-delete';
const LAPTOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/></svg>';   // a static string from this file

const section = (id, title, ...kids) => el('section', { class: 'acct-card', id, 'aria-labelledby': id + '-h' }, el('h2', { id: id + '-h', text: title }), ...kids);
const row = (label, desc, control, id) => el('div', { class: 'acct-row', id }, el('div', { class: 'acct-k' }, el('b', { text: label }), desc ? (typeof desc === 'string' ? el('span', { class: 'muted small', text: desc }) : desc) : null), el('div', { class: 'acct-v' }, control));

export async function renderAccount({ root, go, toast, onDeleted, onSignOutAll }) {
  document.title = 'Profile · Decks';
  const back = el('a', { class: 'btn ghost sm', href: '/', id: 'acct-back', text: '‹ Your decks', onclick: (e) => { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); go('/'); } } });
  const head = el('div', { class: 'home-head acct-head' }, el('div', { class: 'an-t' }, back, el('h1', { id: 'acct-h', tabindex: -1, text: 'Profile' }), el('p', { class: 'muted', id: 'acct-sub', text: account.email })));
  const page = el('div', { class: 'home-in acct-page' }, head);
  root.replaceChildren(page);

  let me = null;
  try { me = await api('GET', '/api/auth/account'); }
  catch (e) { page.append(el('p', { class: 'err', role: 'alert', text: e.status === 401 ? 'You were signed out. Sign in again.' : 'Could not load your account. Try again.' })); return; }

  /* ---- Profile ---- */
  const nameCell = el('div', { class: 'acct-name' });
  const profile = section('acct-profile', 'Profile');
  function paintName() {
    const val = el('span', { id: 'acct-name', class: me.nameSet ? '' : 'muted', text: me.nameSet ? me.name : 'Not set yet' });
    const edit = el('button', { class: 'btn sm', type: 'button', id: 'acct-name-edit', text: me.nameSet ? 'Edit' : 'Add your name', onclick: open });
    nameCell.replaceChildren(val, edit);
  }
  function open() {
    const f = nameForm({ source: 'account', id: 'acn', submitLabel: 'Save', onSaved: (n) => { me.name = n; me.nameSet = true; paintName(); document.getElementById('acct-name-edit')?.focus(); toast?.('Name saved'); } });
    const cancel = el('button', { class: 'btn', type: 'button', id: 'acn-cancel', text: 'Cancel', onclick: () => { paintName(); document.getElementById('acct-name-edit')?.focus(); } });
    f.form.append(el('div', { class: 'acct-actions' }, f.go, cancel));
    f.form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel.click(); } });
    nameCell.replaceChildren(f.form);
    f.input.focus(); f.input.select();
  }
  paintName();
  profile.append(row('Name', 'Shown to people you share decks with, and in emails we send for you.', nameCell, 'acct-r-name'),
    row('Email', el('span', { class: 'muted small' }, 'To change your email, ', el('a', { href: 'mailto:contact@brightkumedzro.com', text: 'contact us' }), '.'), el('span', { id: 'acct-email', text: me.email }), 'acct-r-email'));

  /* ---- Signing in ---- */
  const signing = section('acct-signin', 'Signing in');
  if (me.google.available) {
    signing.append(row('Google', me.google.used ? null : el('span', { class: 'muted small', text: `Sign in with Google using ${me.email} and it opens this same account.` }),
      el('span', { id: 'acct-google', class: me.google.used ? 'acct-ok' : 'muted', text: me.google.used ? 'You’ve signed in with Google' : 'Not used yet' }), 'acct-r-google'));
  }
  const pk = passkeysSection({ toast });
  signing.append(el('div', { class: 'acct-sub', id: 'passkeys' }, el('h3', { id: 'passkeys-h', tabindex: -1, text: 'Passkeys' }),
    el('p', { class: 'muted small', text: passkeysSupported() ? 'A passkey lets you sign in with your fingerprint, face or device lock. It stays on your device or in your password manager; we only keep its public half.' : 'A passkey lets you sign in with your fingerprint, face or device lock.' }), pk.el));

  /* ---- Devices ---- */
  const devList = el('ul', { class: 'dev-list', id: 'dev-list', 'aria-label': 'Devices signed in to your account' });
  const devStatus = el('p', { class: 'muted small', role: 'status', id: 'dev-status' });
  const outAll = el('button', { class: 'btn', type: 'button', id: 'dev-out-all', text: 'Sign out of all other devices', hidden: true });
  const outEvery = el('button', { class: 'btn', type: 'button', id: 'dev-out-every', text: 'Sign out of all devices' });
  let devs = [];
  const paintDevs = () => {
    devList.replaceChildren(...devs.map(devRow));
    outAll.hidden = !devs.some((d) => !d.current);
  };
  const devRow = (d) => {
    const meta = [place(d.country), `Signed in ${day(d.created)}`, d.current ? 'Active now' : `Last active ${ago(Date.parse(d.lastSeen))}`].filter(Boolean).join(' · ');
    const li = el('li', { class: 'dev-item' + (d.current ? ' current' : ''), 'data-id': d.id },
      Object.assign(el('span', { class: 'dev-ic', 'aria-hidden': 'true' }), { innerHTML: LAPTOP }),
      el('div', { class: 'dev-t' }, el('div', { class: 'dev-name' }, el('b', { text: d.device }), d.current ? el('span', { class: 'dev-tag', text: 'This device' }) : null), el('div', { class: 'pk-meta', text: meta })));
    if (!d.current) li.append(el('button', { class: 'btn ghost sm danger', type: 'button', text: 'Sign out', 'aria-label': `Sign out ${d.device}${d.country ? ', ' + place(d.country) : ''}, signed in ${day(d.created)}`, onclick: async (e) => {
      e.currentTarget.disabled = true;
      try { devs = (await api('POST', '/api/auth/sessions', { id: d.id })).sessions; paintDevs(); devStatus.className = 'muted small'; devStatus.textContent = `${d.device} was signed out.`; toast?.('Device signed out'); }
      catch (x) { e.currentTarget.disabled = false; if (x.status === 404) { loadDevs(); } else { devStatus.className = 'err small'; devStatus.textContent = 'Could not sign it out. Try again.'; } }
    } }));
    return li;
  };
  async function loadDevs() {
    try { devs = (await api('GET', '/api/auth/sessions')).sessions; paintDevs(); }
    catch { devList.replaceChildren(el('li', { class: 'err small', text: 'Could not load your devices.' })); }
  }
  outAll.onclick = async () => {
    const yes = await confirmDialog({ title: 'Sign out of all other devices?', message: 'Every device except this one is signed out. Passkeys stay: they can sign in again, so remove any you do not recognise as well.', confirm: 'Sign out other devices', danger: false });
    if (!yes) return;
    try { devs = (await api('POST', '/api/auth/sessions', { others: true })).sessions; paintDevs(); devStatus.className = 'muted small'; devStatus.textContent = 'Every other device was signed out.'; toast?.('Other devices signed out'); }
    catch { devStatus.className = 'err small'; devStatus.textContent = 'Could not sign them out. Try again.'; }
  };
  outEvery.onclick = async () => {
    // a passkey signs in again at once, so "all devices" on its own is not a clean break: say so and offer to remove them too
    let n = 0; try { n = (await listPasskeys()).length; } catch {}
    const yes = await confirmDialog({ title: 'Sign out of all devices?', danger: false, confirm: 'Sign out of all devices',
      message: n ? 'Every device is signed out, this one too. Your passkeys stay: they can sign in again. Remove them as well if you think someone else has access.' : 'Every device is signed out, this one too.',
      ...(n ? { extra: 'Remove passkeys and sign out' } : {}) });
    if (!yes) return;
    if (yes === 'extra') { try { for (const p of await listPasskeys()) await removePasskey(p.id); } catch {} }
    await onSignOutAll?.();
  };
  document.addEventListener('decks:sessions-changed', loadDevs);   // removing a passkey ends the other sessions
  const devices = section('acct-devices', 'Devices', el('p', { class: 'muted small', text: 'Where you are signed in. Sign out any you do not recognise.' }), devList, devStatus, el('div', { class: 'acct-actions' }, outAll, outEvery));

  /* ---- Notifications ---- */
  const notifyStatus = el('p', { class: 'muted small', role: 'status', id: 'acct-notify-status', text: modeHint(me.notifyMode) });
  const notifySel = createSelect({ options: MODES.map((m) => ({ value: m.value, label: m.label, description: m.hint })), value: me.notifyMode, label: 'Emails about views, for new decks', id: 'acct-notify-mode', onChange: async (v) => {
    const was = me.notifyMode;
    try { const r = await api('POST', '/api/auth/prefs', { notifyMode: v }); me.notifyMode = r.notifyMode; notifyStatus.textContent = 'Saved. ' + modeHint(v); }
    catch { notifySel.setValue(was); notifyStatus.textContent = 'Could not save that. Try again.'; }
  } });
  const notifications = section('acct-notify-card', 'Notifications', el('div', { class: 'acct-row' }, el('div', { class: 'acct-k' }, el('b', { text: 'Emails about views' }), el('span', { class: 'muted small', text: 'The starting point for decks you create from now on. Each deck keeps its own setting in Share, and existing decks are not changed.' })), notifySel.el), notifyStatus);

  /* ---- Pro ---- */
  const proText = el('span', { class: 'muted small', id: 'acct-pro-text' });
  const pro = proControls({ toast, idPrefix: 'acct', thanksOnLoad: false, onSet: (s) => { proText.textContent = s.admin ? 'This is an admin account, so there is nothing to join.' : s.listed ? 'You’re on the Pro list.' : 'Be the first to know when Pro launches. Analytics stays free during the beta.'; } });
  pro.set(me.pro);
  const proCard = section('acct-pro-card', 'Pro', el('div', { class: 'acct-row' }, el('div', { class: 'acct-k' }, pro.badge, proText), el('div', { class: 'acct-v' }, pro.join)), pro.thanks);

  /* ---- Your data ---- */
  const dataStatus = el('p', { class: 'muted small', role: 'status', id: 'acct-data-status' });
  const dl = el('button', { class: 'btn', type: 'button', id: 'acct-export', text: 'Download my data' });
  dl.onclick = async () => {
    dl.disabled = true; dataStatus.className = 'muted small'; dataStatus.textContent = 'Getting your data together…';
    try {
      const j = await api('POST', '/api/auth/export', {});
      const url = URL.createObjectURL(new Blob([JSON.stringify(j, null, 2)], { type: 'application/json' }));
      const a = el('a', { href: url, download: 'decks-data.json' }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
      dataStatus.textContent = `Downloaded decks-data.json: ${j.decks.length} deck${j.decks.length === 1 ? '' : 's'}, your account details and your security log.`; toast?.('Your data was downloaded');
    } catch (e) { dataStatus.className = 'err small'; dataStatus.textContent = e.status === 429 ? 'You can download your data three times a day. Try again tomorrow.' : 'Could not get your data. Try again.'; }
    dl.disabled = false;
  };
  const del = el('button', { class: 'btn danger', type: 'button', id: 'acct-delete', text: 'Delete my account', onclick: () => deleteDialog() });
  const data = section('acct-data', 'Your data',
    row('Download my data', 'Your account, your decks with their content, who they are shared with, viewing totals and your security log, as one JSON file.', dl, 'acct-r-export'), dataStatus,
    row('Delete my account', 'Deletes your decks and their files, analytics, passkeys and sessions for good. Decks shared with you stay with their owners.', del, 'acct-r-delete'));

  /* ---- Delete my account ---- */
  function deleteDialog() {
    try { sessionStorage.removeItem(RESUME_DELETE); } catch {}
    const d = el('dialog', { class: 'dlg', id: 'dlg-delete', 'aria-labelledby': 'del-h', 'aria-describedby': 'del-p' });
    const input = el('input', { type: 'text', id: 'del-email', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, 'aria-describedby': 'del-hint del-err', placeholder: me.email });
    const err = el('p', { class: 'err small', id: 'del-err', role: 'alert' });
    const go_ = el('button', { class: 'btn danger-solid', type: 'submit', id: 'del-go', text: 'Delete account', disabled: true });
    const cancel = el('button', { class: 'btn', type: 'button', id: 'del-cancel', text: 'Cancel', onclick: () => d.close() });
    const match = () => input.value.trim().toLowerCase() === me.email.toLowerCase();
    input.addEventListener('input', () => { go_.disabled = !match(); err.textContent = ''; });
    const form = el('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); if (!match()) return;
      go_.disabled = true; cancel.disabled = true; err.textContent = '';
      try {
        await api('POST', '/api/auth/delete', { email: input.value.trim() });
        d.close(); await onDeleted?.(); finished();
      } catch (x) {
        cancel.disabled = false; go_.disabled = !match();
        if (x.body?.error === 'fresh') { d.close(); confirmItsYou(); return; }
        err.textContent = x.status === 429 ? 'Too many tries. Wait a little and try again.' : x.status === 401 ? 'You were signed out. Sign in again.' : 'Could not delete your account. Nothing was deleted. Try again.';
      }
    } },
    el('label', { class: 'field', for: 'del-email' }, el('span', { text: 'Type your email address to confirm' }), input),
    el('p', { class: 'muted small', id: 'del-hint' }, 'Type ', el('b', { text: me.email }), '.'), err,
    el('div', { class: 'dlg-actions' }, cancel, go_));
    d.append(el('h2', { id: 'del-h', text: 'Delete your account?' }),
      el('div', { id: 'del-p' }, el('p', { class: 'muted', text: 'This cannot be undone. We delete:' }),
        el('ul', { class: 'del-list' }, ...['Your decks, with their slides, notes and images', 'Their links, sharing and viewer analytics', 'Your passkeys, and every signed-in device'].map((t) => el('li', { text: t }))),
        el('p', { class: 'muted', text: 'Decks other people shared with you stay with their owners. We keep anonymous usage counts and a security log with your identity removed.' })),
      form);
    d.addEventListener('close', () => d.remove());
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    document.body.append(d); d.showModal(); setTimeout(() => input.focus(), 30);
  }
  /* a deleted account cannot be undone: only right after a sign-in. Same rule and same way back as adding a passkey. */
  async function confirmItsYou() {
    try { sessionStorage.setItem(RESUME_DELETE, '1'); } catch {}
    const who = await signInDialog({ reason: 'To delete your account, confirm it’s you first. Sign in again the way you usually do.' });
    try { sessionStorage.removeItem(RESUME_DELETE); } catch {}
    if (who) { await refreshAccount(); deleteDialog(); }
  }
  function finished() {
    page.replaceChildren(el('div', { class: 'acct-done', id: 'acct-done', role: 'status' }, el('h1', { id: 'acct-done-h', tabindex: -1, text: 'Your account was deleted' }),
      el('p', { class: 'muted', text: 'Your decks, their files, your passkeys and your sessions are gone. We sent a confirmation to your email address.' }), el('p', { class: 'drop-actions' }, el('a', { class: 'btn primary', href: '/', text: 'Back to Decks' }))));
    document.getElementById('acct-done-h')?.focus();
  }

  const foot = el('p', { class: 'muted small acct-foot' }, el('a', { href: '/privacy', text: 'Privacy' }), ' · ', el('a', { href: '/terms', text: 'Terms' }));
  page.append(profile, signing, devices, notifications, proCard, data, foot);
  loadDevs();
  if (location.hash === '#passkeys') requestAnimationFrame(() => { const h = document.getElementById('passkeys'); h?.scrollIntoView({ block: 'start' }); (document.getElementById('pk-add') && !document.getElementById('pk-add').hidden ? document.getElementById('pk-add') : document.getElementById('passkeys-h'))?.focus({ preventScroll: true }); });
  else document.getElementById('acct-h')?.focus({ preventScroll: true });
  let resume = false; try { resume = sessionStorage.getItem(RESUME_DELETE) === '1'; } catch {}
  if (resume) { try { sessionStorage.removeItem(RESUME_DELETE); } catch {} if (me.fresh) deleteDialog(); }
}

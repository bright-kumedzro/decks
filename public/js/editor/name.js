/* Your name: the one step after a new account is made ("What should we call you?"), the one-time card for an older account, and the
   "Your name" dialog in the account menu. The rules are public/js/doc/name.js, the same ones the server applies, so a name that passes
   here passes there. A name is shown to people you share decks with and goes into emails we send for you; it is never shown on a
   public /d/ page. Everything is built with textContent; no alert/prompt/confirm and no native select. */
import { el, api, account, refreshAccount, avatar } from './account.js';
import { cleanName, NAME_MESSAGE, NAME_MAX } from '../doc/name.js';

const LATER = () => 'decks:name-later:' + (account.email || '');
const later = () => { try { return localStorage.getItem(LATER()) === '1'; } catch { return false; } };
const remember = () => { try { localStorage.setItem(LATER(), '1'); } catch {} };

/* what the field starts with: the chosen name, else the guess from the address when it is a usable name */
const prefill = () => {
  const have = account.nameSet ? account.name : account.guess;
  return cleanName(have).ok ? cleanName(have).name : '';
};

/* the field, its live feedback and the save call, shared by the three places. `source` is what the server records (never the name). */
function nameForm({ source, id, onSaved, submitLabel, hintText = 'Shown to people you share decks with, and in emails we send for you.' }) {
  const input = el('input', { type: 'text', id: id + '-input', class: 'name-input', maxLength: NAME_MAX + 10, autocomplete: 'name', autocapitalize: 'words', spellcheck: false, value: prefill(), 'aria-describedby': id + '-hint ' + id + '-err', required: true });
  const hint = el('p', { class: 'muted small', id: id + '-hint', text: hintText });
  const err = el('p', { class: 'err small name-err', id: id + '-err', role: 'status', 'aria-live': 'polite' });
  const go = el('button', { class: 'btn primary', type: 'submit', id: id + '-save', text: submitLabel });
  let tried = false, busy = false;
  const show = (m) => { err.textContent = m || ''; if (m) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); };
  const check = () => { const r = cleanName(input.value); show(r.ok ? '' : NAME_MESSAGE[r.reason] || NAME_MESSAGE.chars); return r; };
  input.addEventListener('input', () => { if (tried) check(); });
  const form = el('form', { class: 'name-form', novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); if (busy) return; tried = true;
    const r = check(); if (!r.ok) { input.focus(); return; }
    busy = true; go.disabled = true; err.textContent = '';
    try { const j = await api('POST', '/api/auth/name', { name: r.name, source }); await refreshAccount(); onSaved?.(j.name || r.name); }
    catch (x) {
      busy = false; go.disabled = false;
      show(x.status === 429 ? x.message || 'Too many tries. Wait a little and try again.' : x.body?.error === 'name' ? NAME_MESSAGE[x.body.reason] || NAME_MESSAGE.chars : x.status === 401 ? 'You were signed out. Sign in again.' : 'Could not save your name. Try again.');
      input.focus();
    }
  } },
  el('label', { class: 'field', for: id + '-input' }, el('span', { text: 'Your name' }), input), hint, err);
  return { form, input, go, show };
}

/* ---- a new account: one calm step before the app ---- */
let reqEl = null;
export function requireName() {
  if (account.nameStep !== 'required' || !account.email || reqEl) return Promise.resolve();
  return new Promise((resolve) => {
    const d = reqEl = el('dialog', { class: 'dlg name-dlg', id: 'dlg-name-required', 'aria-labelledby': 'nm-h' });
    const f = nameForm({ source: 'signup', id: 'nm', submitLabel: 'Continue', hintText: 'You can change it any time from the account menu.', onSaved: () => { d.close(); } });
    f.form.append(el('div', { class: 'dlg-actions' }, f.go));
    d.append(el('h2', { id: 'nm-h', text: 'What should we call you?' }), el('p', { class: 'muted', text: 'This is how you appear to the people you share decks with, and in the emails we send for you.' }), f.form);
    d.addEventListener('cancel', (e) => e.preventDefault());   // one required step: Esc does not skip it
    d.addEventListener('close', () => { d.remove(); reqEl = null; resolve(); });
    document.body.append(d); d.showModal();
    setTimeout(() => { f.input.focus(); f.input.select(); }, 30);
  });
}

/* ---- an older account without a confirmed name: a small card, once; "Not now" is remembered on this device ---- */
let offerEl = null;
export function maybeOfferName({ toast } = {}) {
  if (account.nameStep !== 'offer' || !account.email || later() || offerEl) return false;
  try { if (matchMedia('(max-width: 640px)').matches && location.pathname.startsWith('/e/')) return false; } catch {}   // on a phone the card would cover the editor's fields: it waits for the home screen
  const no = el('button', { class: 'btn ghost sm', type: 'button', id: 'nm-offer-no', text: 'Not now', onclick: () => { remember(); close(); } });
  const f = nameForm({ source: 'prompt', id: 'nm-offer', submitLabel: 'Save', onSaved: () => { close(); toast?.('Name saved'); } });
  f.go.className = 'btn primary sm';
  f.form.append(el('div', { class: 'pk-acts' }, f.go, no));
  const card = offerEl = el('div', { class: 'pk-offer name-offer', id: 'nm-offer', role: 'region', 'aria-labelledby': 'nm-offer-h' },
    el('div', { class: 'pk-badge', 'aria-hidden': 'true' }, avatar(account.email, 40, f.input.value)),
    el('h3', { id: 'nm-offer-h', text: 'What should we call you?' }),
    f.form);
  const close = () => { card.remove(); offerEl = null; };
  card.addEventListener('keydown', (e) => { if (e.key === 'Escape') { remember(); close(); } });
  document.body.append(card);
  return true;
}

/* ---- the account menu: "Your name" ---- */
let dlg = null;
export function nameDialog({ toast } = {}) {
  if (dlg) { try { dlg.close(); } catch {} dlg.remove(); dlg = null; }
  const opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.getElementById('btn-acct');   // the menu closes before this opens: focus goes back to the account button
  const d = dlg = el('dialog', { class: 'dlg name-dlg', id: 'dlg-name', 'aria-labelledby': 'nmd-h' });
  const cancel = el('button', { class: 'btn', type: 'button', id: 'nmd-cancel', text: 'Cancel', onclick: () => d.close() });
  const f = nameForm({ source: 'menu', id: 'nmd', submitLabel: 'Save', onSaved: () => { d.close(); toast?.('Name saved'); } });
  f.form.append(el('div', { class: 'dlg-actions' }, cancel, f.go));
  d.append(el('h2', { id: 'nmd-h', text: 'Your name' }), el('p', { class: 'muted', text: `Signed in as ${account.email}.` }), f.form);
  d.addEventListener('close', () => { d.remove(); if (dlg === d) dlg = null; try { opener?.isConnected && opener.focus?.({ preventScroll: true }); } catch {} });
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  document.body.append(d); d.showModal();
  setTimeout(() => { f.input.focus(); f.input.select(); }, 30);
  return d;
}

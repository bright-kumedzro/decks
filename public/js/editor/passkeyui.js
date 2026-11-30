/* Passkey UI for a signed-in person: the one-time offer after signing in, and the Passkeys section of Profile (/account#passkeys: add, rename, remove).
   Everything is built with textContent; confirmation is the app's confirmDialog (no window.confirm).
   The offer is shown once per sign-in at most, only where passkeys work, only to an account with none, and never again on this
   browser after "Not now" (a cookie, see passkeys.js). Nothing waits on it. */
import { el, signInDialog, account } from './account.js';
import { confirmDialog } from '../ui/confirm.js';
import { passkeysSupported, registerPasskey, listPasskeys, renamePasskey, removePasskey, offerSeen, rememberOffer } from '../passkeys.js';

const FLAG = 'decks:pk-offer';
/* called when a sign-in has just finished (any method) */
export function markSignedIn() { try { sessionStorage.setItem(FLAG, '1'); } catch {} }

const say = (e) => (e?.cancelled ? '' : e?.max ? 'You already have the most passkeys an account can hold. Remove one first.' : e?.exists ? 'This device already has a passkey for Decks.' : e?.status === 429 ? 'Too many tries. Wait a little and try again.' : 'Could not add the passkey. Try again.');
const when = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return ''; } };

let offerEl = null;
export async function maybeOfferPasskey({ toast, go } = {}) {
  let flagged = false; try { flagged = sessionStorage.getItem(FLAG) === '1'; sessionStorage.removeItem(FLAG); } catch {}
  if (!flagged || !passkeysSupported() || offerSeen() || offerEl) return;
  let have; try { have = await listPasskeys(); } catch { return; }
  if (have.length) return;
  const status = el('p', { class: 'err small', role: 'alert', id: 'pk-offer-err' });
  const add = el('button', { class: 'btn primary sm', type: 'button', id: 'pk-offer-add', text: 'Add a passkey' });
  const no = el('button', { class: 'btn ghost sm', type: 'button', id: 'pk-offer-no', text: 'Not now' });
  const text = el('p', { id: 'pk-offer-text', text: 'Use your fingerprint, face or device lock instead of waiting for an email.' });
  const card = offerEl = el('div', { class: 'pk-offer', id: 'pk-offer', role: 'region', 'aria-labelledby': 'pk-offer-h' },
    el('div', { class: 'pk-badge', 'aria-hidden': 'true' }, el('span', { class: 'pk-ic' })),
    el('h3', { id: 'pk-offer-h', text: 'Sign in faster next time with a passkey' }),
    el('div', {}, text, status),
    el('div', { class: 'pk-acts' }, add, no));
  const close = () => { card.remove(); offerEl = null; };
  no.onclick = () => { rememberOffer(); close(); };
  card.addEventListener('keydown', (e) => { if (e.key === 'Escape') { rememberOffer(); close(); } });
  add.onclick = () => { rememberOffer(); close(); go('/account#passkeys'); };   // adding happens in the Passkeys section of Profile, with that section focused
  document.body.append(card);
}

/* Adding a passkey needs a fresh sign-in (the server says 'fresh'): ask the person to confirm it is them the normal way, then bring them
   back to the Passkeys section with Add ready. Google leaves the page, so the intent is kept in sessionStorage and picked up by
   resumeAddPasskey(), which opens /account#passkeys. */
const RESUME = 'decks:pk-add', READY = 'decks:pk-ready';
async function confirmItsYou({ toast, section }) {
  try { sessionStorage.setItem(RESUME, '1'); } catch {}
  const who = await signInDialog({ reason: 'To add a passkey, confirm it’s you first. Sign in again the way you usually do.' });
  try { sessionStorage.removeItem(RESUME); } catch {}   // still here: no page change happened (Google leaves the page and keeps it)
  if (who) { try { sessionStorage.removeItem(FLAG); } catch {} section.ready(); }
}
export async function resumeAddPasskey({ go } = {}) {
  let on = false; try { on = sessionStorage.getItem(RESUME) === '1'; sessionStorage.removeItem(RESUME); } catch {}
  if (!on || !account.email || !passkeysSupported()) return false;
  try { sessionStorage.removeItem(FLAG); sessionStorage.setItem(READY, '1'); } catch {}
  await go('/account#passkeys'); return true;
}
const takeReady = () => { try { const r = sessionStorage.getItem(READY) === '1'; sessionStorage.removeItem(READY); return r; } catch { return false; } };

/* The Passkeys section of Profile (add, rename, remove). Returns { el, ready(), load() }. */
export function passkeysSection({ toast } = {}) {
  const list = el('ul', { class: 'pk-list', id: 'pk-list', 'aria-label': 'Your passkeys' });
  const status = el('p', { class: 'muted small', role: 'status', id: 'pk-status' });
  const add = el('button', { class: 'btn', type: 'button', id: 'pk-add', text: 'Add a passkey' });
  const root = el('div', { class: 'pk-section', id: 'pk-section' }, list, status, el('div', { class: 'acct-actions' }, add));
  let items = [];
  const paint = () => {
    list.replaceChildren(...items.map(row));
    if (!items.length) list.replaceChildren(el('li', { class: 'muted small pk-empty', text: 'No passkeys yet.' }));
    add.hidden = !passkeysSupported();
    if (!passkeysSupported() && !items.length) { list.replaceChildren(el('li', { class: 'muted small pk-empty', text: 'This browser cannot create passkeys.' })); }
  };
  const row = (p) => {
    const li = el('li', { class: 'pk-item' + (p.blocked ? ' blocked' : ''), 'data-id': p.id });
    const meta = p.blocked ? 'Blocked after a suspicious sign-in. Remove it and add it again.' : `Added ${when(p.created)} · ${p.lastUsed ? 'last used ' + when(p.lastUsed) : 'never used'}`;
    const name = el('div', {}, el('div', { class: 'pk-name', text: p.name }), el('div', { class: 'pk-meta', text: meta }));
    const ren = el('button', { class: 'btn ghost sm', type: 'button', text: 'Rename', 'aria-label': `Rename ${p.name}`, onclick: () => edit(li, p) });
    const del = el('button', { class: 'btn ghost sm danger', type: 'button', text: 'Remove', 'aria-label': `Remove ${p.name}`, onclick: async () => {
      const yes = await confirmDialog({ title: 'Remove this passkey?', message: `“${p.name}” will no longer sign in to Decks, and your other devices are signed out. You can add it again later.`, confirm: 'Remove' });
      if (!yes) return;
      try { items = await removePasskey(p.id); paint(); status.className = 'muted small'; status.textContent = 'Passkey removed.'; toast?.('Passkey removed'); document.dispatchEvent(new CustomEvent('decks:sessions-changed')); } catch { status.className = 'err small'; status.textContent = 'Could not remove it. Try again.'; }
    } });
    li.append(el('span', { class: 'pk-ic', 'aria-hidden': 'true' }), name, el('div', { class: 'pk-acts' }, ren, del));
    return li;
  };
  const edit = (li, p) => {
    const input = el('input', { type: 'text', maxLength: 40, value: p.name, 'aria-label': 'Passkey name' });
    const save = async () => { const v = input.value.trim(); if (!v) return paint(); try { items = await renamePasskey(p.id, v); } catch { status.className = 'err small'; status.textContent = 'Could not rename it.'; } paint(); };
    const f = el('form', { class: 'field', onsubmit: (e) => { e.preventDefault(); save(); } }, input);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); paint(); } });
    li.replaceChildren(el('span', { class: 'pk-ic', 'aria-hidden': 'true' }), f, el('div', { class: 'pk-acts' }, el('button', { class: 'btn sm primary', type: 'submit', text: 'Save', onclick: (e) => { e.preventDefault(); save(); } }), el('button', { class: 'btn sm ghost', type: 'button', text: 'Cancel', onclick: paint })));
    input.focus(); input.select();
  };
  const self = {
    el: root,
    ready() { status.className = 'muted small'; status.textContent = 'You’re signed in again. Press Add a passkey to continue.'; add.focus(); },
    load() { return listPasskeys().then((l) => { items = l; paint(); }, () => { status.className = 'err small'; status.textContent = 'Could not load your passkeys.'; }); },
  };
  add.onclick = async () => {
    add.disabled = true; status.className = 'muted small'; status.textContent = 'Waiting for your device…';
    try { items = await registerPasskey(); rememberOffer(); paint(); status.textContent = 'Passkey added.'; toast?.('Passkey added'); }
    catch (e) {
      if (e?.code === 'fresh') { status.textContent = ''; add.disabled = false; confirmItsYou({ toast, section: self }); return; }
      status.className = 'err small'; status.textContent = say(e);
    }
    add.disabled = false;
  };
  paint();
  if (takeReady()) self.load().then(() => self.ready()); else self.load();
  return self;
}

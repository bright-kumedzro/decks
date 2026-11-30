/* Who is signed in, and the sign-in dialog.
   Sign-in is Continue with Google, a passkey, or an emailed 6-digit code (typed into the dialog, in the tab you are in) or an emailed link (opened anywhere: this tab
   hears about it through BroadcastChannel, a storage event, or a short poll, then carries on by itself). No password. */
import { authSync } from '../authsync.js';
import { avatarColor, initialOf, initialsFor } from '../doc/people.js';
import { passkeysSupported, conditionalSupported, signInWithPasskey } from '../passkeys.js';
export { avatarColor, initialOf };

export const $ = (id) => document.getElementById(id);
export const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'style') n.style.cssText = v; else if (k in n && k !== 'list' && k !== 'form') n[k] = v; else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter((x) => x != null && x !== false));
  return n;
};

export async function api(method, path, body, headers = {}) {
  const raw = body instanceof Blob || body instanceof Uint8Array;
  const r = await fetch(path, { method, headers: { ...(raw ? { 'Content-Type': 'application/octet-stream' } : method !== 'GET' ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status, body: j });
  return j;
}

/* name: what others see (the chosen name, else a guess from the address); nameSet: the person confirmed one; nameStep: 'required' | 'offer' | null (lib/names.js); guess: the prefill */
export const account = { email: null, owner: false, admin: false, configured: true, known: false, google: false, name: '', nameSet: false, nameStep: null, guess: '' };
const listeners = new Set();
export const onAccount = (f) => { listeners.add(f); return () => listeners.delete(f); };
export async function refreshAccount() {
  try {
    const m = await api('GET', '/api/auth/me');
    account.email = m.email || null; account.owner = !!m.owner; account.admin = !!m.admin; account.configured = m.configured !== false; account.google = !!m.google; account.known = true;
    account.name = m.name || ''; account.nameSet = !!m.nameSet; account.nameStep = m.nameStep || null; account.guess = m.guess || '';
    try { if (account.email) localStorage.setItem('decks:me', account.email); else localStorage.removeItem('decks:me'); } catch {}
  } catch {
    // server unreachable: keep working as whoever we were last time (the server still decides what is allowed)
    let last = null; try { last = localStorage.getItem('decks:me'); } catch {}
    account.email = last; account.owner = !!last; account.known = false; account.nameStep = null;
  }
  listeners.forEach((f) => f(account));
  return account;
}
export const maskEmail = (e) => { const [l, d] = String(e).split('@'); return `${[...l][0] || ''}•••@${d}`; };
/* the round avatar: up to two initials of the name, the first letter of the address without one */
export const avatar = (email, size = 28, name = '') => { const t = initialsFor(email, name); return el('span', { class: 'av', style: `width:${size}px;height:${size}px;background:${avatarColor(email)};font-size:${Math.round(size * (t.length > 1 ? 0.38 : 0.46))}px`, 'aria-hidden': 'true', text: t }); };

/* ---------------- the sign-in dialog ---------------- */
let dlg = null;
/* signInDialog({ reason?, next? }) -> Promise<email|null>: resolves with the address once signed in, null if dismissed.
   `reason` is one line of context under the heading; `next` is a path to go to afterwards (a /d/ or /e/ link or "/"). */
export function signInDialog({ reason = '', next = '' } = {}) {
  if (dlg) { try { dlg.close(); } catch {} dlg.remove(); dlg = null; }
  return new Promise((resolve) => {
    const d = dlg = el('dialog', { class: 'dlg', id: 'dlg-signin', 'aria-labelledby': 'si-h' });
    const body = el('div', { id: 'si-body' }), actions = el('div', { class: 'dlg-actions', id: 'si-actions' });
    d.append(el('h2', { id: 'si-h', text: 'Sign in to Decks' }), body, actions, el('p', { class: 'muted small si-legal' }, 'By continuing you accept the ', el('a', { href: '/terms', target: '_blank', rel: 'noopener', text: 'Terms' }), ' and ', el('a', { href: '/privacy', target: '_blank', rel: 'noopener', text: 'Privacy' }), '.'));
    document.body.append(d);
    let waiting = null, done = false, email = '', pkAbort = null;
    const stopPasskey = () => { try { pkAbort?.abort(); } catch {} pkAbort = null; };
    const finish = (who) => {
      if (done) return; done = true; waiting?.stop(); stopPasskey();
      if (d.open) d.close();
      d.remove(); if (dlg === d) dlg = null;
      resolve(who);
    };
    d.addEventListener('close', () => { stopPasskey(); if (!done) { done = true; waiting?.stop(); d.remove(); if (dlg === d) dlg = null; resolve(null); } });
    const cancel = el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => d.close() });
    const set = (kids, acts = []) => { body.replaceChildren(...[].concat(kids).filter(Boolean)); actions.replaceChildren(...acts, cancel); };
    const signedIn = async () => { await refreshAccount(); if (account.email) { finish(account.email); if (next) location.assign(next); return true; } return false; };

    /* where Google sends the person back to: only this site's own deck links (the server checks again) */
    const here = [next, new URLSearchParams(location.search).get('next'), location.pathname].find((p) => /^\/[de]\/[A-Za-z0-9_-]{16}$/.test(p || '')) || '';
    function emailStep(msg = '') {
      waiting?.stop(); stopPasskey();
      const input = el('input', { type: 'email', id: 'si-email', autocomplete: 'username webauthn', placeholder: 'you@example.com', required: true, value: email, 'aria-label': 'Your email' });
      const status = el('p', { class: 'muted small', role: 'status', id: 'si-status', text: msg });
      const form = el('form', { class: 'si-form', onsubmit: async (e) => {
        e.preventDefault(); email = input.value.trim().toLowerCase(); status.className = 'muted small'; status.textContent = 'Sending…'; go.disabled = true;
        try { await api('POST', '/api/auth/request', { email }); codeStep(); }
        catch (err) { status.className = 'err small'; status.textContent = err.status === 429 ? 'Too many tries. Wait a little and try again.' : err.status === 503 ? 'Sign-in is not set up on this server.' : 'Could not send the code. Check the address and try again.'; go.disabled = false; }
      } },
      el('label', { class: 'field' }, el('span', { text: 'Your email' }), input), status);
      const go = el('button', { class: 'btn primary', type: 'submit', id: 'si-send', text: 'Email me a code' });
      form.append(el('div', { class: 'dlg-actions' }, go));
      const pkOn = passkeysSupported();
      const methods = [];
      if (account.google) methods.push(el('a', { class: 'gbtn', id: 'si-google', href: '/api/auth/google' + (here ? '?next=' + encodeURIComponent(here) : '') }, el('img', { src: '/img/google-g.svg', alt: '', width: 18, height: 18 }), el('span', { text: 'Continue with Google' })));
      if (pkOn) {
        const pkBtn = el('button', { class: 'btn', type: 'button', id: 'si-passkey', onclick: async () => {
          stopPasskey(); pkBtn.disabled = true; status.className = 'muted small'; status.textContent = 'Waiting for your passkey…';
          try { await signInWithPasskey(); status.textContent = 'Signed in.'; if (!(await signedIn())) pkBtn.disabled = false; }
          catch (err) { pkBtn.disabled = false; if (err.code === 'suspended') { status.className = 'err small'; status.textContent = 'This account is unavailable. Contact contact@brightkumedzro.com.'; } else if (err.cancelled) { status.textContent = ''; startConditional(); } else { status.className = 'err small'; status.textContent = err.status === 429 ? 'Too many tries. Wait a little and try again.' : 'That passkey did not work. Try again, or use the email code.'; startConditional(); } }
        } }, el('span', { class: 'pk-ic', 'aria-hidden': 'true' }), el('span', { text: 'Sign in with a passkey' }));
        methods.push(pkBtn);
      }
      /* autofill: the email field offers the person's passkeys where the browser can (it never blocks the form) */
      const startConditional = async () => {
        if (!pkOn || !(await conditionalSupported()) || done || !d.isConnected || !input.isConnected) return;
        stopPasskey(); const ac = pkAbort = new AbortController();
        try { await signInWithPasskey({ conditional: true, signal: ac.signal }); if (!ac.signal.aborted) { status.textContent = 'Signed in.'; await signedIn(); } }
        catch (err) { /* aborted, or not chosen: nothing to say */ }
      };
      set([el('p', { text: reason || 'Your decks are saved to your account and available on every device you sign in on.' }),
        methods.length ? el('div', { class: 'si-methods' }, ...methods) : null,
        methods.length ? el('div', { class: 'si-or', role: 'separator', 'aria-label': 'or use your email' }, 'or') : null,
        form], []); actions.hidden = false; actions.replaceChildren(cancel);
      setTimeout(() => { input.focus(); startConditional(); }, 30);
    }

    function codeStep() {
      const status = el('p', { class: 'muted small', role: 'status', id: 'si-status', text: '' });
      const input = el('input', { type: 'text', id: 'si-code', inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 7, pattern: '[0-9 ]*', placeholder: '000000', class: 'codebox', 'aria-label': '6-digit code' });
      let busy = false;
      const submit = async () => {
        const c = input.value.replace(/\D/g, ''); if (c.length !== 6 || busy) return;
        busy = true; status.className = 'muted small'; status.textContent = 'Checking…';
        try { await api('POST', '/api/auth/code', { email, code: c }); status.textContent = 'Signed in.'; if (!(await signedIn())) { busy = false; } }
        catch (err) { busy = false; status.className = 'err small'; if (err.body?.error === 'suspended') { status.textContent = 'This account is unavailable. Contact contact@brightkumedzro.com.'; return; } status.textContent = err.status === 429 ? 'Too many tries. Wait a little and try again.' : 'That code did not work. Check it, or send a new one.'; input.select(); }
      };
      input.addEventListener('input', () => { input.value = input.value.replace(/[^\d ]/g, ''); if (input.value.replace(/\D/g, '').length === 6) submit(); });
      const resend = el('button', { class: 'btn', type: 'button', id: 'si-resend', text: 'Send a new code', onclick: async () => {
        resend.disabled = true; status.className = 'muted small'; status.textContent = 'Sending…';
        try { await api('POST', '/api/auth/request', { email }); status.textContent = 'Sent again. Use the newest code.'; }
        catch (err) { status.className = 'err small'; status.textContent = err.status === 429 ? 'Too many tries. Wait a little and try again.' : 'Could not send it. Try again in a moment.'; }
        setTimeout(() => { resend.disabled = false; }, 4000);
      } });
      set([el('div', { class: 'si-code' },
        el('p', { class: 'si-lead', text: `We sent a 6-digit code to ${maskEmail(email)}. It expires in 10 minutes.` }),
        input, status,
        el('p', { class: 'muted small', text: 'Or open the link in the email on this device.' }))],
      [el('button', { class: 'btn', type: 'button', id: 'si-other', text: 'Use a different email', onclick: () => emailStep() }), resend]);
      setTimeout(() => input.focus(), 30);
      // the link, opened in another tab of this browser, tells this one; the poll is the last resort
      waiting?.stop(); stopPasskey();
      let stopped = false, checking = false;
      const poll = async () => { if (stopped || checking || done) return; checking = true; try { await signedIn(); } finally { checking = false; } };
      const sync = authSync((m) => { if (m.t === 'signed-in') { if (d.open && !stopped) sync.send('ack', m.n); poll(); } });
      const timer = setInterval(poll, 3000);
      waiting = { stop() { stopped = true; clearInterval(timer); sync.close(); } };
    }

    emailStep();
    d.showModal();
  });
}

/* the avatar menu and the Sign in button in the top bar */
export function paintAccountButton(host, { onSignIn, onMenu }) {
  host.replaceChildren();
  if (!account.email) {
    host.append(el('button', { class: 'btn', type: 'button', id: 'btn-signin', text: 'Sign in', onclick: onSignIn }));
    return;
  }
  const b = el('button', { class: 'avbtn', type: 'button', id: 'btn-acct', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Account: ${account.nameSet ? account.name + ', ' : ''}${account.email}`, title: account.nameSet ? `${account.name} · ${account.email}` : account.email, onclick: (e) => onMenu(e.currentTarget) }, avatar(account.email, 34, account.nameSet ? account.name : ''));
  host.append(b);
}

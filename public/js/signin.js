/* The sign-in link opens this page; only the button press spends the token, so mail scanners that prefetch links cannot. */
import { authSync, nonce } from './authsync.js';
const token = new URLSearchParams(location.search).get('token') || '';
const go = document.getElementById('go'), err = document.getElementById('err'), who = document.getElementById('who'), hint = document.getElementById('hint');
const card = document.getElementById('card'), done = document.getElementById('done');
/* Login CSRF: a link someone else requested would sign you in as THEM. So say who it signs in as (the address is in the token
   body; the server checks the signature), with the part before the @ masked after its first character. */
const mask = (e) => { const [l, d] = e.split('@'); return `${[...l][0] || ''}•••@${d}`; };
let email = '';
try { email = JSON.parse(atob(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))).e; } catch {}
if (!/^[A-Za-z0-9_.-]{20,600}$/.test(token) || typeof email !== 'string' || !/^[^@]+@[^@]+$/.test(email)) { err.textContent = 'This link is not valid. Ask for a new one from the Publish button.'; who.textContent = 'Sign in to Decks'; hint.hidden = true; }
else { who.textContent = `Sign in as ${mask(email)}?`; go.disabled = false; }
history.replaceState(null, '', '/signin');

/* After success: say what happens next. If a Decks tab in this browser is waiting to publish, it answers within a moment and
   finishes the job by itself; if nobody answers (another browser, or a phone) the deck is not here, so say where to go. */
function finish() {
  card.hidden = true; done.hidden = false;
  const title = document.getElementById('d-title'), msg = document.getElementById('d-msg'), acts = document.getElementById('d-acts'), more = document.getElementById('d-more');
  title.textContent = 'You’re signed in ✓';
  msg.textContent = 'Checking for your Decks tab…';
  let answered = false;
  const n = nonce();
  const sync = authSync((m) => { if (m.t === 'ack' && m.n === n && !answered) { answered = true; waiting(); } });
  function waiting() {
    msg.textContent = 'Your deck is publishing in your other Decks tab.';
    more.textContent = 'You can close this tab.';
    const close = Object.assign(document.createElement('button'), { type: 'button', className: 'btn primary', textContent: 'Close this tab' });
    close.addEventListener('click', () => { try { window.close(); } catch {} close.hidden = true; });   // only works for tabs a script opened; otherwise the message above is enough
    acts.replaceChildren(close);
  }
  sync.send('signed-in', n);
  setTimeout(() => {
    if (answered) return;
    msg.textContent = 'Open Decks on the computer where your deck is and press Publish again. Signed in on this device too.';
    more.textContent = 'On that computer you are only signed in if you used this same browser; otherwise it will email you a fresh link.';
    const open = Object.assign(document.createElement('a'), { href: '/', className: 'btn', textContent: 'Open Decks here' });
    acts.replaceChildren(open);
  }, 1200);
}

go.addEventListener('click', async () => {
  go.disabled = true; err.textContent = '';
  try {
    const r = await fetch('/api/auth/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) { finish(); return; }
    err.textContent = 'This link has expired or was already used. Ask for a new one from the Publish button.';
  } catch { err.textContent = 'Could not reach the server. Check your connection and try again.'; }
  go.disabled = false;
});

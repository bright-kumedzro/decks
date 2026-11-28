/* The sign-in link opens this page; only the button press spends the token, so mail scanners that prefetch links cannot. */
const token = new URLSearchParams(location.search).get('token') || '';
const go = document.getElementById('go'), err = document.getElementById('err'), who = document.getElementById('who');
/* Login CSRF: a link someone else requested would sign you in as THEM. So say who it signs in as (the address is in the token
   body; the server checks the signature), with the part before the @ masked after its first character. */
const mask = (e) => { const [l, d] = e.split('@'); return `${[...l][0] || ''}•••@${d}`; };
let email = '';
try { email = JSON.parse(atob(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))).e; } catch {}
if (!/^[A-Za-z0-9_.-]{20,600}$/.test(token) || typeof email !== 'string' || !/^[^@]+@[^@]+$/.test(email)) { err.textContent = 'This link is not valid. Ask for a new one from the Publish button.'; who.textContent = 'Sign in to Decks'; document.getElementById('hint').hidden = true; }
else { who.textContent = `Sign in as ${mask(email)}?`; go.disabled = false; }
history.replaceState(null, '', '/signin');
go.addEventListener('click', async () => {
  go.disabled = true; err.textContent = '';
  try {
    const r = await fetch('/api/auth/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) { location.replace(j.to || '/'); return; }
    err.textContent = 'This link has expired or was already used. Ask for a new one from the Publish button.';
  } catch { err.textContent = 'Could not reach the server. Check your connection and try again.'; }
  go.disabled = false;
});

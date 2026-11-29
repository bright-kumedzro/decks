/* The email gate on a shared link: one field. The address is not verified; the owner sees it with the visit. */
const f = document.getElementById('gate'), email = document.getElementById('gate-email'), err = document.getElementById('gate-err'), go = document.getElementById('gate-go');
f.addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = email.value.trim();
  if (!/^[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/.test(v)) { err.textContent = 'Enter a valid email address.'; err.hidden = false; email.focus(); return; }
  err.hidden = true; go.disabled = true;
  try {
    const r = await fetch('/api/v', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: 'gate', d: f.dataset.d, l: f.dataset.l, email: v }) });
    if (r.ok) { location.reload(); return; }
    const j = await r.json().catch(() => ({}));
    err.textContent = j.error || 'Something went wrong. Try again.';
  } catch { err.textContent = 'Could not reach the server. Check your connection.'; }
  err.hidden = false; go.disabled = false;
});

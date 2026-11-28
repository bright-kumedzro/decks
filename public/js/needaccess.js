/* "You need access" page: switch to a different email = sign out here, then sign in again on the home page, coming back to the deck. */
const b = document.getElementById('switch');
/* nothing of the account stays readable here: every IndexedDB database of this origin (the decks' documents and images) and the
   remembered ids. (The logout response also asks the browser to clear its storage; this covers browsers that ignore that.) */
async function purge() {
  try {
    const names = (await indexedDB.databases?.())?.map((d) => d.name).filter(Boolean) || [];
    await Promise.all(names.map((n) => new Promise((res) => { const r = indexedDB.deleteDatabase(n); r.onsuccess = r.onerror = r.onblocked = () => res(); })));
  } catch {}
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('decks:')) localStorage.removeItem(k); } catch {}
}
b?.addEventListener('click', async () => {
  b.disabled = true;
  try { await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch {}
  await purge();
  location.href = '/?signin=1&next=' + encodeURIComponent(b.dataset.next || '/');
});

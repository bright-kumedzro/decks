/* Tells the Decks tab that is waiting to publish that sign-in finished in another tab of the same browser.
   BroadcastChannel first, a localStorage write (the `storage` event reaches other tabs only) as the fallback.
   A message is only a nudge: { t: 'signed-in' | 'ack', n }. It carries no secret and grants nothing; the waiting tab re-asks
   the server (/api/auth/me) before it believes it. */
const NAME = 'decks-auth', KEY = 'decks-auth-msg';
const sane = (m) => m && (m.t === 'signed-in' || m.t === 'ack') && typeof m.n === 'string' && m.n.length <= 40;

export function authSync(onMessage) {
  let bc = null;
  try { bc = new BroadcastChannel(NAME); } catch {}
  const seen = new Set();
  const got = (m) => { if (!sane(m)) return; const k = m.t + m.n; if (seen.has(k)) return; seen.add(k); onMessage({ t: m.t, n: m.n }); };
  if (bc) bc.onmessage = (e) => got(e.data);
  const onStorage = (e) => { if (e.key !== KEY || !e.newValue) return; try { got(JSON.parse(e.newValue)); } catch {} };
  addEventListener('storage', onStorage);
  return {
    send(t, n) {
      const m = { t, n };
      try { bc?.postMessage(m); } catch {}
      try { localStorage.setItem(KEY, JSON.stringify({ ...m, r: Math.random() })); } catch {}
    },
    close() { removeEventListener('storage', onStorage); try { bc?.close(); } catch {} },
  };
}
export const nonce = () => Math.random().toString(36).slice(2, 12);

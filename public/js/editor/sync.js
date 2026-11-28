/* Cloud sync for one account deck: a Yjs document, persisted in this browser (y-indexeddb) so work survives reloads and offline
   periods, and synced to the server over HTTP (Phase A transport):
     - local changes: pushed as Yjs updates, debounced about 300 ms (POST /api/decks/:id/updates)
     - remote changes: polled while this tab is visible (GET .../updates?since=N): every 2 s after a change, backing off to every 15 s
       while nothing happens (pace.js), not at all while the tab is hidden, and at once when it comes back. When the server says the deck
       is gone or access was taken away, the copy of the document kept in this browser is deleted.
   `shadow` is a second document that only ever holds what the server is known to have; what to send is always
   encodeStateAsUpdate(doc, stateVector(shadow)), so nothing is lost across reloads or failed requests, and nothing is sent twice.
   Phase B swaps the poll for a WebSocket push and adds presence; the document and this diffing stay as they are.
   openDeckSync(id, { onRemote(), onStatus(state, detail), uploadAssets() }) -> { doc, ready, local(json), flush(), dirty(), destroy() }
   states: 'saved' | 'saving' | 'offline' | 'error' | 'gone' */
import { Y, IndexeddbPersistence, applyJson, docToJson } from '/vendor/yjs/doc.js';
import { cleanDeck } from '../player/schema.js';
import { POLL, nextDelay } from './pace.js';

const DEBOUNCE_MS = 300;
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function openDeckSync(id, { onRemote, onStatus, uploadAssets } = {}) {
  const doc = new Y.Doc(), shadow = new Y.Doc();
  const idb = new IndexeddbPersistence('decks-y:' + id, doc);
  let seq = 0, synced = false, pushing = false, again = false, timer = 0, pollT = 0, delay = POLL.min, destroyed = false, blocked = '', state = 'saving', fresh = false, forceUpload = false, started = false;
  const set = (s, detail) => { if (state !== s || detail) { state = s; onStatus?.(s, detail); } };
  // 404/403: the deck is gone or access was taken away: nothing of it may stay readable in this browser (401 is only a lapsed sign-in)
  const gone = (status) => { set('gone', status); if (status !== 401) { try { idb.clearData().catch(() => {}); } catch {} } };
  const wake = () => { delay = POLL.min; schedule(); };
  const api = async (path, init = {}) => {
    const r = await fetch(`/api/decks/${id}/${path}`, { credentials: 'same-origin', ...init, headers: { ...(init.method && init.method !== 'GET' ? { 'Content-Type': init.body instanceof Uint8Array ? 'application/octet-stream' : 'application/json' } : {}), ...init.headers } });
    return r;
  };
  const pending = () => Y.encodeStateAsUpdate(doc, Y.encodeStateVector(shadow));
  // encodeStateAsUpdate always carries the whole delete set, so "anything to send" is decided by comparing snapshots instead
  const hasPending = () => !Y.equalSnapshots(Y.snapshot(doc), Y.snapshot(shadow));
  const dirty = () => !synced || hasPending() || pushing;

  /* remote changes land in the document with origin 'remote' (they must not be sent back) */
  let remoteChanged = false;
  doc.on('update', (u, origin) => {
    if (origin === 'remote') { remoteChanged = true; return; }
    if (destroyed || origin === 'seed') return;
    set('saving'); clearTimeout(timer); timer = setTimeout(() => { push(); }, DEBOUNCE_MS); wake();
  });

  async function pull() {
    let r;
    try { r = await api(`updates?since=${seq}`); } catch { set('offline'); return false; }
    if (r.status === 404 || r.status === 401 || r.status === 403) { gone(r.status); return false; }
    if (!r.ok) { set('offline'); return false; }
    const j = await r.json();
    if (j.update) {
      const u = unb64(j.update);
      remoteChanged = false;
      Y.applyUpdate(shadow, u, 'remote');
      Y.applyUpdate(doc, u, 'remote');
      if (remoteChanged && synced) onRemote?.();
    }
    seq = j.seq; synced = true; fresh = true;
    return true;
  }

  async function push() {
    clearTimeout(timer);
    if (destroyed || blocked) return;
    if (pushing) { again = true; return; }
    if (!synced && !(await pull())) return;   // never send before we know what the server has
    pushing = true;
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        if (!hasPending()) { set('saved'); return; }
        const diff = pending();
        set('saving');
        if (uploadAssets) { try { await uploadAssets(forceUpload); forceUpload = false; } catch { set('offline'); return; } }
        let r;
        try { r = await api('updates', { method: 'POST', body: diff }); } catch { set('offline'); return; }
        if (r.ok) { Y.applyUpdate(shadow, diff, 'remote'); continue; }   // loop: anything typed while it was in flight goes next
        const msg = (await r.json().catch(() => ({}))).error || '';
        if (r.status === 409 && msg === 'asset missing') { forceUpload = true; await new Promise((res) => setTimeout(res, 400)); continue; }   // the image upload is still on its way (or the server's copy was cleaned up: send it again)
        if (r.status === 409 || r.status === 429) { await pull(); await new Promise((res) => setTimeout(res, 300 + attempt * 400)); continue; }   // somebody else wrote in between: re-read, then send again
        if (r.status === 404 || r.status === 401) { gone(r.status); return; }
        blocked = msg || `Rejected (${r.status})`; set('error', blocked); return;
      }
      set('saving');   // still busy: the poll will try again
    } finally {
      pushing = false;
      if (again && !destroyed) { again = false; setTimeout(push, 50); }
    }
  }

  /* one poll; true when something happened (a change arrived, or there was something to send), so the pace resets */
  async function tick() {
    if (destroyed || document.hidden || pushing) return false;
    const before = seq, hadPending = hasPending();
    const ok = await pull();
    if (ok && hasPending()) { await push(); return true; }
    if (!ok) return false;
    if (state === 'offline' || state === 'saving') { if (!hasPending() && synced) set('saved'); }
    return seq !== before || hadPending;
  }
  function schedule() {
    clearTimeout(pollT);
    if (!started || destroyed || document.hidden) return;   // not before the first pull; a hidden tab asks nothing; onVisible starts it again
    pollT = setTimeout(async () => { const changed = await tick(); delay = nextDelay(delay, changed); schedule(); }, delay);
  }
  const onVisible = () => { if (document.hidden) clearTimeout(pollT); else { delay = POLL.min; tick().finally(schedule); } };
  const onOnline = () => { blocked = blocked && state === 'error' ? blocked : ''; push(); wake(); tick(); };
  const onOffline = () => set('offline');
  document.addEventListener('visibilitychange', onVisible); addEventListener('online', onOnline); addEventListener('offline', onOffline);

  const ready = (async () => {
    await idb.whenSynced;
    const ok = await pull();
    if (ok) { if (hasPending()) push(); else set('saved'); } else if (state !== 'gone') set('offline');
    started = state !== 'gone'; schedule();
    return ok;
  })();

  return {
    doc, ready, state: () => state,
    /* the editor's plain deck JSON -> the document (cleaned the way the server will clean it, so it is never refused) */
    local(json) {
      let clean; try { clean = cleanDeck(json, { cloud: true }); } catch (e) { console.warn('not synced:', e.message); return false; }
      applyJson(doc, clean, 'local'); return true;
    },
    toJson: () => docToJson(doc),
    flush: async () => { clearTimeout(timer); if (!destroyed && !blocked) await push(); return state; },
    dirty, hasPending, pollDelay: () => delay,
    retry() { blocked = ''; return push(); },
    destroy() { destroyed = true; clearTimeout(timer); clearTimeout(pollT); document.removeEventListener('visibilitychange', onVisible); removeEventListener('online', onOnline); removeEventListener('offline', onOffline); try { idb.destroy(); } catch {} },
    clearLocal: () => idb.clearData(),
    isFresh: () => fresh,
  };
}

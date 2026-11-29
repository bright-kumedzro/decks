/* Cloud sync for one account deck: a Yjs document, persisted in this browser (y-indexeddb) so work survives reloads and offline
   periods, and synced to the server over HTTP (Phase A transport):
     - local changes: pushed as Yjs updates, debounced about 300 ms (POST /api/decks/:id/updates)
     - remote changes: polled while this tab is visible (GET .../updates?since=N): every 2 s after a change, backing off to every 15 s
       while nothing happens (pace.js), not at all while the tab is hidden, and at once when it comes back. When the server says the deck
       is gone or access was taken away, the copy of the document kept in this browser is deleted.
   `shadow` is a second document that only ever holds what the server is known to have; what to send is always
   encodeStateAsUpdate(doc, stateVector(shadow)), so nothing is lost across reloads or failed requests, and nothing is sent twice.
   Phase B adds a live stream (live.js, a WebSocket to api/ws.js) next to this: committed updates from other editors arrive over it
   within a fraction of a second and are applied exactly like a poll result, and presence (who is here, where) rides on it. While the
   stream is up the poll slows to a safety check every 45 s; when it is down (proxy, offline, server without the listener) the poll
   runs at its normal pace, so sync never depends on the stream. Updates still leave only through the POST above.
   The extra hooks: onRemote(by), onConn(state), onPeers(list); live() and undo (a Y.UndoManager of this person's own edits only).
   openDeckSync(id, { onRemote(), onStatus(state, detail), uploadAssets() }) -> { doc, ready, local(json), flush(), dirty(), destroy() }
   states: 'saved' | 'saving' | 'offline' | 'trouble' | 'error' | 'gone'
     offline  the request never reached the server (no network): "Offline, changes will sync"
     trouble  the server answered with a 5xx (or an image upload failed that way): "Couldn't save to your account, retrying", with the
              status as the detail; retried with exponential backoff (2 s doubling to 60 s) and at once when the tab regains focus
     error    the server refused the change (a 4xx other than the retryable ones): detail = its own message; it is not retried */
import { Y, IndexeddbPersistence, applyJson, docToJson } from '/vendor/yjs/doc.js';
import { cleanDeck } from '../player/schema.js';
import { POLL, nextDelay, LIVE_POLL } from './pace.js';
import { openLive } from './live.js';

const DEBOUNCE_MS = 300;
/* While the stream is up, sending is throttled instead of debounced: the first change after a pause goes out almost at once and a
   steady stream of typing goes out at most every 250 ms, so other editors see it within a fraction of a second at the same request rate
   as before (a debounce would hold typing back until the typist pauses). */
const LIVE_LEAD_MS = 40, LIVE_EVERY_MS = 250;
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function openDeckSync(id, { onRemote, onBeforeRemote, onStatus, onConn, onPeers, uploadAssets } = {}) {
  const doc = new Y.Doc(), shadow = new Y.Doc();
  const idb = new IndexeddbPersistence('decks-y:' + id, doc);
  let backoff = 0, retryT = 0, seq = 0, live = null, lastBy = null, lastPush = 0, synced = false, pushing = false, again = false, timer = 0, pollT = 0, delay = POLL.min, destroyed = false, blocked = '', state = 'saving', fresh = false, forceUpload = false, started = false;
  const set = (s, detail) => {
    if (state === 'gone') return;   // the end: nothing more is polled, pushed or reported (a second 'gone' would only repeat the goodbye)
    if (state !== s || detail) {
      state = s;
      if (s === 'gone') { clearTimeout(timer); clearTimeout(pollT); timer = pollT = 0; try { live?.close(); } catch {} }
      onStatus?.(s, detail);
    }
  };
  // 404/403: the deck is gone or access was taken away: nothing of it may stay readable in this browser (401 is only a lapsed sign-in)
  const gone = (status) => { set('gone', status); if (status !== 401) { try { idb.clearData().catch(() => {}); } catch {} } };
  // your own edits, for the editor's Undo: remote changes (origin 'remote') and other people's are never on this stack
  const um = new Y.UndoManager(doc.getMap('deck'), { trackedOrigins: new Set(['local']), captureTimeout: 400 });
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
    set('saving');
    if (live?.state() === 'live') { if (!timer) timer = setTimeout(() => { timer = 0; push(); }, Math.max(LIVE_LEAD_MS, LIVE_EVERY_MS - (Date.now() - lastPush))); }
    else { clearTimeout(timer); timer = setTimeout(() => { timer = 0; push(); }, DEBOUNCE_MS); }
    wake();
  });

  /* the server (not the network) is failing: say so, and try again with a growing wait (a pending change is never dropped) */
  function trouble(detail) {
    set('trouble', detail);
    backoff = Math.min(60000, (backoff || 1000) * 2);
    clearTimeout(retryT); retryT = setTimeout(() => { retryT = 0; if (!destroyed && !blocked) push(); }, backoff);
  }
  async function pull() {
    let r;
    try { r = await api(`updates?since=${seq}`); } catch { set('offline'); return false; }
    if (r.status === 404 || r.status === 401 || r.status === 403) { gone(r.status); return false; }
    if (r.status >= 500) { trouble(`HTTP ${r.status}`); return false; }
    if (!r.ok) { set('offline'); return false; }
    const j = await r.json();
    if (j.update) {
      const u = unb64(j.update);
      remoteChanged = false; onBeforeRemote?.();   // (the editor notes where the caret is, then the change lands)
      Y.applyUpdate(shadow, u, 'remote');
      Y.applyUpdate(doc, u, 'remote');
      if (remoteChanged && synced) onRemote?.(null);
    }
    seq = Math.max(seq, j.seq); synced = true; fresh = true;
    return true;
  }

  /* an update that arrived over the stream: applied like a poll result, but only when it is the next position (or a merged catch-up) */
  function onStream(m) {
    if (destroyed || !synced || typeof m.d !== 'string' || !Number.isSafeInteger(m.n)) return;
    if (m.n <= seq) return;                        // already have it (the stream resumed, or our own poll got there first)
    if (!m.m && m.n !== seq + 1) { pull(); return; }   // a gap: never skip, ask the server for everything after what we have
    let u; try { u = unb64(m.d); } catch { return; }
    remoteChanged = false; onBeforeRemote?.();
    try { Y.applyUpdate(shadow, u, 'remote'); Y.applyUpdate(doc, u, 'remote'); } catch { pull(); return; }
    seq = m.n; lastBy = m.by || null;
    if (remoteChanged) onRemote?.(lastBy);
  }

  async function push() {
    clearTimeout(timer); timer = 0; lastPush = Date.now();
    if (destroyed || blocked) return;
    if (pushing) { again = true; return; }
    if (!synced && !(await pull())) return;   // never send before we know what the server has
    pushing = true;
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        if (!hasPending()) { set('saved'); return; }
        const diff = pending();
        set('saving');
        if (uploadAssets) {
          try { await uploadAssets(forceUpload); forceUpload = false; }
          catch (e) {
            if (e?.status >= 500) { trouble(`HTTP ${e.status} while uploading an image`); return; }
            if (e?.status === 429) { trouble('HTTP 429 (too many requests)'); return; }
            if (e?.status >= 400 && e.status !== 401 && e.status !== 404) { blocked = e.message || `Rejected (${e.status})`; set('error', blocked); return; }
            if (e?.status === 401 || e?.status === 404) { gone(e.status); return; }
            set('offline'); return;   // no status: the request never got an answer
          }
        }
        let r;
        try { r = await api('updates', { method: 'POST', body: diff }); } catch { set('offline'); return; }
        if (r.ok) { Y.applyUpdate(shadow, diff, 'remote'); backoff = 0; clearTimeout(retryT); retryT = 0; continue; }   // loop: anything typed while it was in flight goes next
        const msg = (await r.json().catch(() => ({}))).error || '';
        if (r.status === 409 && msg === 'asset missing') { forceUpload = true; await new Promise((res) => setTimeout(res, 400)); continue; }   // the image upload is still on its way (or the server's copy was cleaned up: send it again)
        if (r.status === 409 || r.status === 429) { await pull(); await new Promise((res) => setTimeout(res, 300 + attempt * 400)); continue; }   // somebody else wrote in between: re-read, then send again
        if (r.status === 404 || r.status === 401) { gone(r.status); return; }
        if (r.status >= 500) { trouble(`HTTP ${r.status}`); return; }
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
    if (state === 'offline' || state === 'saving' || (state === 'trouble' && !hasPending())) { if (!hasPending() && synced) set('saved'); }
    return seq !== before || hadPending;
  }
  function schedule() {
    clearTimeout(pollT);
    if (!started || destroyed || document.hidden) return;   // not before the first pull; a hidden tab asks nothing; onVisible starts it again
    pollT = setTimeout(async () => { const changed = await tick(); delay = nextDelay(delay, changed); schedule(); }, live?.state() === 'live' ? LIVE_POLL : delay);   // the stream tells us; the poll is only a safety net while it is up
  }
  /* the server closed our stream because access changed: find out which way (removed, or only demoted to viewer) */
  async function kicked(why) {
    if (destroyed || state === 'gone') return;
    if (why === 'session') { gone(401); return; }   // signed out (or the session ran out): the copy in this browser stays, as with any 401
    let r; try { r = await api(''); } catch { return; }
    if (r.ok) { const j = await r.json().catch(() => ({})); if (j.role === 'owner' || j.role === 'edit') return; }   // still allowed: a hiccup, the stream reconnects
    try { idb.clearData().catch(() => {}); } catch {}
    set('gone', r.ok ? 'view' : 403);   // removed (404), or the account can no longer even sign in (401): either way the access is gone and nothing stays readable here
  }
  const onVisible = () => { if (document.hidden) clearTimeout(pollT); else { delay = POLL.min; tick().finally(schedule); } };
  const onOnline = () => { blocked = blocked && state === 'error' ? blocked : ''; push(); wake(); tick(); };
  const onOffline = () => set('offline');
  const onFocus = () => { if (!destroyed && !blocked && (state === 'trouble' || state === 'offline')) { backoff = 0; push(); } };   // back in the tab: try again now
  document.addEventListener('visibilitychange', onVisible); addEventListener('online', onOnline); addEventListener('offline', onOffline); addEventListener('focus', onFocus);

  const ready = (async () => {
    await idb.whenSynced;
    const ok = await pull();
    if (ok) { if (hasPending()) push(); else set('saved'); } else if (state !== 'gone') set('offline');
    started = state !== 'gone'; schedule();
    if (ok && started && !destroyed) live = openLive(id, { seq: () => seq, onUpdate: onStream, onPeers, onState: (c) => { onConn?.(c); if (c !== 'live') { delay = POLL.min; schedule(); } else tick(); }, onBye: kicked });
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
    live: () => live, undo: um,
    conn: () => live?.state() || 'off',
    destroy() { destroyed = true; try { live?.close(); } catch {} try { um.destroy(); } catch {} clearTimeout(timer); clearTimeout(pollT); clearTimeout(retryT); removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onVisible); removeEventListener('online', onOnline); removeEventListener('offline', onOffline); try { idb.destroy(); } catch {} },
    clearLocal: () => idb.clearData(),
    isFresh: () => fresh,
  };
}

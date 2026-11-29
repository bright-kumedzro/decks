/* The editor's live connection: one WebSocket per open account deck (owners and editors only; the server refuses everyone else).
   It carries committed updates from other people to this tab (sync.js applies them), and presence both ways. Document changes still
   go out over the ordinary POST (validated and committed by the server), so the stream can never write.

   Resilience: the server closes each socket before the platform's function time limit (close code 4001) and this reconnects at once,
   resuming from the last position it applied (`since`), so nothing is missed or applied twice. Any other loss reconnects with a
   growing delay (1 s, 2 s, 4 s ... 30 s, jittered). Where a socket cannot be opened at all (a proxy that blocks it, a server without
   the listener) the state stays 'off' and sync.js keeps polling as before: the stream is an addition, never a requirement.
   A tab that stays hidden for a minute lets go of its socket and takes it up again when it is shown. A tab left open and untouched
   (no key, pointer or edit) for ~12 minutes does the same: polling carries on, and the next input reconnects at once.

   State: 'off' (no stream, polling), 'connecting', 'live', 'reconnecting' (was live, lost it).
   openLive(id, { seq(), onUpdate(msg), onState(s), onPeers(list), onBye(why), idleMs?, now? }) -> { state(), set(patch), peers(), me(), close(), kill() } */
const BACKOFF = [1000, 2000, 4000, 8000, 15000, 30000];
const PRESENCE_MS = 60, BEAT_MS = 4000, HIDDEN_CLOSE_MS = 60_000, IDLE_MS = 12 * 60_000;

export function openLive(id, { seq, onUpdate, onState, onPeers, onBye, url, idleMs = IDLE_MS, now = Date.now } = {}) {
  let byeWhy = '', myC = '', ws = null, state = 'off', tries = 0, timer = 0, closed = false, wasLive = false, me = null, helloAt = 0;
  const peers = new Map();            // connection id -> peer (the server composed every field)
  let mine = { s: null, f: null, x: null, y: null }, sentKey = '', sendT = 0, lastSend = 0, beatT = 0, hiddenT = 0;
  let lastInput = now(), idle = false, idleT = 0;
  const set = (s) => { if (state !== s) { state = s; onState?.(s); } };
  const list = () => [...peers.values()].filter((p) => p.c !== myC);   // everyone but this very connection (your own other window is included: the editor shows it as "You")
  const emit = () => onPeers?.(list());

  const wsUrl = () => url?.(since()) || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws?deck=${encodeURIComponent(id)}&since=${since()}`;
  const since = () => Math.max(0, Math.floor(seq?.() || 0));

  function connect() {
    clearTimeout(timer);
    if (closed || ws || idle || document.hidden && hiddenSince()) return;
    if (typeof WebSocket === 'undefined') return;
    set(wasLive ? 'reconnecting' : 'connecting');
    let s;
    try { s = new WebSocket(wsUrl()); } catch { return retry(); }
    ws = s; helloAt = 0;
    s.onmessage = (e) => { if (ws === s) message(e.data); };
    s.onclose = (e) => {
      if (ws !== s) return;
      ws = null; clearInterval(beatT); peers.clear(); sentKey = ''; emit();
      if (closed) return;
      if (e.code === 4003) { set('off'); return onBye?.(byeWhy || (e.reason === 'session' ? 'session' : 'access')); }
      if (e.code === 4001 && helloAt) { tries = 0; return setTimeout(connect, 50 + Math.random() * 200); }   // the planned refresh: straight back, resuming
      if (!helloAt) tries++; else tries = 1;
      retry();
    };
    s.onerror = () => {};
  }
  function retry() {
    if (closed) return;
    set(wasLive ? 'reconnecting' : tries >= 3 ? 'off' : 'connecting');
    const d = tries >= 3 && !wasLive ? 60_000 : BACKOFF[Math.min(tries, BACKOFF.length) - 1] || 1000;   // an endpoint that never worked is tried once a minute
    clearTimeout(timer); timer = setTimeout(connect, d * (0.8 + Math.random() * 0.4));
  }
  const hiddenSince = () => hiddenAt && Date.now() - hiddenAt > HIDDEN_CLOSE_MS;
  let hiddenAt = 0;

  function message(raw) {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hello') {
      me = m.me || null; myC = typeof m.c === 'string' ? m.c : ''; helloAt = Date.now(); tries = 0; wasLive = true; peers.clear();
      for (const p of m.peers || []) if (p && p.c) peers.set(p.c, p);
      set('live'); emit();
      clearInterval(beatT); beatT = setInterval(() => { sentKey = ''; flush(); }, BEAT_MS);   // the server also expires us after ~15 s of silence
      sentKey = ''; flush(true);
    } else if (m.t === 'u') onUpdate?.(m);
    else if (m.t === 'p' && Array.isArray(m.peers)) { for (const p of m.peers) if (p && p.c) { const o = peers.get(p.c); peers.set(p.c, { ...p, moved: p.x != null && (!o || o.x !== p.x || o.y !== p.y || o.s !== p.s) ? Date.now() : o?.moved || 0, at: Date.now() }); } emit(); }   // 'moved' only changes when the pointer does: the server's heartbeat repeats the position
    else if (m.t === 'x' && m.c) { if (peers.delete(m.c)) emit(); }
    else if (m.t === 'bye') byeWhy = m.why === 'session' ? 'session' : 'access';   // the close that follows carries it to onBye
  }

  /* what we tell others: the slide we are on, the field we are in, the pointer. At most ~16 per second, never while hidden. */
  function flush(now) {
    clearTimeout(sendT); sendT = 0;
    if (!ws || ws.readyState !== 1 || document.hidden) return;
    const key = `${mine.s}|${mine.f}|${mine.x}|${mine.y}`;
    if (key === sentKey) return;
    const wait = lastSend + PRESENCE_MS - Date.now();
    if (wait > 0 && !now) { sendT = setTimeout(flush, wait); return; }
    sentKey = key; lastSend = Date.now();
    try { ws.send(JSON.stringify({ t: 'p', ...mine })); } catch {}
  }
  const onVis = () => {
    if (document.hidden) { hiddenAt = Date.now(); mine = { ...mine, x: null, y: null }; sentKey = ''; try { if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'p', ...mine })); } catch {} clearTimeout(hiddenT); hiddenT = setTimeout(() => { if (document.hidden && ws) { const s = ws; ws = null; set('off'); try { s.close(1000); } catch {} peers.clear(); } }, HIDDEN_CLOSE_MS); }
    else { hiddenAt = 0; clearTimeout(hiddenT); if (!ws) { tries = 0; connect(); } else { sentKey = ''; flush(true); } }
  };
  document.addEventListener('visibilitychange', onVis);
  /* an open but untouched tab gives its socket (and the server instance behind it) back; the poll carries on; any input brings it back */
  const touch = () => {
    lastInput = now();
    if (idle && !closed) { idle = false; tries = 0; connect(); }
  };
  const INPUTS = ['keydown', 'pointerdown', 'pointermove', 'input', 'wheel', 'touchstart'];
  for (const t of INPUTS) document.addEventListener(t, touch, { passive: true, capture: true });
  const checkIdle = () => {
    if (closed) return;
    if (ws && !idle && now() - lastInput >= idleMs) {
      idle = true; const s = ws; ws = null; clearInterval(beatT); peers.clear(); emit(); set('off'); try { s.close(1000); } catch {}
    }
    idleT = setTimeout(checkIdle, Math.min(30_000, Math.max(20, idleMs / 4)));
  };
  idleT = setTimeout(checkIdle, Math.min(30_000, Math.max(20, idleMs / 4)));
  const onOnline = () => { if (!ws && !closed) { tries = 0; connect(); } };
  addEventListener('online', onOnline);

  connect();
  return {
    state: () => state, peers: list, me: () => me,
    set(patch) { mine = { ...mine, ...patch }; flush(); },   // not input: it also fires when a remote edit moves the current slide
    /* tests and diagnostics: drop the socket as a network failure would */
    kill() { try { ws?.close(); } catch {} },
    idle: () => idle,
    close() { closed = true; clearTimeout(timer); clearTimeout(sendT); clearTimeout(hiddenT); clearTimeout(idleT); clearInterval(beatT); for (const t of INPUTS) document.removeEventListener(t, touch, { capture: true }); document.removeEventListener('visibilitychange', onVis); removeEventListener('online', onOnline); const s = ws; ws = null; try { s?.close(1000); } catch {} peers.clear(); set('off'); },
  };
}

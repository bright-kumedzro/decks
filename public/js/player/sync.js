/* Presenter view sync over BroadcastChannel (same browser, same origin). The window that shows the deck owns the state and
   broadcasts it; the presenter window displays it and sends commands back. Messages come from another page, so they are
   checked for shape and deck id, and only ever used as numbers, booleans and a fixed list of command names.
   Nothing received is rendered as HTML or evaluated. */
const name = (key) => 'decks:' + key;
const CMDS = ['next', 'prev', 'first', 'last', 'goto', 'blank'];
const int = (v) => Number.isInteger(v) && v >= 0 && v < 10000;

function readState(m, key) {
  if (!m || typeof m !== 'object' || m.t !== 'state' || m.deck !== key) return null;
  if (![m.i, m.s, m.n, m.max].every(int) || typeof m.blank !== 'boolean') return null;
  return { i: m.i, s: m.s, n: m.n, max: m.max, blank: m.blank };
}
function readCmd(m, key) {
  if (!m || typeof m !== 'object' || m.t !== 'cmd' || m.deck !== key || !CMDS.includes(m.name)) return null;
  if (m.name === 'goto') return int(m.arg) ? { name: 'goto', arg: m.arg } : null;
  if (m.name === 'blank') return { name: 'blank', arg: typeof m.arg === 'boolean' ? m.arg : undefined };
  return { name: m.name };
}

export { readState as __readState, readCmd as __readCmd };

/* In the presenting window: returns { post(state), close() }. */
export function stageSync(key, player, onBye) {
  const ch = new BroadcastChannel(name(key));
  ch.onmessage = (e) => {
    const m = e.data;
    if (m && m.t === 'bye' && m.deck === key) { onBye?.(); return; }
    if (m && m.t === 'hello' && m.deck === key) { const s = player.state(); if (s) ch.postMessage({ t: 'state', deck: key, ...s }); return; }
    const c = readCmd(m, key); if (c) player.cmd(c.name, c.arg);
  };
  return { post: (st) => ch.postMessage({ t: 'state', deck: key, ...st }), close: () => ch.close() };
}

/* In the presenter window. */
export function remoteSync(key, onState) {
  const ch = new BroadcastChannel(name(key));
  ch.onmessage = (e) => { const s = readState(e.data, key); if (s) onState(s); };
  return { cmd: (n, arg) => ch.postMessage({ t: 'cmd', deck: key, name: n, arg }), hello: () => ch.postMessage({ t: 'hello', deck: key }), bye: () => ch.postMessage({ t: 'bye', deck: key }), close: () => ch.close() };
}

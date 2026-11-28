/* Fan-out between serverless instances: a tiny publish/subscribe over Postgres LISTEN/NOTIFY.

   Why Postgres: the project has no Redis. Neon supports LISTEN/NOTIFY on the DIRECT (unpooled) connection only (a pooled,
   PgBouncer connection cannot hold LISTEN), so the listener uses DATABASE_URL_UNPOOLED. Publishing needs no special connection:
   `SELECT pg_notify(channel, payload)` goes through the ordinary pooled HTTP driver (lib/db.js).

   What travels: only small control messages (a deck's new head position, an access change, presence as ids and positions: no names or addresses). Never document content,
   speaker notes or anything a client typed as a name. A payload is at most ~8 KB (Postgres' limit) and is never stored.

   One LISTEN connection per instance, opened when the first subscription arrives and closed (after a short grace) when the last one
   leaves, so Neon's free compute can sleep when nobody is editing. One channel per deck ("decks_<id>"; ids are validated
   16-character base64url, quoted in LISTEN).

   Interface (so tests can use the in-memory implementation; PGlite has no connection that can LISTEN across callers):
     subscribe(channel, onMessage(string), onReset()) -> Promise<unsubscribe>   resolves once the subscription is ACTIVE, so the caller can
                                           read the database afterwards and miss nothing. onReset() runs when the listener connection was
                                           lost and re-established (messages may have been missed: re-read from the database).
     publish(channel, string)           -> Promise<void>   delivers to this instance's subscribers at once and NOTIFYs the others
     close()                             stops everything */
import { randomBytes } from 'node:crypto';

export const NOTIFY_MAX = 7000;   // bytes; Postgres allows 8000
export const channelOf = (deckId) => `decks_${deckId}`;
const CHANNEL = /^decks_[A-Za-z0-9_-]{16}$/;
export const INSTANCE = randomBytes(4).toString('hex');   // 8 hex characters: tells an instance its own NOTIFYs apart

export function createMemoryPubsub() {
  const subs = new Map();
  const dispatch = (ch, msg) => { for (const s of [...(subs.get(ch) || [])]) { try { s.fn(msg); } catch (e) { console.error('pubsub handler error', e?.message); } } };
  return {
    kind: 'memory',
    async subscribe(ch, fn, onReset) {
      const s = { fn, onReset }; if (!subs.has(ch)) subs.set(ch, new Set()); subs.get(ch).add(s);
      return () => { const set = subs.get(ch); set?.delete(s); if (set && !set.size) subs.delete(ch); };
    },
    async publish(ch, msg) { setImmediate(() => dispatch(ch, msg)); },   // async like the real thing, so callers never rely on re-entrancy
    channels: () => subs.size,
    close() { subs.clear(); },
  };
}

/* Postgres LISTEN/NOTIFY. `connect()` returns a connected pg-style client ({ query, on, end }); `notify(channel, payload)` sends. */
export function createPgPubsub({ connect, notify, idleMs = 15_000, keepaliveMs = 30_000, backoff = [500, 1000, 2000, 5000, 15000] }) {
  const subs = new Map();   // channel -> Set<{ fn, onReset }>
  let client = null, ready = null, chain = Promise.resolve(), idleT = 0, keepT = 0, retryT = 0, tries = 0, closed = false;
  const serial = (f) => { const p = chain.then(f, f); chain = p.catch(() => {}); return p; };   // LISTEN/UNLISTEN/connect one at a time, in order
  const listening = new Set();
  const dispatch = (ch, raw) => {
    if (typeof raw !== 'string' || raw.length < 9 || raw[8] !== ':') return;
    if (raw.startsWith(INSTANCE)) return;   // our own: already delivered locally by publish()
    for (const s of [...(subs.get(ch) || [])]) { try { s.fn(raw.slice(9)); } catch (e) { console.error('pubsub handler error', e?.message); } }
  };
  const drop = (why) => {
    const c = client; client = null; ready = null; listening.clear(); clearInterval(keepT);
    try { c?.end?.(); } catch {}
    if (closed || !subs.size) return;
    clearTimeout(retryT); retryT = setTimeout(reconnect, backoff[Math.min(tries++, backoff.length - 1)]);
    if (why) console.error('pubsub listener lost:', why);
  };
  async function open() {
    if (client) return client;
    ready ??= (async () => {
      const c = await connect();
      c.on('notification', (m) => dispatch(m.channel, m.payload));
      c.on('error', (e) => { if (client === c) drop(e?.message || 'error'); });
      c.on('end', () => { if (client === c) drop('end'); });
      client = c; tries = 0;
      clearInterval(keepT); keepT = setInterval(() => { c.query('SELECT 1').catch((e) => { if (client === c) drop(e?.message || 'keepalive'); }); }, keepaliveMs); keepT.unref?.();
      return c;
    })().catch((e) => { ready = null; throw e; });
    return ready;
  }
  async function listen(ch) {
    if (listening.has(ch)) return;
    const c = await open();
    if (!CHANNEL.test(ch)) throw new Error('bad channel');
    await c.query(`LISTEN "${ch}"`);
    listening.add(ch);
  }
  async function reconnect() {
    if (closed || !subs.size) return;
    try {
      await serial(async () => { for (const ch of subs.keys()) await listen(ch); });
      for (const set of subs.values()) for (const s of [...set]) { try { s.onReset?.(); } catch {} }   // anything published meanwhile was missed: re-read
    } catch (e) { drop(e?.message || 'reconnect'); }
  }
  return {
    kind: 'pg',
    async subscribe(ch, fn, onReset) {
      clearTimeout(idleT);
      const s = { fn, onReset }; if (!subs.has(ch)) subs.set(ch, new Set()); subs.get(ch).add(s);
      try { await serial(() => listen(ch)); }
      catch (e) { subs.get(ch)?.delete(s); if (!subs.get(ch)?.size) subs.delete(ch); throw e; }
      return () => {
        const set = subs.get(ch); set?.delete(s);
        if (set && !set.size) { subs.delete(ch); serial(async () => { if (listening.delete(ch) && client) await client.query(`UNLISTEN "${ch}"`); }).catch(() => {}); }
        if (!subs.size) { clearTimeout(idleT); idleT = setTimeout(() => { if (!subs.size) drop(''); }, idleMs); idleT.unref?.(); }   // nobody left: let the database sleep
      };
    },
    async publish(ch, msg) {
      for (const s of [...(subs.get(ch) || [])]) { try { s.fn(msg); } catch (e) { console.error('pubsub handler error', e?.message); } }
      const payload = `${INSTANCE}:${msg}`;
      if (Buffer.byteLength(payload) > NOTIFY_MAX) { console.error('pubsub: payload over the NOTIFY limit not sent', Buffer.byteLength(payload), ch); return; }   // never a document: a control message that big is a bug (callers split presence), drop it loudly
      await notify(ch, payload);
    },
    channels: () => subs.size,
    connected: () => !!client,
    close() { closed = true; clearTimeout(idleT); clearTimeout(retryT); drop(''); subs.clear(); },
  };
}

/* the real thing: Neon over WebSocket (the serverless driver's pg-compatible Client; no extra dependency), listener on the direct host */
export const listenUrl = () => process.env.DATABASE_URL_UNPOOLED || process.env.POSTGRES_URL_NON_POOLING || '';
async function neonClient() {
  const url = listenUrl(); if (!url) throw Object.assign(new Error('no unpooled database url'), { code: 'NO_LISTEN' });
  const [{ Client, neonConfig }, { default: ws }] = await Promise.all([import('@neondatabase/serverless'), import('ws')]);
  neonConfig.webSocketConstructor = ws;
  const c = new Client({ connectionString: url });
  c.on('error', () => {});   // handled by the pubsub's own listener once attached; never let it crash the process
  await c.connect();
  return c;
}

let current = null;
export function __setPubsub(p) { try { current?.close?.(); } catch {} current = p; }
/* null when streaming is not available (no unpooled URL): callers then answer "no stream" and clients keep polling */
export async function getPubsub() {
  if (current) return current;
  if (!listenUrl()) return null;
  const { db } = await import('./db.js');
  current = createPgPubsub({ connect: neonClient, notify: async (ch, payload) => { const q = await db(); await q`SELECT pg_notify(${ch}, ${payload})`; } });
  return current;
}
/* publish without ever failing the caller (a stream that cannot be told is only slower: the poll still finds the change) */
export async function tell(deckId, message) {
  try { const p = await getPubsub(); if (p) await p.publish(channelOf(deckId), typeof message === 'string' ? message : JSON.stringify(message)); }
  catch (e) { console.error('pubsub publish error', e?.code || e?.message); }
}

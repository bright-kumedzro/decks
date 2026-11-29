/* Live co-editing: the server side of the editor's WebSocket (api/ws.js), for owners and editors only.

   What a connection carries
     server -> client  hello { c, me, peers }          who you are (from the database, never from the client) and who is here
                       u { n, d, by?, m? }             a committed Yjs update (d: base64), n = its position in the deck's log; m = a merged
                                                       catch-up covering everything up to n
                       p { peers }  x { c }            presence of others / one leaving
     client -> server  p { s, f, x, y }                the slide id you are on, the field you are in, your pointer (0..1)

   Documents are never accepted here: edits still go through POST /api/decks/:id/updates (validated against the merged document and
   compare-and-appended, lib/decks.js). A row is broadcast only after it is committed, and what is broadcast is read back from the
   database by position, so a stream can neither invent nor reorder history: every connection tracks `sent` (the last position it has
   been given) and is only ever sent rows after it. A client that reconnects says where it was (`since`) and gets exactly the rest.

   Presence is ephemeral (never stored) and its content is composed here: names, initials and colours come from the account the
   session belongs to (its chosen name, else a guess from the address: public/js/doc/people.js). A rename reaches live sessions within a
   minute at most (stream re-check ~25 s, remote name cache 60 s), usually at once (the rename tells each deck the account has a stream on). Clients may only say: a slide id that exists, one of a fixed set of field names, and a
   pointer position clamped to 0..1. Everything else is dropped; size and rate are capped per connection.

   Across instances the hub subscribes to the deck's channel (lib/pubsub.js): `u` and `a` (access changed) are tiny notifications to
   read the database again, `p`/`x`/`h` carry presence. A hub ignores its own presence messages (it delivers those locally). */
import { randomBytes } from 'node:crypto';
import { Y, ROOT } from '../public/js/doc/ydeck.js';
import { personOf } from '../public/js/doc/people.js';
import { db } from './db.js';
import { hmac } from './http.js';
import { currentUser, sessionAlive } from './auth.js';
import * as D from './decks.js';
import { channelOf } from './pubsub.js';

export const CAPS = {
  perUser: 8, perIp: 40,              // live streams across all instances (rows in stream_conns, which expire when an instance dies)
  instance: 150, feeds: 30,           // per instance: the platform allows ~1,024 file descriptors for everything
  reauthMs: 25_000, rowTtlS: 75,      // every stream re-checks session and role about this often (the brief: <= 30 s)
  lifeMs: 255_000,                    // closed with 4001 before the function's 300 s limit; the client reconnects at once and resumes
  rate: { burst: 40, perSec: 25 }, strikes: 60, msgBytes: 1024, maxBuffered: 4 * 1024 * 1024,
  flushMs: 100, nameTtlMs: 60_000, beatMs: 5000, peerTtlMs: 25_000, ring: 100,
  ringBytes: 3 * 1024 * 1024,         // the recent-rows ring of a feed is bounded by bytes (oldest out first), not only by count
  heapMax: Number(process.env.DECKS_HEAP_MAX) || 700 * 1024 * 1024,   // above this heap size a NEW feed is refused (that client keeps polling)
  remoteMs: 333, announceMs: 8000, beaconMs: 10_000, otherTtlMs: 30_000,   // cross-instance presence: <= 3/s per deck, unchanged state every ~10 s
};
export const FIELD = /^(?:title|lines|notes|dtitle|step(?:[0-9]|1[0-9]|2[0-3]))$/;
const SLIDE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const b64 = (u) => Buffer.from(u).toString('base64');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000 : null);

/* the page a person is on, as the others see it: composed from server-side facts only */
export const peerOf = (c) => ({ c: c.id, k: c.key, name: c.who.name, email: c.who.email, initial: c.who.initial, color: c.who.color, s: c.p.s, f: c.p.f, x: c.p.x, y: c.p.y });

/* What a client may say about itself. Anything else is dropped (returns null). `slides` is the set of slide ids the deck really has. */
export function cleanPresence(m, slides) {
  if (!m || typeof m !== 'object' || m.t !== 'p') return null;
  const s = typeof m.s === 'string' && SLIDE_ID.test(m.s) && slides.has(m.s) ? m.s : null;
  const f = typeof m.f === 'string' && FIELD.test(m.f) && (s || m.f === 'dtitle') ? m.f : null;   // a field of a slide needs a real slide
  const x = num(m.x), y = num(m.y), at = x != null && y != null && !!s;
  return { s, f, x: at ? x : null, y: at ? y : null };
}

export function createHub({ getPubsub, onEvent } = {}) {
  const id = randomBytes(4).toString('hex');
  const feeds = new Map();
  let total = 0, closed = false;
  const stats = { sent: 0, rows: 0, fetches: 0, rechecks: 0 };

  class Feed {
    constructor(deckId) {
      this.id = deckId; this.conns = new Set(); this.remote = new Map(); this.head = 0; this.ring = []; this.ringBytes = 0; this.mirror = null; this.ids = null;
      this.dirty = new Set(); this.rpend = new Set(); this.names = new Map(); this.others = new Map(); this.chain = Promise.resolve(); this.pchain = Promise.resolve();
      this.dead = false; this.lastRemote = 0; this.lastBeacon = 0;
      this.ready = this.start(); this.ready.catch(() => {});
    }
    async start() {
      try {
        const ps = await getPubsub(); if (!ps) throw Object.assign(new Error('no pubsub'), { code: 'NO_LISTEN' });
        if (this.dead) return;
        this.ps = ps;
        const unsub = await ps.subscribe(channelOf(this.id), (m) => this.onMsg(m), () => { this.pull(); this.recheckAll(); this.tell({ t: 'h' }); });   // subscribe first, read second: nothing committed in between is missed
        this.unsub = unsub;
        if (this.dead) return this.release();   // the last connection left while the LISTEN was being set up: nobody owns this feed any more
        const st = await D.loadState(this.id);
        if (this.dead) { try { st.doc.destroy(); } catch {} return this.release(); }
        this.mirror = st.doc; this.head = st.head; this.ids = null;
        this.beat = setInterval(() => this.heartbeat(), CAPS.beatMs); this.beat.unref?.();
      } catch (e) { this.release(); throw e; }
    }
    release() {
      const u = this.unsub; this.unsub = null;
      try { u?.(); } catch {}
      try { this.mirror?.destroy(); } catch {}
      this.mirror = null; this.ring = []; this.ringBytes = 0;
    }
    tell(obj) { return this.ps?.publish(channelOf(this.id), JSON.stringify({ ...obj, o: id })).catch((e) => console.error('collab publish error', e?.message)); }
    /* ---- the document log ---- */
    pull() {   // one at a time; reads rows after `head`, keeps them for the connections, mirrors them for validation
      return (this.chain = this.chain.then(async () => {
        if (closed || this.dead || !this.mirror) return;   // before the first read the attach path does the catching up
        stats.fetches++;
        const r = await D.rowsSince(this.id, this.head);
        if (this.dead || !this.mirror || !r.items.length) return;
        for (const it of r.items) { try { Y.applyUpdate(this.mirror, it.d); } catch {} }
        this.ids = null;
        const from = this.head;
        for (const it of r.items) {
          it.from = it.merged ? from : it.n - 1;
          if (it.merged) continue;   // a merged catch-up can be large and only a connection far behind needs it: that one reads the database
          this.ring.push(it); this.ringBytes += it.d.length;
        }
        while (this.ring.length && (this.ring.length > CAPS.ring || this.ringBytes > CAPS.ringBytes)) this.ringBytes -= this.ring.shift().d.length;   // bounded by bytes, oldest first
        this.head = r.seq;
        await Promise.all([...this.conns].map((c) => c.flush()));
      }).catch((e) => console.error('collab pull error', e?.code || e?.message)));
    }
    slideIds() {
      if (this.ids) return this.ids;
      const out = new Set(); const sl = this.mirror?.getMap(ROOT).get('slides');
      if (sl instanceof Y.Array) for (const m of sl.toArray()) { const v = m instanceof Y.Map ? m.get('id') : null; if (typeof v === 'string') out.add(v); }
      return (this.ids = out);
    }
    /* who a user is, as the others see them (cached for CAPS.nameTtlMs, never stored). Keyed by account id, which only travels between our own instances.
       A renamed account shows its new name here within the TTL, and at once when the rename tells the deck's channel (onMsg 'a' clears the cache). */
    async nameOf(userId) {
      if (!userId || typeof userId !== 'string') return null;
      const hit = this.names.get(userId);
      if (hit && Date.now() - hit.at < CAPS.nameTtlMs) return hit.p;
      let p = null;
      try {
        const q = await db(); const [u] = await q`SELECT email, name FROM users WHERE id = ${userId}`;
        if (u) { const w = personOf(u.email, u.name); p = { k: keyOf(userId), name: w.name, email: u.email, initial: w.initial, color: w.color }; }
      } catch { return null; }   // a hiccup is not cached
      if (this.names.size > 500) this.names.clear();
      this.names.set(userId, { p, at: Date.now() }); return p;
    }
    /* ---- messages from the channel ---- */
    onMsg(raw) {
      if (this.dead) return;
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'u') return void this.pull();
      if (m.t === 'a') { this.names.clear(); return void this.recheckAll(); }   // access or a name changed: names are read again, every stream re-checks
      if (typeof m.o !== 'string' || m.o === id || !/^[0-9a-f]{8}$/.test(m.o)) return;   // our own presence is already delivered locally
      const fresh = !this.others.has(m.o); this.others.set(m.o, Date.now());   // another instance is on this channel: presence is worth publishing
      if (m.t === 'i') { if (fresh) this.announce(); }
      else if (m.t === 'h') this.announce();
      else if (m.t === 'p' && Array.isArray(m.peers)) { this.pchain = this.pchain.then(() => this.takePeers(m)).catch(() => {}); if (fresh) this.announce(); }
      else if (m.t === 'x' && typeof m.c === 'string' && m.c.length <= 32) this.pchain = this.pchain.then(() => { if (this.remote.delete(m.c)) this.fanout({ t: 'x', c: m.c }); });
    }
    /* presence from another instance carries only ids and positions: names, addresses and colours are composed here, and every field is checked again */
    async takePeers(m) {
      const out = [];
      for (const p of m.peers.slice(0, 50)) {
        if (this.dead) return;
        if (!p || typeof p.c !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(p.c) || typeof p.u !== 'string' || p.u.length > 40) continue;
        if (!this.remote.has(p.c) && this.remote.size >= 400) continue;
        const who = await this.nameOf(p.u); if (!who) continue;
        const cl = cleanPresence({ t: 'p', s: p.s, f: p.f, x: p.x, y: p.y }, this.slideIds()); if (!cl) continue;
        const peer = { c: p.c, k: who.k, name: who.name, email: who.email, initial: who.initial, color: who.color, ...cl };
        this.remote.set(p.c, { peer, at: Date.now(), o: m.o }); out.push(peer);
      }
      if (out.length) this.fanout({ t: 'p', peers: out });
    }
    /* tell the other instances everything we have, now (somebody new arrived) */
    announce() { for (const c of this.conns) { c.rk = null; this.dirty.add(c); } this.scheduleFlush(true); }
    fanout(obj, except) { for (const c of this.conns) if (c !== except) c.send(obj); }
    /* ---- presence: coalesced, so a busy pointer is one message per tick per deck, however many people move ---- */
    markDirty(c) { this.dirty.add(c); this.scheduleFlush(); }
    scheduleFlush(now) { if (this.flushT && !now) return; clearTimeout(this.flushT); this.flushT = setTimeout(() => { this.flushT = 0; this.flushPresence(); }, now ? 0 : CAPS.flushMs); }
    flushPresence() {
      if (this.dead) return;
      const live = [...this.dirty].filter((c) => this.conns.has(c) && !c.dead); this.dirty.clear();
      if (!live.length) return;
      const peers = live.map(peerOf);
      for (const c of this.conns) c.send({ t: 'p', peers: peers.filter((p) => p.c !== c.id) });
      for (const c of live) this.rpend.add(c);
      this.flushRemote();
    }
    /* Across instances (each message is a pooled database query): only while another instance is known to be listening, at most
       CAPS.remoteMs apart, and an unchanged position is repeated only every CAPS.announceMs. Payloads carry ids and positions only. */
    flushRemote() {
      if (this.dead || !this.rpend.size) return;
      if (!this.others.size) { this.rpend.clear(); return; }
      const wait = this.lastRemote + CAPS.remoteMs - Date.now();
      if (wait > 0) { if (!this.remoteT) this.remoteT = setTimeout(() => { this.remoteT = 0; this.flushRemote(); }, wait); return; }
      const now = Date.now(), out = [];
      for (const c of this.rpend) {
        if (!this.conns.has(c) || c.dead) continue;
        const key = `${c.p.s}|${c.p.f}|${c.p.x}|${c.p.y}`;
        if (c.rk === key && now - c.rat < CAPS.announceMs) continue;
        c.rk = key; c.rat = now; out.push({ c: c.id, u: c.user.id, s: c.p.s, f: c.p.f, x: c.p.x, y: c.p.y });
      }
      this.rpend.clear();
      if (!out.length) return;
      this.lastRemote = now;
      for (let i = 0; i < out.length; i += 20) this.tell({ t: 'p', peers: out.slice(i, i + 20) });   // several small messages, never one too big for NOTIFY
    }
    heartbeat() {
      const now = Date.now();
      if (now - this.lastBeacon >= CAPS.beaconMs) {
        this.lastBeacon = now;
        this.tell({ t: 'i' });   // "an instance is here": how instances find each other when nobody is moving
        for (const c of this.conns) this.rpend.add(c);
        this.flushRemote();
      }
      for (const [o, at] of this.others) if (now - at > CAPS.otherTtlMs) this.others.delete(o);
      const old = now - CAPS.peerTtlMs;
      for (const [k, v] of this.remote) if (v.at < old) { this.remote.delete(k); this.fanout({ t: 'x', c: k }); }
    }
    peers(except) { return [...this.conns].filter((c) => c !== except && !c.dead).map(peerOf).concat([...this.remote.values()].map((v) => v.peer)); }
    /* ---- access ---- */
    recheckAll() { for (const c of [...this.conns]) c.recheck(); }
    add(c) { this.conns.add(c); }
    remove(c) {
      if (!this.conns.delete(c)) return;
      this.dirty.delete(c); this.rpend.delete(c); this.fanout({ t: 'x', c: c.id }); if (this.others.size) this.tell({ t: 'x', c: c.id });
      if (!this.conns.size) this.destroy();
    }
    destroy() {
      this.dead = true;
      clearInterval(this.beat); clearTimeout(this.flushT); clearTimeout(this.remoteT);
      if (feeds.get(this.id) === this) feeds.delete(this.id);
      this.release();   // if start() is still waiting, it sees `dead` and lets go by itself
    }
  }
  const keyOf = (userId) => hmac(String(userId), 'peer').slice(0, 12);

  class Conn {
    constructor(ws, { user, deck, cookie, since, ip }) {
      this.ws = ws; this.id = randomBytes(6).toString('base64url'); this.user = user; this.deckId = deck.id; this.cookie = cookie; this.sent = since; this.ip = ip;
      this.who = personOf(user.email, user.name); this.key = keyOf(user.id); this.p = { s: null, f: null, x: null, y: null };
      this.tokens = CAPS.rate.burst; this.at = Date.now(); this.strikes = 0; this.dead = false; this.chain = Promise.resolve(); this.rowId = null;
    }
    send(obj) {
      if (this.dead || this.ws.readyState !== 1) return;
      if (this.ws.bufferedAmount > CAPS.maxBuffered) return this.close(1013, 'slow');
      stats.sent++;
      this.ws.send(JSON.stringify(obj));
    }
    close(code = 1000, why = '') { if (this.dead) return; this.dead = true; clearInterval(this.re); clearTimeout(this.life); try { this.ws.close(code, why); } catch {} this.cleanup(); }
    cleanup() {
      if (this.cleaned) return; this.cleaned = true;
      clearInterval(this.re); clearTimeout(this.life); this.dead = true;
      const f = feeds.get(this.deckId); f?.remove(this); total--;
      if (this.rowId) db().then((q) => q`DELETE FROM stream_conns WHERE id = ${this.rowId}`).catch(() => {});
      onEvent?.('close', this);
    }
    /* send the rows after `sent`: from the feed's ring when it covers them, else read them from the database */
    flush() {
      return (this.chain = this.chain.then(async () => {
        const f = feeds.get(this.deckId); if (!f || this.dead) return;
        for (let guard = 0; guard < 400 && this.sent < f.head && !this.dead; guard++) {
          const it = f.ring.find((x) => x.from <= this.sent && this.sent < x.n);
          if (it) { await this.sendRow(f, it); continue; }
          const r = await D.rowsSince(f.id, this.sent);
          if (!r.items.length) { this.sent = Math.max(this.sent, r.seq); break; }
          for (const x of r.items) await this.sendRow(f, x);
        }
      }).catch((e) => console.error('collab flush error', e?.message)));
    }
    async sendRow(f, it) {
      const w = it.merged ? null : await f.nameOf(it.by), by = w && { k: w.k, name: w.name, initial: w.initial, color: w.color };
      stats.rows++;
      this.send({ t: 'u', n: it.n, d: b64(it.d), ...(it.merged ? { m: 1 } : {}), ...(by ? { by } : {}) });
      this.sent = it.n;
    }
    /* what the client sent: only a presence message is understood */
    onMessage(data, isBinary) {
      if (this.dead) return;
      const now = Date.now(); this.tokens = Math.min(CAPS.rate.burst, this.tokens + ((now - this.at) / 1000) * CAPS.rate.perSec); this.at = now;
      if (isBinary || data.length > CAPS.msgBytes) { if (++this.strikes > CAPS.strikes) this.close(1008, 'policy'); return; }
      if (this.tokens < 1) { if (++this.strikes > CAPS.strikes) this.close(1008, 'rate'); return; }
      this.tokens--;
      let m; try { m = JSON.parse(data.toString('utf8')); } catch { if (++this.strikes > CAPS.strikes) this.close(1008, 'policy'); return; }
      const f = feeds.get(this.deckId); if (!f) return;
      const p = cleanPresence(m, f.slideIds());
      if (!p) { if (m?.t !== 'ping' && ++this.strikes > CAPS.strikes) this.close(1008, 'policy'); return; }
      this.p = p; f.markDirty(this);
    }
    /* session and role from the database, every ~25 s and whenever access changes: a removed or downgraded editor is closed here */
    async recheck() {
      if (this.dead) return;
      if (this.checking) { this.again = true; return; }   // an access event during a check must not be lost: check again when this one ends
      this.checking = true;
      try {
        stats.rechecks++;
        const user = await currentUser({ headers: { cookie: this.cookie } });
        const deck = user ? await D.getDeck(this.deckId, user) : null;
        const role = user && deck ? D.access(deck, user) : null;
        if (!user || user.id !== this.user.id || !D.canWrite(role)) {
          const why = user || (await sessionAlive({ headers: { cookie: this.cookie } })) ? 'access' : 'session';   // 'session': signed out or expired; 'access': the account (or its role on this deck) lost access
          this.send({ t: 'bye', why }); return this.close(4003, why);
        }
        this.user = user;
        const who = personOf(user.email, user.name);   // a renamed account: the others see the new name from the next presence message
        if (who.name !== this.who.name || who.initial !== this.who.initial) { this.who = who; feeds.get(this.deckId)?.markDirty(this); }
        if (this.rowId) { const q = await db(); await q`UPDATE stream_conns SET expires_at = now() + ${CAPS.rowTtlS + ' seconds'}::interval WHERE id = ${this.rowId}`; }
      } catch (e) { console.error('collab recheck error', e?.code || e?.message); }   // a database hiccup is not a revocation: try again next time
      finally { this.checking = false; if (this.again && !this.dead) { this.again = false; this.recheck(); } }
    }
  }

  return {
    id, stats, feeds, total: () => total,
    /* called by api/ws.js once the upgrade is accepted and the caller is authorised for this deck */
    async attach(ws, { user, deck, cookie, since = 0, ip = '', rowId = null }) {
      if (closed || total >= CAPS.instance || (!feeds.has(deck.id) && (feeds.size >= CAPS.feeds || process.memoryUsage().heapUsed > CAPS.heapMax))) {
        try { ws.close(1013, 'busy'); } catch {}
        if (rowId) db().then((q) => q`DELETE FROM stream_conns WHERE id = ${rowId}`).catch(() => {});
        return null;
      }
      const c = new Conn(ws, { user, deck, cookie, since, ip }); c.rowId = rowId; total++;
      let feed = feeds.get(deck.id);
      if (!feed) { feed = new Feed(deck.id); feeds.set(deck.id, feed); }
      feed.add(c);
      ws.on('message', (d, bin) => c.onMessage(d, bin));
      ws.on('close', () => c.cleanup()); ws.on('error', () => c.cleanup());
      ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; });
      c.re = setInterval(() => { c.recheck(); if (ws.isAlive === false) { try { ws.terminate(); } catch {} return; } ws.isAlive = false; try { ws.ping(); } catch {} }, CAPS.reauthMs + Math.floor(Math.random() * 3000)); c.re.unref?.();
      c.life = setTimeout(() => c.close(4001, 'refresh'), CAPS.lifeMs - Math.floor(Math.random() * 20_000)); c.life.unref?.();
      try { await feed.ready; }
      catch (e) { c.close(1011, 'unavailable'); if (feeds.get(deck.id) === feed) { feeds.delete(deck.id); } return null; }
      if (c.dead) return null;
      await feed.pull();
      c.sent = Math.min(c.sent, feed.head);
      c.send({ t: 'hello', c: c.id, me: { k: c.key, name: c.who.name, email: c.who.email, initial: c.who.initial, color: c.who.color }, peers: feed.peers(c), seq: feed.head });
      await c.flush();
      feed.tell({ t: 'h' });
      feed.markDirty(c);
      onEvent?.('open', c);
      c.recheck();   // access may have changed between the handshake and now
      return c;
    },
    /* a deck's members or roles changed (or it was deleted): every instance re-checks its streams for it */
    closeAll() { closed = true; for (const f of feeds.values()) for (const c of [...f.conns]) c.close(1001, 'shutdown'); },
  };
}

let shared = null;
export async function sharedHub() {
  if (shared) return shared;
  const { getPubsub } = await import('./pubsub.js');
  return (shared = createHub({ getPubsub }));
}
export function __setHub(h) { shared = h; }

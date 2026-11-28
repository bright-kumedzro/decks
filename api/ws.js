/* GET /api/ws?deck=<id>&since=<n>  (WebSocket upgrade): live co-editing for owners and editors. See lib/collab.js for the protocol.

   This is a Vercel Function that serves WebSockets (Fluid compute): the module exports a Node http.Server and answers the
   `upgrade` event, exactly as the `ws` library's own example does. The handshake is where access is decided, before any upgrade:
     - Origin must be this site (a cross-site page cannot open a stream with the visitor's cookie),
     - the session cookie must belong to a signed-in user who is, in the database right now, the owner or an editor of that deck
       (viewers, link visitors and strangers get a plain HTTP 4xx and never a socket),
     - database-backed limits: connection attempts per user and per address, live streams per user and per address,
     - a bound on streams and decks per instance (file descriptors are shared: ~1,024 per instance).
   A handshake that fails after its row was written (the socket closes before the upgrade completes) deletes the row at once.
   Without x-real-ip or x-forwarded-for there is no per-address cap (only the per-user ones); see SECURITY.md §9.
   After that the stream re-checks the session and the role every ~25 s and when the deck's access changes (lib/collab.js).
   Without DATABASE_URL_UNPOOLED there is no LISTEN connection and so no fan-out between instances: the endpoint answers 503 and
   the editor keeps polling. */
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { originOk, edgeIp, hmac } from '../lib/http.js';
import { currentUser } from '../lib/auth.js';
import { limit } from '../lib/limits.js';
import { db } from '../lib/db.js';
import { getPubsub } from '../lib/pubsub.js';
import { sharedHub, CAPS } from '../lib/collab.js';
import * as D from '../lib/decks.js';

const HOUR = 3600_000;
const reject = (socket, code, text) => {
  try { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\r\n`); } catch {}
  socket.destroy();
};
const wss = new WebSocketServer({ noServer: true, maxPayload: 2048, perMessageDeflate: false });

const server = http.createServer((req, res) => {   // a plain request to the socket endpoint
  res.statusCode = 426; res.setHeader('Upgrade', 'websocket'); res.setHeader('Cache-Control', 'no-store'); res.end();
});

server.on('upgrade', async (req, socket, head) => {
  socket.on('error', () => {});
  let rowId = null;
  try {
    const url = new URL(req.url, 'http://x');
    const id = url.searchParams.get('deck') || '', since = Math.max(0, Math.floor(Number(url.searchParams.get('since')) || 0));
    if (!D.ID.test(id) || !Number.isSafeInteger(since)) return reject(socket, 400, 'Bad Request');
    // what the upgrade library would refuse anyway, refused here BEFORE any row is written
    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' || !/^[A-Za-z0-9+/]{22}==$/.test(String(req.headers['sec-websocket-key'] || ''))) return reject(socket, 400, 'Bad Request');
    if (!originOk(req)) return reject(socket, 403, 'Forbidden');
    if (!(await getPubsub())) return reject(socket, 503, 'Service Unavailable');
    const hub = await sharedHub();
    if (hub.total() >= CAPS.instance) return reject(socket, 503, 'Service Unavailable');
    const ip = edgeIp(req);   // '' when there is none: then only the per-user caps apply (never one shared "unknown" bucket for everybody)
    if (ip && !(await limit('wsip:' + ip, 1500, HOUR))) return reject(socket, 429, 'Too Many Requests');
    const user = await currentUser(req);
    if (!user) return reject(socket, 401, 'Unauthorized');
    if (!(await limit('ws:' + user.id, 600, HOUR))) return reject(socket, 429, 'Too Many Requests');
    const deck = await D.getDeck(id, user);
    const role = D.access(deck, user);
    if (!role) return reject(socket, 404, 'Not Found');            // looks like no deck, as everywhere else
    if (!D.canWrite(role)) return reject(socket, 403, 'Forbidden');   // viewers get no stream: "live on next load"
    // live streams are capped per user and per address across all instances (rows expire by themselves if an instance dies)
    const q = await db();
    rowId = randomBytes(9).toString('base64url');
    const ipKey = ip ? hmac(ip, 'ws-ip').slice(0, 24) : '';
    const [ins] = await q`INSERT INTO stream_conns (id, user_id, ip_key, deck_id, expires_at)
      SELECT ${rowId}, ${user.id}::uuid, ${ipKey}, ${id}, now() + ${CAPS.rowTtlS + ' seconds'}::interval
      WHERE (SELECT count(*) FROM stream_conns WHERE user_id = ${user.id}::uuid AND expires_at > now()) < ${CAPS.perUser}
        AND (${ipKey} = '' OR (SELECT count(*) FROM stream_conns WHERE ip_key = ${ipKey} AND expires_at > now()) < ${CAPS.perIp}) RETURNING id`;
    if (!ins) { rowId = null; return reject(socket, 429, 'Too Many Requests'); }
    // a handshake that does not complete (the socket closes or the library refuses it) must not keep its row for the full TTL
    const mineRow = rowId;
    socket.once('close', () => { if (rowId === mineRow && rowId) { rowId = null; db().then((q) => q`DELETE FROM stream_conns WHERE id = ${mineRow}`).catch(() => {}); } });
    wss.handleUpgrade(req, socket, head, (ws) => {
      const mine = rowId; rowId = null;
      hub.attach(ws, { user, deck, cookie: req.headers.cookie || '', since, ip, rowId: mine }).catch((e) => { console.error('ws attach error', e?.message); try { ws.close(1011); } catch {} });
    });
  } catch (e) {
    console.error('ws upgrade error', e?.code || e?.message);
    if (rowId) db().then((q) => q`DELETE FROM stream_conns WHERE id = ${rowId}`).catch(() => {});
    reject(socket, e?.code === 'NO_DB' || e?.code === 'NO_SECRET' ? 503 : 502, 'Bad Gateway');
  }
});

export default server;

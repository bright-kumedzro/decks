/* Recording how a deck is viewed (POST /api/v, api/v.js). See SECURITY.md "Viewer analytics".
   Flow: the viewer page renders; only then does the browser call `start` (so a visit exists only once the deck really rendered).
   The server decides whether this visit counts (not owner/editor, not a bot, no Do Not Track / Global Privacy Control, the link
   works and the email gate is met), creates the visit and answers with a signed visit token bound to deck + link + visitor.
   Events (`ev`) carry that token and a sequence number: a batch is accepted once, in order, within the time that really passed.
   Nothing here stores an IP address or a user agent: only a coarse device class, the country code and a keyed hash of a random
   per-browser id. */
import { createHmac, randomBytes } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { db } from './db.js';
import { ownerKey, sign, verify, clientIp, APP_URL } from './http.js';
import { limit, spend } from './limits.js';
import { getDeck, ensureSlideIds, ID } from './decks.js';
import { viewGrant } from './links.js';
import { sendMail } from './mail.js';
import { viewEmail } from './emails.js';
import { modeOf } from './stats.js';

export const TOKEN_TTL = 30 * 60_000;           // a visit token lives 30 minutes and is renewed by every accepted batch
/* Start caps (per hour): 1,000 per deck (a deck opened more than 1,000 times an hour is a launch day: the extra opens simply are not recorded, the viewer is unaffected),
   900 per address (a room behind one address), 30,000 overall (about 8 a second, what the database can take without hurting the editor). Over a cap: { track: false }, never an error. */
export const START_CAPS = { deck: 1000, address: 900, global: 30000 };
export const CAPS = { batchSegments: 50, visitEvents: 3000, segmentMs: 30 * 60_000, slackMs: 3000, notifyDeckDay: 10, notifyOwnerDay: 30 };
const KEY = /^[A-Za-z0-9_-]{22}$/;

/* crawlers, link-preview fetchers, headless and scripted clients: never counted */
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|facebot|whatsapp|slack|twitter|linkedin|discord|telegram|skype|pinterest|embedly|quora|vkshare|applebot|bingpreview|google-|headless|phantomjs|puppeteer|playwright|selenium|lighthouse|pagespeed|curl\/|wget|python|go-http|java\/|okhttp|libwww|httpclient|axios|node-fetch|undici|preview|monitor|uptime|pingdom|statuscake|zgrab|mastodon|bytespider|petalbot|semrush|ahrefs|mj12|yandex|baidu|duckduck|ia_archiver|archive\.org|feedfetcher|mediapartners/i;
export const isBot = (ua) => !ua || ua.length < 12 || BOT.test(ua);
export function deviceOf(ua) {
  ua = String(ua || '');
  if (/ipad|tablet|kindle|silk|playbook|(android(?!.*mobile))/i.test(ua)) return 'tablet';
  if (/mobi|iphone|ipod|windows phone/i.test(ua)) return 'phone';
  return 'desktop';
}
export const countryOf = (req) => { const c = String(req.headers?.['x-vercel-ip-country'] || '').toUpperCase(); return /^[A-Z]{2}$/.test(c) && c !== 'XX' && c !== 'T1' ? c : null; };
/* Do Not Track and Global Privacy Control (headers), and prefetch / prerender requests: no visit, no events */
export const optedOut = (req) => req.headers?.dnt === '1' || req.headers?.['sec-gpc'] === '1' || /prefetch|prerender/i.test(String(req.headers?.['sec-purpose'] || req.headers?.purpose || ''));
const vkey = (deckId, raw) => createHmac('sha256', ownerKey()).update(`vk|${deckId}|${raw}`).digest('base64url').slice(0, 22);
const no = (why) => ({ status: 200, body: { track: false, why } });

export const tokenFor = (v) => sign({ v: v.id, d: v.deck_id, l: v.link_id || '', k: v.visitor_key, exp: Date.now() + TOKEN_TTL }, 'visit');
export const readToken = (t) => verify(t, 'visit');

export async function startVisit(req, user, b) {
  if (typeof b.d !== 'string' || !ID.test(b.d) || typeof b.k !== 'string' || !KEY.test(b.k)) return { status: 400, body: { error: 'bad request' } };
  const ua = String(req.headers['user-agent'] || '');
  if (isBot(ua)) return no('bot');
  if (optedOut(req)) return no('dnt');
  if (!(await limit('vsg', START_CAPS.global, 3600_000)) || !(await limit('vs:' + clientIp(req), START_CAPS.address, 3600_000)) || !(await limit('vsd:' + b.d, START_CAPS.deck, 3600_000))) return no('busy');
  const deck = await getDeck(b.d, user);
  if (!deck) return no('none');
  const g = await viewGrant(deck, user, typeof b.l === 'string' ? b.l : '', req);
  if (!g.role || g.needGate) return no('none');
  if (g.role === 'owner' || g.role === 'edit') return no('own');   // the owner's and editors' own views are never counted
  const q = await db();
  const ids = await ensureSlideIds(deck);   // the playable slide ids, mirrored on the deck row: no read of the whole document per visit
  if (!ids.length) return no('empty');
  const id = randomBytes(12).toString('base64url'), key = vkey(deck.id, b.k);
  const linkId = g.link?.id || null, linkName = g.link?.name || null;
  const email = g.member ? null : g.email || null;
  const [v] = await q`INSERT INTO visits (id, deck_id, link_id, link_name, visitor_key, viewer_email, user_id, country, device, n_slides, slide_ids)
    VALUES (${id}, ${deck.id}, ${linkId}, ${linkName}, ${key}, ${email}, ${g.member && user ? user.id : null}, ${countryOf(req)}, ${deviceOf(ua)}, ${ids.length}, ${ids.join(' ')}) RETURNING *`;
  const work = notifyOwner(deck, v, g.member && user ? user.name || user.email : email, !g.member && !!email, g.member && user ? user.email : '').catch((e) => console.error('view mail error', e?.message));
  try { waitUntil(work); } catch {}
  await work;   // locally this keeps the work attached to the request; on Vercel waitUntil lets the response go first
  return { status: 200, body: { track: true, tok: tokenFor(v), ttl: TOKEN_TTL, n: ids.length } };
}

/* The instant email to the deck owner, by the deck's mode (public/js/doc/notify.js):
     links (default): only the FIRST open of a named link ("<link> opened <deck>") and a viewer entering an email at the gate; everything else waits for the daily summary
     every:           each new viewer, once per viewer per deck per day
     daily, off:      nothing instant
   Always at most a few a day per deck and per owner (a stranger who invents viewer ids could otherwise mail the owner without end). The first open of a named link has its
   OWN small budget (vnl:), apart from viewers and gate entries (vn:), so gate spam can never starve a real recipient's "<link> opened" email. The first open is claimed
   atomically (link_opened) only AFTER that budget allowed the mail, so a capped open stays unclaimed and the next open of the link is still "first"; in the modes that do not
   mail it (every, daily, off) it is claimed at once, so switching modes later never reports an old link as new. */
async function notifyOwner(deck, v, who, entered, whoEmail = '') {
  const q = await db();
  const [s] = await q`SELECT notify, notify_mode FROM deck_settings WHERE deck_id = ${deck.id}`;
  const mode = modeOf(s), day = 86400_000;
  let firstLink = false;
  if (v.link_id) {
    if (mode === 'links') firstLink = (await q`SELECT 1 AS x FROM link_opened WHERE link_id = ${v.link_id}`).length === 0;   // a candidate: claimed below, once the budget allows the mail
    else firstLink = !!(await q`INSERT INTO link_opened (link_id) VALUES (${v.link_id}) ON CONFLICT DO NOTHING RETURNING 1 AS x`)[0];
  }
  if (mode === 'off' || mode === 'daily') return;
  if (mode === 'links' && !firstLink && !entered) return;
  if (firstLink) {   // the first open of a named link: its own budget
    if (!(await spend([[`vnl:${deck.id}`, CAPS.notifyDeckDay, day], [`vnlo:${deck.owner_id}`, CAPS.notifyOwnerDay, day]], 1))) { firstLink = false; if (!entered) return; }   // over budget: not claimed (in "links"), and a gate entry still goes the viewer way
    else if (mode === 'links' && !(await q`INSERT INTO link_opened (link_id) VALUES (${v.link_id}) ON CONFLICT DO NOTHING RETURNING 1 AS x`)[0]) { firstLink = false; if (!entered) return; }   // somebody else claimed it meanwhile
  }
  if (!firstLink) {   // a viewer: once per viewer per deck per day
    const [first] = await q`INSERT INTO view_notices (deck_id, visitor_key, day) VALUES (${deck.id}, ${v.visitor_key}, current_date) ON CONFLICT DO NOTHING RETURNING 1 AS x`;
    if (!first) return;
    if (!(await spend([[`vn:${deck.id}`, CAPS.notifyDeckDay, day], [`vno:${deck.owner_id}`, CAPS.notifyOwnerDay, day]], 1))) return;
  }
  const mail = viewEmail({ title: deck.title, who, whoEmail, entered, linkName: v.link_name, country: v.country, device: v.device, firstLink, mode, url: `${APP_URL()}/e/${deck.id}/analytics`, unsubUrl: unsubUrl(deck.id) });
  await sendMail({ to: deck.owner_email, kind: 'view', ...mail });
}
export const unsubUrl = (deckId) => `${APP_URL()}/api/v?u=${encodeURIComponent(sign({ d: deckId, exp: Date.now() + 2 * 365 * 86400_000 }, 'unsub'))}`;
export async function unsubscribe(token) {
  const p = verify(token, 'unsub');
  if (!p || !ID.test(p.d || '')) return null;
  const q = await db();
  const [d] = await q`SELECT title FROM decks WHERE id = ${p.d} AND deleted_at IS NULL`;
  if (!d) return null;
  await q`INSERT INTO deck_settings (deck_id, notify, notify_mode) VALUES (${p.d}, false, 'off') ON CONFLICT (deck_id) DO UPDATE SET notify = false, notify_mode = 'off'`;
  return { title: d.title };
}

/* A batch of dwell segments: s = [[slideIndex, ms], ...] in the order they happened.
   The batch is claimed with one conditional UPDATE on the sequence number it was computed against (`seq = <read>`): two batches sent in
   parallel cannot both take the same time allowance. The loser re-reads and is computed again against the new last_at (or is a duplicate). */
export async function addEvents(req, b) {
  const tok = readToken(b.tok);
  if (!tok) return { status: 401, body: { error: 'expired' } };
  const seq = Number.isInteger(b.q) ? b.q : -1;
  if (seq < 1 || seq > 1e6 || !Array.isArray(b.s) || !b.s.length || b.s.length > CAPS.batchSegments) return { status: 400, body: { error: 'bad request' } };
  if (!(await limit('ev:' + tok.v, 600, 3600_000)) || !(await limit('evip:' + clientIp(req), 9000, 3600_000))) return { status: 429, body: { error: 'slow down' } };
  const q = await db();
  for (let attempt = 0; attempt < 4; attempt++) {
    const [v] = await q`SELECT * FROM visits WHERE id = ${tok.v}`;
    if (!v || v.deck_id !== tok.d || v.visitor_key !== tok.k || (v.link_id || '') !== tok.l) return { status: 401, body: { error: 'expired' } };
    if (v.seq >= seq) return { status: 200, body: { ok: true, tok: tokenFor(v), dup: true } };
    if (v.events + b.s.length > CAPS.visitEvents) return { status: 200, body: { ok: true, tok: tokenFor(v), full: true } };
    const ids = v.slide_ids ? v.slide_ids.split(' ') : [];
    // validate each segment: an index inside the deck, a whole number of ms, capped at 30 minutes (idle time is not attention)
    const segs = [];
    for (const x of b.s) {
      if (!Array.isArray(x) || x.length !== 2) return { status: 400, body: { error: 'bad request' } };
      const [i, ms] = x;
      if (!Number.isInteger(i) || i < 0 || i >= ids.length || !Number.isFinite(ms) || ms < 0) return { status: 400, body: { error: 'bad request' } };
      segs.push([i, Math.min(Math.round(ms), CAPS.segmentMs)]);
    }
    // the time recorded for a visit can never exceed the time that really passed since it started (plus a little slack, once per visit): however many
    // batches arrive, in series or in parallel, together they cannot record more attention than there was
    const room = Math.max(0, Date.now() - new Date(v.started_at).getTime() + CAPS.slackMs - Number(v.active_ms));
    const total = segs.reduce((n, x) => n + x[1], 0), k = total > room ? room / total : 1;
    const per = new Map();   // slide index -> ms, in first-seen order
    for (const [i, ms] of segs) per.set(i, (per.get(i) || 0) + Math.floor(ms * k));
    const sum = [...per.values()].reduce((n, x) => n + x, 0), top = Math.max(...per.keys());
    const [c] = await q`UPDATE visits SET seq = ${seq}, events = events + ${segs.length}, active_ms = active_ms + ${sum}, max_slide = GREATEST(max_slide, ${top}), last_at = now()
      WHERE id = ${v.id} AND seq = ${v.seq} RETURNING *`;
    if (!c) continue;   // another batch of this visit got in between the read and the claim: read again
    const idx = [...per.keys()];
    await q`INSERT INTO visit_slides (visit_id, idx, slide_id, ms, ord)
      SELECT ${v.id}, u.i, u.sid, u.ms, ${v.events}::int + u.o FROM unnest(${idx}::int[], ${idx.map((i) => ids[i])}::text[], ${[...per.values()]}::int[], ${idx.map((_, n) => n)}::int[]) AS u(i, sid, ms, o)
      ON CONFLICT (visit_id, idx) DO UPDATE SET ms = visit_slides.ms + EXCLUDED.ms`;
    return { status: 200, body: { ok: true, tok: tokenFor(c) } };
  }
  return { status: 409, body: { error: 'busy' } };
}

/* "Don't track me": the browser says so, and the data this browser left on this deck goes. Limited per visit and per address; `deleted` is
   how many visits were removed, so a repeated call (nothing left) is a no-op that writes nothing else (not even an audit row). */
export async function forgetVisitor(req, b) {
  const tok = readToken(b.tok);
  if (!tok) return { status: 200, body: { ok: true } };
  if (!(await limit('fg:' + tok.v, 10, 3600_000)) || !(await limit('fgip:' + clientIp(req), 120, 3600_000))) return { status: 429, body: { error: 'slow down' } };
  const q = await db();
  const n = (await q`DELETE FROM visits WHERE deck_id = ${tok.d} AND visitor_key = ${tok.k} RETURNING id`).length;
  return { status: 200, body: { ok: true }, deck: tok.d, deleted: n };
}

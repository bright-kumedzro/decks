/* Named links and view grants. A deck has its general link (/d/<id>, on while General access is "Anyone with the link") and up to
   MAX_LINKS named links (/d/<id>/<token>), one per recipient. A named link is its own grant: it opens the deck even when General
   access is Restricted. Each has an on/off switch, an optional expiry and an optional "ask for email" gate.
   The token is 12 random characters (the row id) + 16 characters of an HMAC of it under OWNER_KEY (the long-lived key): the
   database holds no secret, a guessed id without the HMAC is refused, and the owner can always copy the link again.
   The email gate is soft by design (the address is typed, not verified): its job is to ask, not to authenticate. */
import { createHmac, randomBytes } from 'node:crypto';
import { db } from './db.js';
import { ownerKey, safeEq, sign, verify, readCookie } from './http.js';
import { access, isMember } from './decks.js';
import { cleanDeckTitle } from './emails.js';
import { validEmail, normEmail } from './auth.js';

export const MAX_LINKS = 25;
const LID = /^[A-Za-z0-9_-]{12}$/, KEY = /^[A-Za-z0-9_-]{16}$/;
const keyOf = (id) => createHmac('sha256', ownerKey()).update('link|' + id).digest('base64url').slice(0, 16);
export const linkToken = (id) => id + keyOf(id);
export function parseLinkToken(t) {
  if (typeof t !== 'string' || t.length !== 28) return null;
  const id = t.slice(0, 12), k = t.slice(12);
  return LID.test(id) && KEY.test(k) && safeEq(k, keyOf(id)) ? id : null;
}
export const linkState = (l) => (!l.enabled ? 'off' : l.expires_at && new Date(l.expires_at).getTime() <= Date.now() ? 'expired' : 'on');
export const cleanLinkName = (v) => [...cleanDeckTitle(v)].slice(0, 60).join('').trim();

/* an expiry from the client: null, or an ISO time between now and two years from now */
export function cleanExpiry(v) {
  if (v == null || v === '') return null;
  const t = typeof v === 'string' && v.length <= 40 ? Date.parse(v) : NaN;
  if (!Number.isFinite(t) || t <= Date.now() || t > Date.now() + 2 * 365 * 86400_000) return undefined;
  return new Date(t).toISOString();
}

const shape = (l, opens = 0) => ({ id: l.id, name: l.name, enabled: l.enabled, expires: l.expires_at ? new Date(l.expires_at).toISOString() : null, askEmail: l.ask_email, state: linkState(l), token: linkToken(l.id), opens: Number(opens) || 0 });
export async function getLink(deckId, id) { const q = await db(); const [l] = await q`SELECT * FROM deck_links WHERE id = ${id} AND deck_id = ${deckId}`; return l || null; }
export async function listLinks(deckId) {
  const q = await db();
  const rows = await q`SELECT l.*, (SELECT count(*) FROM visits v WHERE v.link_id = l.id) AS opens FROM deck_links l WHERE l.deck_id = ${deckId} ORDER BY l.created_at, l.id`;
  return rows.map((l) => shape(l, l.opens));
}
export async function createLink(deckId, { name, expires, askEmail }) {
  const q = await db();
  const [n] = await q`SELECT count(*) AS n FROM deck_links WHERE deck_id = ${deckId}`;
  if (Number(n.n) >= MAX_LINKS) return { error: `A deck can have up to ${MAX_LINKS} named links.` };
  const id = randomBytes(9).toString('base64url');
  const [l] = await q`INSERT INTO deck_links (id, deck_id, name, expires_at, ask_email) VALUES (${id}, ${deckId}, ${name}, ${expires}, ${!!askEmail}) RETURNING *`;
  return { link: shape(l) };
}
export async function updateLink(deckId, id, p) {
  const q = await db();
  const l = await getLink(deckId, id); if (!l) return null;
  const [r] = await q`UPDATE deck_links SET name = ${p.name ?? l.name}, enabled = ${p.enabled ?? l.enabled}, expires_at = ${p.expires === undefined ? l.expires_at : p.expires},
    ask_email = ${p.askEmail ?? l.ask_email} WHERE id = ${id} AND deck_id = ${deckId} RETURNING *`;
  return { ...shape(r), prev: shape(l) };
}
export async function deleteLink(deckId, id) { const q = await db(); return (await q`DELETE FROM deck_links WHERE id = ${id} AND deck_id = ${deckId} RETURNING id`).length === 1; }

/* ---- the email gate: a signed cookie per deck, holding the address typed and the link it was typed for ---- */
export const GATE_PREFIX = '__Host-decks_g_', GRANT_PREFIX = '__Host-decks_lg_';
const cookieOf = readCookie;
const setCookie = (name, val, secs) => `${name}=${val}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${secs}`;
export const gateCookie = (deckId, linkId, email) => setCookie(GATE_PREFIX + deckId, sign({ e: email, l: linkId || '', exp: Date.now() + 30 * 86400_000 }, 'gate'), 30 * 86400);
export function gateEmail(req, deckId, linkId) {
  const p = verify(cookieOf(req, GATE_PREFIX + deckId), 'gate');
  return p && p.l === (linkId || '') && typeof p.e === 'string' && GATE_EMAIL.test(p.e) ? p.e : null;
}
/* What a viewer may type at an email gate: plain letters, digits and . _ % + - in the local part, dotted domain labels and a letter TLD. No / : ? # or other
   characters that could make the string look like a link when it is shown in an email. */
export const GATE_EMAIL = /^[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
export const cleanGateEmail = (v) => { const e = normEmail(v); return e.length <= 254 && GATE_EMAIL.test(e) ? e : null; };
/* Images of a deck reached through a named link are served by /api/a with this short cookie (set by the viewer page): it names the
   link, and the route re-checks in the database that the link is still on. */
export const grantCookie = (deckId, linkId) => setCookie(GRANT_PREFIX + deckId, sign({ d: deckId, l: linkId, exp: Date.now() + 6 * 3600_000 }, 'lg'), 6 * 3600);
export async function grantFromCookie(req, deckId) {
  const p = verify(cookieOf(req, GRANT_PREFIX + deckId), 'lg');
  if (!p || p.d !== deckId || !LID.test(p.l || '')) return null;
  const l = await getLink(deckId, p.l);
  if (!l || linkState(l) !== 'on') return null;
  if (l.ask_email && !gateEmail(req, deckId, l.id)) return null;   // a gate switched on after the cookie was issued applies to images at once
  return l;
}

/* What somebody opening /d/<id>[/<token>] may do. { role } is null for "no such deck" (also for a token that is unknown or whose HMAC
   is wrong); { dead: 'off' | 'expired' } is a real link that no longer works (only shown to people who are not members). Members
   (the owner, editors, invited people) keep their own access whatever the link says. */
export async function viewGrant(deck, user, token, req) {
  if (deck.taken_down_at && !(user && deck.owner_id === user.id)) return { role: null };   // taken down: no link, no invite and no general access works
  const base = access(deck, user);
  const member = !!base && (base === 'owner' || base === 'edit' || isMember(deck, user));
  let link = null;
  if (token) {
    const id = parseLinkToken(token);
    link = id ? await getLink(deck.id, id) : null;
    if (!link) return { role: null };
    if (!member && linkState(link) !== 'on') return { role: null, dead: linkState(link) };
  }
  const role = member ? base : link ? 'view' : base;
  if (!role) return { role: null };
  const via = member ? 'member' : link ? 'link' : 'general';
  const ask = via !== 'member' && !!(link ? link.ask_email : deck.ask_email_main);
  const email = ask ? gateEmail(req, deck.id, link?.id) : null;
  return { role, via, link, member, ask, email, needGate: ask && !email };
}

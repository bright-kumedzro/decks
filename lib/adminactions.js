/* What an admin can DO (called by lib/adminroutes.js, which has already checked: an admin, a sign-in from the last 10 minutes, CSRF, the rate limit).
   Every function here changes one thing, writes one audit row (admin.action.<name>: ids and enums only) and throws { status, message } when it should not go ahead.
   Accounts that are admins cannot be suspended or deleted from here (and nobody can do either to themselves), so the dashboard cannot lock its owner out. */
import { waitUntil } from '@vercel/functions';
import { db } from './db.js';
import { audit } from './audit.js';
import { hmac } from './http.js';
import { isAdmin } from './admin.js';
import { normEmail, validEmail, ownerList } from './auth.js';
import { tell } from './pubsub.js';
import { purgeDeckCache } from './cdn.js';
import { deleteAccount } from './accountdelete.js';
import { backfillEffects } from './effects.js';
import { backfillActivity } from './backfill.js';
import { toCsv, EXPORT_MAX } from './adminlists.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECK = /^[A-Za-z0-9_-]{16}$/;
export const SUSPEND_REASONS = ['abuse', 'security', 'request', 'other'];
export const TAKEDOWN_REASONS = ['abuse', 'illegal', 'copyright', 'other'];
export const SUPPORT_CATEGORIES = ['support', 'abuse', 'legal', 'other'];
export const SUPPORT_MINUTES = 15, REASON_MIN = 10, REASON_MAX = 500;
export const ACCESS_MAX = 1000;

/* the log row must exist before anything that carries data is returned: no row, no data (a retryable 503) */
export const mustRec = async (p) => { const id = await p; if (!id) throw fail(503, 'retry'); return id; };
const rec = (req, admin, action, o = {}) => audit(req, { action, kind: 'admin', user: admin, ...o });
async function target(id) {
  if (!UUID.test(id || '')) throw fail(404, 'not found');
  const q = await db();
  const [u] = await q`SELECT id, email, name, suspended_at FROM users WHERE id = ${id}`;
  if (!u) throw fail(404, 'not found');
  return u;
}
/* live editors of the decks this account has a stream on re-check their session now */
async function poke(userId) {
  try { const q = await db(); for (const r of await q`SELECT DISTINCT deck_id FROM stream_conns WHERE user_id = ${userId}::uuid AND expires_at > now() LIMIT 20`) await tell(r.deck_id, { t: 'a' }); } catch (e) { console.error('admin notify error', e?.message); }
}

/* ---- accounts ---- */
const notAdmin = (admin, u) => { if (u.id === admin.id || isAdmin(u)) throw fail(409, 'This needs the account itself, or another way: an admin account cannot be changed here.'); };
export async function signOutEverywhere(req, admin, id) {
  const u = await target(id), q = await db();
  notAdmin(admin, u);
  const n = (await q`UPDATE sessions SET revoked_at = now() WHERE user_id = ${u.id} AND revoked_at IS NULL RETURNING 1`).length;
  await poke(u.id);
  await rec(req, admin, 'admin.action.signout_all', { targetKind: 'user', targetId: u.id });
  return { signedOut: n };
}
export async function removePasskeys(req, admin, id) {
  const u = await target(id), q = await db();
  notAdmin(admin, u);
  const n = (await q`DELETE FROM passkeys WHERE user_id = ${u.id} RETURNING 1`).length;
  await rec(req, admin, 'admin.action.passkeys_removed', { targetKind: 'user', targetId: u.id, details: { count: n } });
  return { removed: n };
}
export async function suspend(req, admin, id, reason) {
  if (!SUSPEND_REASONS.includes(reason)) throw fail(400, 'reason');
  const u = await target(id), q = await db();
  if (u.id === admin.id) throw fail(409, 'You cannot suspend your own account.');
  if (isAdmin(u)) throw fail(409, 'An admin account cannot be suspended here.');
  await q`UPDATE users SET suspended_at = COALESCE(suspended_at, now()), suspended_reason = ${reason} WHERE id = ${u.id}`;
  await q`UPDATE sessions SET revoked_at = now() WHERE user_id = ${u.id} AND revoked_at IS NULL`;
  await poke(u.id);
  await rec(req, admin, 'admin.action.suspend', { targetKind: 'user', targetId: u.id, details: { reason } });
  return { suspended: true };
}
export async function unsuspend(req, admin, id) {
  const u = await target(id), q = await db();
  await q`UPDATE users SET suspended_at = NULL, suspended_reason = NULL WHERE id = ${u.id}`;
  await rec(req, admin, 'admin.action.unsuspend', { targetKind: 'user', targetId: u.id });
  return { suspended: false };
}
/* delete the account and its data (lib/accountdelete.js): the typed address must be the account's own. The log row is written first, so the database trigger anonymises it with the rest. */
export async function deleteAccountFor(req, admin, id, typed) {
  const u = await target(id);
  if (u.id === admin.id) throw fail(409, 'You cannot delete your own account here. Use your Profile page.');
  if (isAdmin(u)) throw fail(409, 'An admin account cannot be deleted here.');
  if (normEmail(typed) !== u.email) throw fail(400, 'email');
  await rec(req, admin, 'admin.action.delete_account', { targetKind: 'user', targetId: u.id });
  let r;
  try { r = await deleteAccount({ id: u.id, email: u.email, name: u.name }, req); }
  catch (e) { throw fail(e?.status === 503 ? 503 : 502, e?.status === 503 ? 'retry' : 'unavailable'); }
  try { waitUntil(r.after); } catch { /* no Vercel runtime */ }
  await r.after;
  return { deleted: true, decks: r.decks };
}
/* The admin variant of "download their data": account details and deck DETAILS only. No title, no slide, no speaker note, no analytics detail and no other person's address
   (people a deck is shared with are counted). Everything including slides is the person's own "Download my data" on their Profile page (lib/export.js), which is unchanged.
   The log row is written first: with no row, nothing is returned. */
export async function exportUserData(req, admin, id) {
  const u = await target(id), q = await db();
  await mustRec(rec(req, admin, 'admin.export', { targetKind: 'user', targetId: u.id, details: { kind: 'user_data' } }));
  const iso = (d) => (d ? new Date(d).toISOString() : null);
  const [full] = await q`SELECT name, created_at, suspended_at, plan, plan_until FROM users WHERE id = ${u.id}`;
  const [pro] = await q`SELECT created_at FROM pro_waitlist WHERE user_id = ${u.id}`;
  const sessions = await q`SELECT device, country, created_at, COALESCE(last_seen_at, created_at) AS last_at FROM sessions WHERE user_id = ${u.id} AND revoked_at IS NULL AND expires_at > now() ORDER BY 4 DESC LIMIT 50`;
  const passkeys = await q`SELECT created_at, last_used_at FROM passkeys WHERE user_id = ${u.id} ORDER BY created_at`;
  const decks = await q`SELECT d.id, d.created_at, d.updated_at, d.deleted_at, d.taken_down_at, d.slide_count, d.general_access, d.effects,
      (SELECT count(*) FROM deck_links l WHERE l.deck_id = d.id)::int AS links, (SELECT count(*) FROM deck_members m WHERE m.deck_id = d.id)::int AS members,
      (SELECT count(*) FROM deck_members m WHERE m.deck_id = d.id AND m.role = 'edit')::int AS editors, (SELECT count(*) FROM visits v WHERE v.deck_id = d.id)::int AS visits
    FROM decks d WHERE d.owner_id = ${u.id} ORDER BY d.updated_at DESC LIMIT 500`;
  return {
    format: 'decks-admin-export-1', exportedAt: new Date().toISOString(),
    note: 'Account details and deck details only: no titles, slides, speaker notes or other people’s addresses. For everything, including slides, the person can download it themselves from Profile, Your data.',
    account: { email: u.email, name: full.name || null, createdAt: iso(full.created_at), suspendedAt: iso(full.suspended_at), plan: full.plan, planUntil: iso(full.plan_until), proListJoinedAt: iso(pro?.created_at) },
    sessions: sessions.map((x) => ({ device: x.device, country: x.country, signedInAt: iso(x.created_at), lastActiveAt: iso(x.last_at) })),
    passkeys: passkeys.map((x) => ({ addedAt: iso(x.created_at), lastUsedAt: iso(x.last_used_at) })),
    decks: decks.map((d) => ({ id: d.id, createdAt: iso(d.created_at), updatedAt: iso(d.updated_at), deletedAt: iso(d.deleted_at), takenDownAt: iso(d.taken_down_at), slides: d.slide_count, sharing: d.general_access, namedLinks: d.links, people: d.members, peopleWhoCanEdit: d.editors, viewerVisits: d.visits, effects: d.effects || null })),
  };
}

/* ---- the early-access list and the Pro list ---- */
export async function listAccess() {
  const q = await db();
  const rows = await q`SELECT a.email, a.created_at, u.id AS user_id, u.name FROM allowed_emails a LEFT JOIN users u ON u.email = a.email ORDER BY a.created_at DESC LIMIT ${ACCESS_MAX}`;
  return { database: rows.map((r) => ({ email: r.email, addedAt: new Date(r.created_at).toISOString(), userId: r.user_id || null, name: r.name || '' })), env: ownerList(), open: process.env.SIGNUP === 'open', max: ACCESS_MAX };
}
export async function addAccess(req, admin, emailIn) {
  const email = normEmail(emailIn);
  if (!validEmail(email)) throw fail(400, 'That does not look like an email address.');
  if (ownerList().includes(email)) throw fail(409, 'That address is already on the list set in Vercel.');
  const q = await db();
  const [n] = await q`SELECT count(*)::int AS n FROM allowed_emails`;
  if (n.n >= ACCESS_MAX) throw fail(400, `The list holds up to ${ACCESS_MAX} addresses.`);
  const [r] = await q`INSERT INTO allowed_emails (email, added_by) VALUES (${email}, ${admin.id}) ON CONFLICT (email) DO NOTHING RETURNING email`;
  if (!r) throw fail(409, 'That address is already on the list.');
  await rec(req, admin, 'admin.action.access_added', { targetKind: 'access', targetId: hmac(email, 'access').slice(0, 16) });
  return { added: true };
}
export async function removeAccess(req, admin, emailIn) {
  const email = normEmail(emailIn), q = await db();
  if (ownerList().includes(email)) throw fail(409, 'That address is set in Vercel. Remove it there.');
  const [r] = await q`DELETE FROM allowed_emails WHERE email = ${email} RETURNING email`;
  if (!r) throw fail(404, 'not found');
  await rec(req, admin, 'admin.action.access_removed', { targetKind: 'access', targetId: hmac(email, 'access').slice(0, 16) });
  return { removed: true };
}
export async function listPro() {
  const q = await db();
  const [t] = await q`SELECT count(*)::int AS n FROM pro_waitlist`;
  const rows = await q`SELECT p.user_id, p.created_at, u.name, u.email FROM pro_waitlist p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT 500`;
  return { total: t.n, shown: rows.length, people: rows.map((r) => ({ id: r.user_id, name: r.name || '', email: r.email, joinedAt: new Date(r.created_at).toISOString() })) };
}
export async function exportPro(req, admin) {
  const q = await db();
  const rows = await q`SELECT p.created_at, u.name, u.email FROM pro_waitlist p JOIN users u ON u.id = p.user_id ORDER BY p.created_at LIMIT ${EXPORT_MAX}`;
  await mustRec(rec(req, admin, 'admin.export', { details: { kind: 'pro_list', count: rows.length } }));
  return { count: rows.length, csv: toCsv([['name', (r) => r.name], ['email', (r) => r.email], ['joined', (r) => r.created_at]], rows) };
}
export async function removePro(req, admin, id) {
  const u = await target(id), q = await db();
  const [r] = await q`DELETE FROM pro_waitlist WHERE user_id = ${u.id} RETURNING user_id`;
  if (!r) throw fail(404, 'not found');
  await rec(req, admin, 'admin.action.pro_removed', { targetKind: 'user', targetId: u.id });
  return { removed: true };
}

/* ---- decks ---- */
async function deckRow(id) {
  if (!DECK.test(id || '')) throw fail(404, 'not found');
  const q = await db();
  const [d] = await q`SELECT id, general_access, taken_down_at, deleted_at FROM decks WHERE id = ${id}`;
  if (!d) throw fail(404, 'not found');
  return d;
}
/* the general link goes back to Restricted and every named link is switched off; people invited by email keep their access */
export async function linksOff(req, admin, id) {
  const d = await deckRow(id), q = await db();
  const g = (await q`UPDATE decks SET general_access = 'restricted' WHERE id = ${d.id} AND general_access <> 'restricted' RETURNING 1`).length;
  const l = (await q`UPDATE deck_links SET enabled = false WHERE deck_id = ${d.id} AND enabled RETURNING 1`).length;
  await purgeDeckCache(d.id); await tell(d.id, { t: 'a' });
  await rec(req, admin, 'admin.action.links_off', { targetKind: 'deck', targetId: d.id, deckId: d.id, details: { count: g + l } });
  return { general: g > 0, links: l };
}
export async function takeDown(req, admin, id, reason) {
  if (!TAKEDOWN_REASONS.includes(reason)) throw fail(400, 'reason');
  const d = await deckRow(id), q = await db();
  if (d.deleted_at) throw fail(409, 'This deck is in its owner\'s bin.');
  await q`UPDATE decks SET taken_down_at = COALESCE(taken_down_at, now()), taken_down_reason = ${reason} WHERE id = ${d.id}`;
  await purgeDeckCache(d.id); await tell(d.id, { t: 'a' });   // viewers, members and live editors re-check at once
  await rec(req, admin, 'admin.action.takedown', { targetKind: 'deck', targetId: d.id, deckId: d.id, details: { reason } });
  return { takenDown: true };
}
export async function restoreDeck(req, admin, id) {
  const d = await deckRow(id), q = await db();
  await q`UPDATE decks SET taken_down_at = NULL, taken_down_reason = NULL WHERE id = ${d.id}`;
  await purgeDeckCache(d.id); await tell(d.id, { t: 'a' });
  await rec(req, admin, 'admin.action.restore', { targetKind: 'deck', targetId: d.id, deckId: d.id });
  return { takenDown: false };
}

/* "Open for support": the typed reason (10 to 500 characters) is stored in admin_access_reasons, linked to the audit row that carries only its length and category.
   The window lasts 15 minutes; deckPreview is served only while it is open. Without a log row nothing opens. */
export async function openForSupport(req, admin, id, category, reasonIn) {
  const reason = typeof reasonIn === 'string' ? reasonIn.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
  if (!SUPPORT_CATEGORIES.includes(category)) throw fail(400, 'category');
  if (reason.length < REASON_MIN) throw fail(400, `Say why in at least ${REASON_MIN} characters.`);
  if (reason.length > REASON_MAX) throw fail(400, `Keep the reason under ${REASON_MAX} characters.`);
  const d = await deckRow(id), q = await db();
  if (d.deleted_at) throw fail(409, 'This deck is in its owner\'s bin.');
  const auditId = await rec(req, admin, 'admin.deck_opened', { targetKind: 'deck', targetId: d.id, deckId: d.id, details: { category, reason_len: reason.length } });
  if (!auditId) throw fail(503, 'unavailable');
  const [r] = await q`INSERT INTO admin_access_reasons (audit_id, admin_id, deck_id, category, reason, expires_at) VALUES (${auditId}, ${admin.id}, ${d.id}, ${category}, ${reason}, now() + ${SUPPORT_MINUTES + ' minutes'}::interval) RETURNING expires_at`;
  return { until: new Date(r.expires_at).toISOString() };
}
export async function supportOpen(adminId, deckId) {
  if (!DECK.test(deckId || '')) return null;
  const q = await db();
  const [g] = await q`SELECT expires_at FROM admin_access_reasons WHERE deck_id = ${deckId} AND admin_id = ${adminId}::uuid AND expires_at > now() ORDER BY id DESC LIMIT 1`;
  return g ? new Date(g.expires_at).toISOString() : null;
}

/* decks made before the effects were counted: read a few at a time */
export async function countEffects(req, admin) {
  const n = await backfillEffects(100);
  const bf = await backfillActivity({ batches: 10 });
  await rec(req, admin, 'admin.action.effects_counted', { details: { count: n } });
  return { counted: n, activityDone: bf.done };
}

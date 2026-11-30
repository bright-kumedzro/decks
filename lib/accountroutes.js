/* Profile API, called from api/auth/[action].js (every route needs a signed-in session; every POST needs our Origin and a JSON
   content type, like the rest of the API; each has its own rate limit; everything is scoped to the signed-in user: no route takes a user id).
     account:   GET                        { email, name, nameSet, notifyMode, google: { available, used }, pro: { listed, admin }, fresh }
     prefs:     POST { notifyMode }        the default view-email mode (links, every, daily, off) for decks created from now on
     sessions:  GET                        this account's active sessions: [{ id, current, device, country, created, lastSeen }]
     sessions:  POST { id } | { others: true }   sign one other device out / every other device out (never this one)
     export:    POST                       "Download my data": the JSON file, 3 a day, audited
     delete:    POST { email }             delete the account for good: the typed address must match, and the sign-in must be fresh (10 minutes)
   The name is saved through the existing POST /api/auth/name. */
import { waitUntil } from '@vercel/functions';
import { json, readBody, sameOrigin } from './http.js';
import { currentUser, normEmail, isFresh, listSessions, revokeSessionById, revokeOthers, clearCookie } from './auth.js';
import { limit, peek } from './limits.js';
import { db } from './db.js';
import { audit } from './audit.js';
import { tell } from './pubsub.js';
import { onWaitlist } from './stats.js';
import { isAdmin } from './admin.js';
import { isMode, DEFAULT_MODE } from '../public/js/doc/notify.js';
import { googleConfigured } from './google.js';
import { buildExport } from './export.js';
import { deleteAccount } from './accountdelete.js';
import { sendMail } from './mail.js';
import { accountDeletedEmail } from './emails.js';

const H = 3600_000, DAY = 86400_000;
export const EXPORTS_PER_DAY = 3;

/* the signed-in user for an account route, or null after answering (method, CSRF, session, budget) */
async function gate(req, res, method, bucket, max, windowMs = H, { count = true } = {}) {
  if (req.method !== method) { json(res, 405, { error: 'method' }); return null; }
  if (method !== 'GET' && !sameOrigin(req)) { json(res, 403, { error: 'forbidden' }); return null; }
  const u = await currentUser(req);
  if (!u) { json(res, 401, { error: 'Sign in to continue.' }); return null; }
  if (!(count ? await limit(`${bucket}:${u.id}`, max, windowMs) : await peek(`${bucket}:${u.id}`, max, windowMs))) { json(res, 429, { error: 'Too many tries. Wait a little and try again.' }); return null; }
  return u;
}
/* live editors of the decks this account has a stream on re-check their session now */
async function pokeStreams(u) {
  try { const q = await db(); for (const r of await q`SELECT DISTINCT deck_id FROM stream_conns WHERE user_id = ${u.id}::uuid AND expires_at > now() LIMIT 20`) await tell(r.deck_id, { t: 'a' }); } catch (e) { console.error('session notify error', e?.message); }
}

export async function account(req, res) {
  const u = await gate(req, res, 'GET', 'acg', 300); if (!u) return;
  const q = await db();
  const [r] = await q`SELECT notify_default FROM users WHERE id = ${u.id}`;
  // "signed in with Google": any sign-in or sign-up of this account through Google is in the security log (kept 24 months)
  const [g] = await q`SELECT 1 AS x FROM audit_log WHERE actor_user_id = ${u.id} AND action IN ('auth.signin', 'account.created') AND details->>'method' = 'google' LIMIT 1`;
  return json(res, 200, {
    email: u.email, name: u.name || '', nameSet: !!u.nameSetAt, notifyMode: isMode(r?.notify_default) ? r.notify_default : DEFAULT_MODE,
    google: { available: googleConfigured(), used: !!g }, pro: { listed: await onWaitlist(u.id), admin: isAdmin(u) }, fresh: isFresh(u),
  });
}

export async function prefs(req, res) {
  const u = await gate(req, res, 'POST', 'acp', 60); if (!u) return;
  const b = readBody(req, 200);
  if (!isMode(b?.notifyMode)) return json(res, 400, { error: 'bad request' });
  const q = await db();
  const [was] = await q`SELECT notify_default AS v FROM users WHERE id = ${u.id}`;
  await q`UPDATE users SET notify_default = ${b.notifyMode} WHERE id = ${u.id}`;
  if (was?.v !== b.notifyMode) audit(req, { action: 'settings.notify_default_changed', targetKind: 'user', targetId: u.id, user: u, details: { mode: b.notifyMode } });
  return json(res, 200, { notifyMode: b.notifyMode });
}

export async function sessions(req, res) {
  if (req.method === 'GET') {
    const u = await gate(req, res, 'GET', 'acs', 300); if (!u) return;
    return json(res, 200, { sessions: await listSessions(u) });
  }
  const u = await gate(req, res, 'POST', 'acr', 60); if (!u) return;
  const b = readBody(req, 200);
  if (b?.others === true) {
    await revokeOthers(u);
    audit(req, { action: 'auth.session_revoked', targetKind: 'user', targetId: u.id, user: u, details: { scope: 'others' } });
  } else if (typeof b?.id === 'string') {
    if (!(await revokeSessionById(u, b.id))) return json(res, 404, { error: 'not found' });   // someone else's session, this one, or none: all the same answer
    audit(req, { action: 'auth.session_revoked', targetKind: 'user', targetId: u.id, user: u, details: { scope: 'one' } });
  } else return json(res, 400, { error: 'bad request' });
  await pokeStreams(u);
  return json(res, 200, { ok: true, sessions: await listSessions(u) });
}

export async function exportData(req, res) {
  const u = await gate(req, res, 'POST', 'acx', EXPORTS_PER_DAY, DAY, { count: false }); if (!u) return;   // the daily allowance is only spent by an export that was made
  const data = await buildExport(u);
  await limit(`acx:${u.id}`, EXPORTS_PER_DAY, DAY);
  audit(req, { action: 'account.exported', targetKind: 'user', targetId: u.id, user: u });
  res.setHeader('Content-Disposition', 'attachment; filename="decks-data.json"');
  res.setHeader('Cache-Control', 'private, no-store');
  return json(res, 200, data);
}

export async function deleteMe(req, res) {
  const u = await gate(req, res, 'POST', 'acd', 10); if (!u) return;
  const b = readBody(req, 500);
  if (normEmail(b?.email) !== u.email) return json(res, 400, { error: 'email' });   // typed by the person: what they would lose is named by its address
  if (!isFresh(u)) return json(res, 403, { error: 'fresh' });   // a deleted account cannot be undone: only right after a sign-in
  let r;
  try { r = await deleteAccount(u, req); }
  catch (e) { return json(res, e?.status || 502, { error: e?.status === 503 ? 'retry' : 'unavailable' }); }   // nothing was deleted: the person can try again
  res.setHeader('Set-Cookie', clearCookie());
  res.setHeader('Clear-Site-Data', '"cache", "storage"');
  try { waitUntil(r.after); } catch { /* no Vercel runtime */ }
  await r.after;   // locally this keeps the file cleanup attached to the request; on Vercel waitUntil lets the response go first
  waitUntil((async () => { try { await sendMail({ to: u.email, kind: 'account_deleted', ...accountDeletedEmail({ person: u.name }) }); } catch (e) { console.error('mail error', e?.message); } })());
  return json(res, 200, { ok: true, decks: r.decks });
}

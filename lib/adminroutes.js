/* The admin dashboard: one function (api/admin.js) for the page and for the API.
     /admin, /admin/...          the dashboard's page (rewrite in vercel.json -> /api/admin?__page=1)
     /api/admin/<path>           the dashboard's data and actions (rewrite -> /api/admin?__path=<path>)
   WHO: only an account whose address is in ADMIN_EMAILS (lib/admin.js). Everyone else, signed in or not, on any method, gets the SAME plain 404 as an address that does not exist
   (lib/adminpage.js NOT_FOUND_HTML = public/404.html), before anything else is looked at: no 401, no 403, no hint that this exists.
   HOW: for an admin, in this order: method (405), CSRF on every write (Origin + JSON: 403), a sign-in from the last 10 minutes (401 { error: 'fresh' }: the page asks "Confirm it's you"
   and tries again), a rate limit (429). That holds for every data request and every action, not just the first. Responses are `Cache-Control: no-store` and `X-Robots-Tag: noindex`.
   EVERY request that shows data (a page of any list or detail, a search, a CSV, an action) writes an audit_log row (admin.view, admin.search, admin.export, admin.action.*, admin.deck_opened):
   ids, enums and counts only, never an address, a title or free text.
   Audited: pages and lists (admin.view / admin.search), exports (the row is written first: no row, no data, a retryable 503), the preview (same), every action. The slide images shown in an
   open preview are NOT logged one by one: they are served only inside the window that admin.deck_opened and the logged preview opened, and an image outside it is a 404.
   Routes (GET unless said): overview?days  money  users?q&filter&sort&dir&page  users/<id>  decks?...  decks/<id>  decks/<id>/preview  decks/<id>/image/<file>  audit?...  system  events?days  access  pro
   POST: effects/count  users/export  users/<id>/(signout|passkeys|suspend|unsuspend|delete|export)  decks/<id>/(links-off|takedown|restore|open)  audit/export  access/(add|remove)  pro/(export|remove) */
import { json, readBody, sameOrigin } from './http.js';
import { currentUser, isFresh } from './auth.js';
import { isAdmin } from './admin.js';
import { limit } from './limits.js';
import { audit } from './audit.js';
import { logError } from './errlog.js';
import { NOT_FOUND_HTML, SHELL_HTML } from './adminpage.js';
import { getPrivate } from './blob.js';
import { ASSET_ID } from './deckfmt.js';
import { overview, effects, eventCounts } from './adminstats.js';
import * as L from './adminlists.js';
import * as A from './adminactions.js';
import { system } from './adminsystem.js';

const HOUR = 3600_000;
const LIMITS = { view: 1500, action: 60, export: 10, page: 600 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* As close to the static 404 page as a function can get: the same body, status and content type, and the cache header a static page has. (Platform-added headers such as x-vercel-cache and the response time can still differ.) */
function notFound(res) {
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(404).end(NOT_FOUND_HTML);
}
const quiet = (res) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Robots-Tag', 'noindex, nofollow'); };

export default async function handler(req, res) {
  let user = null;
  try { user = await currentUser(req); } catch { return notFound(res); }   // a database failure must not tell a stranger anything either
  if (!user || !isAdmin(user)) return notFound(res);   // the same page as any unknown address, whatever else is wrong with the request
  try {
    quiet(res);
    if (req.query?.__page !== undefined) return await page(req, res, user);
    return await api(req, res, user, String(req.query?.__path || '').split('/').filter(Boolean));
  } catch (e) {
    if (e?.status && (e.status < 500 || e.message === 'retry')) return json(res, e.status, { error: e.message });
    console.error('admin error', e?.code || e?.message || 'unknown');
    logError('admin', 502, e);
    return json(res, e?.status || 502, { error: 'unavailable' });
  }
}

async function page(req, res, user) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method' });
  if (!(await limit('admp:' + user.id, LIMITS.page, HOUR))) return json(res, 429, { error: 'slow down' });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(200).end(SHELL_HTML);   // no data in it: the data comes from the API below, which checks everything again
}

/* the checks in the order above; true to go on. `bucket` names the rate limit that applies. */
async function check(req, res, user, { write = false, bucket = 'view' } = {}) {
  if (write ? req.method !== 'POST' : req.method !== 'GET') { json(res, 405, { error: 'method' }); return false; }
  if (write && !sameOrigin(req)) { json(res, 403, { error: 'forbidden' }); return false; }
  if (!isFresh(user)) { json(res, 401, { error: 'fresh' }); return false; }
  if (!(await limit('adm:' + user.id, LIMITS.view, HOUR)) || (bucket !== 'view' && !(await limit(`adm${bucket}:${user.id}`, LIMITS[bucket], HOUR)))) { json(res, 429, { error: 'slow down' }); return false; }
  return true;
}
const sec = (req, user, section, o = {}) => audit(req, { action: 'admin.view', kind: 'admin', user, details: { section }, ...o });
const searched = (req, user, section, on) => (on ? audit(req, { action: 'admin.search', kind: 'admin', user, details: { section } }) : null);
const str = (v, n = 100) => (typeof v === 'string' ? v.slice(0, n) : '');
const listArgs = (src) => ({ text: str(src.q), filter: str(src.filter, 20), sort: str(src.sort, 20), dir: src.dir === 'asc' ? 'asc' : 'desc', page: src.page });
const stamp = () => new Date().toISOString().slice(0, 10);
const failure = (res, e) => (e?.status && (e.status < 500 || e.message === 'retry') ? json(res, e.status, { error: e.message }) : Promise.reject(e));

async function api(req, res, user, path) {
  const [a, b, c, d] = path, q = req.query || {};
  const get = (section, fn, { target, deck, search = false } = {}) => async () => {
    if (!(await check(req, res, user))) return;
    if (search) await searched(req, user, section, true);
    const out = await fn();
    if (out === null) return json(res, 404, { error: 'not found' });
    // a plain list or detail view is shown even if its log row could not be written, but the failure is recorded; anything that carries a download or content needs the row first (below)
    if (!(await sec(req, user, section, { targetKind: target ? 'user' : deck ? 'deck' : '', targetId: target || deck || '', deckId: deck || null }))) logError('admin-audit', 500, new Error('audit row not written for a view'));
    return json(res, 200, out);
  };
  const act = async (fn, { bucket = 'action' } = {}) => {
    if (!(await check(req, res, user, { write: true, bucket }))) return;
    const body = readBody(req, 3000) || {};
    try { return json(res, 200, { ok: true, ...(await fn(body)) }); } catch (e) { return failure(res, e); }
  };

  if (a === 'overview' && !b) return get('overview', async () => ({ ...(await overview(q.days)), effects: await effects() }))();
  if (a === 'money' && !b) return get('money', async () => ({ live: false }))();
  if (a === 'events' && !b) return get('events', () => eventCounts(q.days))();
  if (a === 'system' && !b) return get('system', system)();
  if (a === 'effects' && b === 'count' && !c) return act(() => A.countEffects(req, user));

  if (a === 'users') {
    if (!b) { const p = listArgs(q); return get('users', () => L.listUsers(p), { search: !!(p.text || (p.filter && p.filter !== 'all')) })(); }
    if (b === 'export' && !c) return act(async (body) => { const r = await L.exportUsers(listArgs(body)); await A.mustRec(audit(req, { action: 'admin.export', kind: 'admin', user, details: { kind: 'users', count: r.count } })); return { count: r.count, filename: `decks-users-${stamp()}.csv`, csv: r.csv }; }, { bucket: 'export' });
    if (!UUID.test(b)) return notFound(res);
    if (!c) return get('user', () => L.userDetail(b), { target: b })();
    if (c === 'signout') return act(() => A.signOutEverywhere(req, user, b));
    if (c === 'passkeys') return act(() => A.removePasskeys(req, user, b));
    if (c === 'suspend') return act((body) => A.suspend(req, user, b, body.reason));
    if (c === 'unsuspend') return act(() => A.unsuspend(req, user, b));
    if (c === 'delete') return act((body) => A.deleteAccountFor(req, user, b, body.email));
    if (c === 'export') return act((body) => A.exportUserData(req, user, b), { bucket: 'export' });
    return notFound(res);
  }

  if (a === 'decks') {
    if (!b) { const p = listArgs(q); return get('decks', () => L.listDecks(p), { search: !!(p.text || (p.filter && p.filter !== 'all')) })(); }
    if (!/^[A-Za-z0-9_-]{16}$/.test(b)) return notFound(res);
    if (!c) return get('deck', () => L.deckDetail(b, user.id), { deck: b })();
    if (c === 'links-off') return act(() => A.linksOff(req, user, b));
    if (c === 'takedown') return act((body) => A.takeDown(req, user, b, body.reason));
    if (c === 'restore') return act(() => A.restoreDeck(req, user, b));
    if (c === 'open') return act((body) => A.openForSupport(req, user, b, body.category, body.reason));
    if (c === 'preview' && !d) {   // content: only while this admin's recorded "Open for support" window is open
      if (!(await check(req, res, user))) return;
      const until = await A.supportOpen(user.id, b);
      if (!until) return json(res, 403, { error: 'closed' });
      const out = await L.deckPreview(b);
      if (!out) return json(res, 404, { error: 'not found' });
      await A.mustRec(sec(req, user, 'deck_preview', { targetKind: 'deck', targetId: b, deckId: b }));   // content: no log row, no content
      return json(res, 200, { ...out, until });
    }
    if (c === 'image' && d) {
      if (!(await check(req, res, user))) return;
      const m = /^([a-f0-9]{32})\.(webp|jpg|png)$/.exec(d);
      if (!m || !ASSET_ID.test(m[1]) || !(await A.supportOpen(user.id, b))) return json(res, 404, { error: 'not found' });
      const f = await getPrivate().read(`decks/${b}/a/${d}`);
      if (!f) return json(res, 404, { error: 'not found' });
      res.setHeader('Content-Type', f.contentType); res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox"); res.setHeader('Content-Disposition', 'inline');
      return res.status(200).end(f.body);
    }
    return notFound(res);
  }

  if (a === 'audit') {
    const filt = (s) => ({ person: str(s.person), userId: str(s.user, 40), deck: str(s.deck, 20), action: str(s.action, 60), from: str(s.from, 10), to: str(s.to, 10), before: Number.parseInt(s.before, 10) || null });
    if (!b) { const p = filt(q); return get('audit', () => L.listAudit(p), { search: !!(p.person || p.userId || p.deck || p.action || p.from || p.to) })(); }
    if (b === 'export' && !c) return act(async (body) => { const r = await L.exportAudit(filt(body)); await A.mustRec(audit(req, { action: 'admin.export', kind: 'admin', user, details: { kind: 'audit', count: r.count } })); return { count: r.count, filename: `decks-security-log-${stamp()}.csv`, csv: r.csv }; }, { bucket: 'export' });
    return notFound(res);
  }

  if (a === 'access') {
    if (!b) return get('access', A.listAccess)();
    if (b === 'add' && !c) return act((body) => A.addAccess(req, user, body.email));
    if (b === 'remove' && !c) return act((body) => A.removeAccess(req, user, body.email));
    return notFound(res);
  }
  if (a === 'pro') {
    if (!b) return get('pro', A.listPro)();
    if (b === 'export' && !c) return act(async () => { const r = await A.exportPro(req, user); return { count: r.count, filename: `decks-pro-list-${stamp()}.csv`, csv: r.csv }; }, { bucket: 'export' });
    if (b === 'remove' && !c) return act((body) => (UUID.test(body.id || '') ? A.removePro(req, user, body.id) : Promise.reject(Object.assign(new Error('bad request'), { status: 400 }))));
    return notFound(res);
  }
  return notFound(res);
}

/* The owner-side routes for viewer analytics, links and per-deck settings, called from lib/deckroutes.js after the deck is loaded
   and the caller's role is known (a caller with no role never gets here: 404). CSRF and the general API limit are applied there.

     GET    /api/decks/:id/analytics?days=&before=    summary, per-slide chart, visits     (owner, editor)
     GET    /api/decks/:id/analytics/visit/:vid       one visit's timeline                 (owner, editor)
     DELETE /api/decks/:id/analytics/viewer/:key      delete one viewer's data             (owner)
     DELETE /api/decks/:id/analytics                  delete all of the deck's analytics   (owner)
     GET    /api/decks/:id/links                      named links with their URLs          (owner)
     POST   /api/decks/:id/links                      { name, expires?, askEmail? }        (owner)
     PATCH  /api/decks/:id/links/:lid                 { name?, enabled?, expires?, askEmail? } (owner)
     DELETE /api/decks/:id/links/:lid                                                      (owner)
     GET    /api/decks/:id/settings                   { mode, notify, askEmail }           (owner)
     PATCH  /api/decks/:id/settings                   { mode?, notify?, askEmail? }         (owner)
   Editors may read analytics (they can already open the deck and see its members) but never see link URLs (a link is a grant)
   and never change links, settings or delete data. Viewers by invitation and strangers get 404/403 before this file. */
import { json, readBody, APP_URL } from './http.js';
import { limit } from './limits.js';
import * as S from './stats.js';
import * as L from './links.js';
import { track } from './events.js';
import { audit } from './audit.js';
import { isAdmin } from './admin.js';
import { isMode } from '../public/js/doc/notify.js';

const ownerOnly = (res) => json(res, 403, { error: 'Only the owner can do that.' });
const KEY = /^[A-Za-z0-9_-]{22}$/, VID = /^[A-Za-z0-9_-]{16}$/, LID = /^[A-Za-z0-9_-]{12}$/;

export async function analyticsRoute(req, res, deck, role, user, kind, a, b2) {
  const m = req.method, id = deck.id, owner = role === 'owner', urlOf = (l) => ({ ...l, url: `${APP_URL()}/d/${id}/${l.token}` });
  if (kind === 'analytics') {
    if (a === 'visit') {
      if (m !== 'GET') return json(res, 405, { error: 'method' });
      if (!VID.test(b2 || '')) return json(res, 404, { error: 'not found' });
      const t = await S.visitTimeline(id, b2, { identities: owner });
      return t ? json(res, 200, t) : json(res, 404, { error: 'not found' });
    }
    if (a === 'viewer') {
      if (m !== 'DELETE') return json(res, 405, { error: 'method' });
      if (!owner) return ownerOnly(res);
      if (!KEY.test(b2 || '')) return json(res, 404, { error: 'not found' });
      const n = await S.deleteViewer(id, b2);
      audit(req, { action: 'analytics.viewer_deleted', targetKind: 'deck', targetId: id, deckId: id, user, details: { count: n } });
      return json(res, 200, { deleted: n });
    }
    if (a) return json(res, 404, { error: 'not found' });
    if (m === 'DELETE') {
      if (!owner) return ownerOnly(res);
      const n = await S.deleteAll(id);
      audit(req, { action: 'analytics.deleted_all', targetKind: 'deck', targetId: id, deckId: id, user, details: { count: n } });
      return json(res, 200, { deleted: n });
    }
    if (m !== 'GET') return json(res, 405, { error: 'method' });
    const days = Number(req.query?.days), before = typeof req.query?.before === 'string' ? req.query.before.slice(0, 40) : '';
    const out = await S.analytics(id, Number.isFinite(days) ? days : 30, before, { identities: owner });
    if (!before) track('analytics_viewed', user.id);
    return json(res, 200, { ...out, pro: { listed: await S.onWaitlist(user.id), admin: isAdmin(user) }, canManage: owner });
  }
  if (!owner) return ownerOnly(res);   // links and settings: owner only
  if (kind === 'settings') {
    if (m === 'GET') return json(res, 200, await S.getSettings(id));
    if (m === 'PATCH') {
      const b = readBody(req, 300);
      if (!b || (b.mode !== undefined && !isMode(b.mode)) || (b.notify !== undefined && typeof b.notify !== 'boolean') || (b.askEmail !== undefined && typeof b.askEmail !== 'boolean')) return json(res, 400, { error: 'settings' });
      const was = await S.getSettings(id), now = await S.setSettings(id, b);
      if (now.mode !== was.mode) audit(req, { action: 'settings.notify_changed', targetKind: 'deck', targetId: id, deckId: id, user, details: { mode: now.mode } });
      if (now.askEmail !== was.askEmail) audit(req, { action: 'settings.gate_changed', targetKind: 'deck', targetId: id, deckId: id, user, details: { ask_email: now.askEmail } });
      return json(res, 200, now);
    }
    return json(res, 405, { error: 'method' });
  }
  // links
  if (!a) {
    if (m === 'GET') return json(res, 200, { links: (await L.listLinks(id)).map(urlOf) });
    if (m === 'POST') {
      if (!(await limit('lk:' + user.id, 60, 3600_000))) return json(res, 429, { error: 'slow down' });
      const b = readBody(req, 600), name = L.cleanLinkName(b?.name), expires = L.cleanExpiry(b?.expires);
      if (!b || !name) return json(res, 400, { error: 'Give the link a name, for example the person or company it is for.' });
      if (expires === undefined) return json(res, 400, { error: 'The expiry must be a date in the future (within two years).' });
      const r = await L.createLink(id, { name, expires, askEmail: b.askEmail === true });
      if (r.error) return json(res, 400, { error: r.error });
      track('link_created', user.id, { named: true, ask_email: b.askEmail === true });
      audit(req, { action: 'link.created', targetKind: 'link', targetId: r.link.id, deckId: id, user, details: { ask_email: b.askEmail === true, has_expiry: !!expires } });
      return json(res, 200, { link: urlOf(r.link) });
    }
    return json(res, 405, { error: 'method' });
  }
  if (!LID.test(a)) return json(res, 404, { error: 'not found' });
  if (m === 'PATCH') {
    const b = readBody(req, 600);
    if (!b) return json(res, 400, { error: 'bad request' });
    const p = {};
    if (b.name !== undefined) { p.name = L.cleanLinkName(b.name); if (!p.name) return json(res, 400, { error: 'Give the link a name.' }); }
    if (b.enabled !== undefined) { if (typeof b.enabled !== 'boolean') return json(res, 400, { error: 'bad request' }); p.enabled = b.enabled; }
    if (b.askEmail !== undefined) { if (typeof b.askEmail !== 'boolean') return json(res, 400, { error: 'bad request' }); p.askEmail = b.askEmail; }
    if (b.expires !== undefined) { p.expires = L.cleanExpiry(b.expires); if (p.expires === undefined) return json(res, 400, { error: 'The expiry must be a date in the future (within two years).' }); }
    const upd = await L.updateLink(id, a, p);
    if (!upd) return json(res, 404, { error: 'not found' });
    const { prev, ...l } = upd, ev = (action, details) => audit(req, { action, targetKind: 'link', targetId: a, deckId: id, user, details });
    if (l.name !== prev.name) ev('link.renamed');
    if (l.enabled !== prev.enabled) ev(l.enabled ? 'link.enabled' : 'link.disabled');
    if (l.expires !== prev.expires) ev('link.expiry_set', { has_expiry: !!l.expires });
    if (l.askEmail !== prev.askEmail) ev('link.ask_email_changed', { ask_email: l.askEmail });
    return json(res, 200, { link: urlOf(l) });
  }
  if (m === 'DELETE') {
    if (!(await L.deleteLink(id, a))) return json(res, 404, { error: 'not found' });
    audit(req, { action: 'link.deleted', targetKind: 'link', targetId: a, deckId: id, user });
    return json(res, 200, { ok: true });
  }
  return json(res, 405, { error: 'method' });
}

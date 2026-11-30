/* The deck API, routed by api/decks.js (rewrite /api/decks/:path* -> ?__path=). Every route resolves the caller from the session
   cookie, loads the deck, asks access() what they are, and answers 404 when they are nothing (a deck you cannot see looks like no
   deck). Writes need the same-origin check (CSRF) and a content type a cross-site form cannot send.

     GET    /api/decks[?scope=shared]       my decks / decks shared with me
     POST   /api/decks                      create an empty deck (allow-listed owners only)       -> { id }
     GET    /api/decks/:id                  meta + role (+ members for owner and editors)
     PATCH  /api/decks/:id                  { general }  restricted | link_view        (owner)
     DELETE /api/decks/:id                  soft delete                                 (owner)
     GET    /api/decks/:id/members          people with access                          (owner, editor)
     POST   /api/decks/:id/members          { emails, role, note?, notify? }            (owner)
     PATCH  /api/decks/:id/members/:email   { role }                                    (owner)
     DELETE /api/decks/:id/members/:email                                               (owner)
     GET    /api/decks/:id/updates?since=N  Yjs updates after N, merged                 (owner, editor)
     POST   /api/decks/:id/updates          one Yjs update (binary, validated)          (owner, editor)
     PUT    /api/decks/:id/assets/:hash     one image, stored once per content hash     (owner, editor)
     GET/POST /api/decks/waitlist           the Pro list: am I on it / join it (idempotent; an admin never joins)  (any signed-in user)
     analytics, links, settings: see lib/analyticsroutes.js */
import { createHash } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { json, readBody, sameOrigin, clientIp, APP_URL } from './http.js';
import { currentUser, normEmail, validEmail } from './auth.js';
import { limit, spend } from './limits.js';
import { db } from './db.js';
import { getPrivate } from './blob.js';
import { sendMail, FROM_NOREPLY } from './mail.js';
import { inviteEmail, cleanNote, viaName } from './emails.js';
import { sniffImage, LIMITS, ASSET_ID, extOf } from './deckfmt.js';
import { migrateLegacy } from './legacy.js';
import * as D from './decks.js';
import { purgeDeckCache } from './cdn.js';
import { analyticsRoute } from './analyticsroutes.js';
import { joinWaitlist, onWaitlist } from './stats.js';
import { track } from './events.js';
import { audit } from './audit.js';
import { isAdmin } from './admin.js';
import { logError } from './errlog.js';

export const POLL = { user: 9000, ip: 30000 };   // per hour: one tab at 2 s is 1,800; backed off it is far less
export const SHARE = { perSend: 10, ownerHour: 30, ownerDay: 100, globalHour: 100 };
const HOUR = 3600_000, DAY = 86400_000;
/* Update POSTs each cost a full read of the deck. Many tiny updates (typing) never come near these; a flood of big ones does. Exported for tests. */
export const UPD = { bigBytes: 64 * 1024, bigPerMin: 6, bytes10m: 8 * 1024 * 1024 };
const notFound = (res) => json(res, 404, { error: 'not found' });

export default async function decksApi(req, res) {
  try {
    const user = await currentUser(req);
    const path = String(req.query?.__path || '').split('/').filter(Boolean);
    const [id, kind, arg] = path, m = req.method;
    if (m !== 'GET') {
      const bin = kind === 'updates' || kind === 'assets';
      if (!sameOrigin(req, bin ? /^application\/octet-stream/i : /^application\/json/i)) return json(res, 403, { error: 'forbidden' });
    }
    if (!user) return json(res, 401, { error: 'Sign in to continue.' });
    // the sync poll (GET updates) is frequent by design and costs almost nothing: its own, generous budget instead of the general one
    const poll = m === 'GET' && kind === 'updates';
    if (poll) {
      if (!(await limit('poll:' + user.id, POLL.user, HOUR)) || !(await limit('pollip:' + clientIp(req), POLL.ip, HOUR))) return json(res, 429, { error: 'slow down' });
    } else if (!(await limit('api:' + user.id, 3000, HOUR)) || !(await limit('apiip:' + clientIp(req), 6000, HOUR))) return json(res, 429, { error: 'slow down' });

    if (!id) {
      if (m === 'GET') {
        if (user.owner && req.query?.scope !== 'shared') await migrateLegacy(user).catch((e) => console.error('legacy migration error', e?.message));
        return json(res, 200, { decks: await D.listDecks(user, req.query?.scope === 'shared' ? 'shared' : 'mine') });
      }
      if (m === 'POST') {
        if (!user.owner) return json(res, 403, { error: 'This account can open decks shared with it, but cannot create its own yet.' });
        if (!(await limit('create:' + user.id, 30, HOUR))) return json(res, 429, { error: 'slow down' });
        const b = readBody(req, 200), newId = await D.createDeck(user);
        if (newId) { track('deck_created', user.id, { source: b?.source }); audit(req, { action: 'deck.created', targetKind: 'deck', targetId: newId, deckId: newId, user, details: { source: b?.source } }); }
        return newId ? json(res, 200, { id: newId, url: `${APP_URL()}/d/${newId}` }) : json(res, 409, { error: 'try again' });
      }
      return json(res, 405, { error: 'method' });
    }

    if (id === 'waitlist' && !kind) {
      if (m === 'GET') return json(res, 200, { listed: await onWaitlist(user.id), admin: isAdmin(user) });
      if (m === 'POST') { if (isAdmin(user)) return json(res, 200, { listed: false, admin: true }); if (await joinWaitlist(user.id)) { track('pro_list_joined', user.id); audit(req, { action: 'pro.joined', targetKind: 'user', targetId: user.id, user }); } return json(res, 200, { listed: true }); }
      return json(res, 405, { error: 'method' });
    }
    const deck = await D.getDeck(id, user);
    const role = D.access(deck, user);
    if (!role) return notFound(res);
    // taken down: the owner can still read the details and delete it; everything else is refused with the reason (D.access gave them 'view' at most)
    if (deck.taken_down_at && !kind && m === 'DELETE' && deck.owner_id === user.id) { await D.softDelete(id); audit(req, { action: 'deck.deleted', targetKind: 'deck', targetId: id, deckId: id, user }); return json(res, 200, { ok: true }); }

    if (!kind) {
      if (m === 'GET') {
        await D.markSeen(deck, user);   // the editor opening the deck
        const out = { id, title: deck.title, role, general: deck.general_access, url: `${APP_URL()}/d/${id}`, ...(deck.taken_down_at ? { takenDown: true } : {}) };
        if (D.isMember(deck, user)) { out.owner = deck.owner_email; if (deck.owner_name) out.ownerName = deck.owner_name; }   // somebody who only has the link does not learn whose deck it is
        if (D.canWrite(role)) out.members = await D.listMembers(id);
        return json(res, 200, out);
      }
      if (role !== 'owner') return json(res, 403, { error: 'Only the owner can do that.' });
      if (m === 'PATCH') {
        const b = readBody(req, 500);
        if (!b || !['restricted', 'link_view'].includes(b.general)) return json(res, 400, { error: 'general access' });
        const q = await db();
        await q`UPDATE decks SET general_access = ${b.general} WHERE id = ${id}`;
        await purgeDeckCache(id);   // CDN copies of the link version go now, not after 15 s
        track('share_changed', user.id, { general: b.general });
        audit(req, { action: 'share.general_changed', targetKind: 'deck', targetId: id, deckId: id, user, details: { general: b.general } });
        return json(res, 200, { general: b.general });
      }
      if (m === 'DELETE') { await D.softDelete(id); audit(req, { action: 'deck.deleted', targetKind: 'deck', targetId: id, deckId: id, user }); return json(res, 200, { ok: true }); }
      return json(res, 405, { error: 'method' });
    }

    if (kind === 'members') return await members(req, res, deck, role, user, arg);
    if (kind === 'analytics' || kind === 'links' || kind === 'settings') {
      if (!D.canWrite(role)) return json(res, 403, { error: 'Only the owner and editors can see analytics.' });
      return await analyticsRoute(req, res, deck, role, user, kind, arg, path[3]);
    }
    if (kind === 'updates') {
      if (!D.canWrite(role)) return json(res, 403, { error: 'You can view this deck, not edit it.' });
      if (m === 'GET') {
        const since = Math.max(0, Math.floor(Number(req.query?.since) || 0));
        const r = await D.updatesSince(id, since, deck.head_seq);
        return json(res, 200, { seq: r.seq, update: r.update ? r.update.toString('base64') : null });
      }
      if (m === 'POST') {
        if (!(await limit('upd:' + user.id, 3600, HOUR))) return json(res, 429, { error: 'slow down' });
        const body = Buffer.isBuffer(req.body) ? req.body : null;
        if (!body || !body.length) return json(res, 400, { error: 'empty' });
        // a per-deck byte budget for this person: big updates a few times a minute, and a total per 10 minutes
        if (body.length > UPD.bigBytes && !(await limit(`updbig:${user.id}:${id}`, UPD.bigPerMin, 60_000))) return json(res, 429, { error: 'slow down' });
        if (!(await spend([[`updb:${user.id}:${id}`, UPD.bytes10m, 600_000]], body.length))) return json(res, 429, { error: 'slow down' });
        try { const r = await D.appendUpdate(deck, user, body); if (r.renamed) audit(req, { action: 'deck.renamed', targetKind: 'deck', targetId: id, deckId: id, user }); return json(res, 200, { seq: r.seq }); }
        catch (e) { if (e?.status) return json(res, e.status, { error: e.message }); throw e; }
      }
      return json(res, 405, { error: 'method' });
    }
    if (kind === 'assets' && m === 'PUT') {
      if (!D.canWrite(role)) return json(res, 403, { error: 'You can view this deck, not edit it.' });
      return await putAsset(req, res, deck, user, arg);
    }
    return json(res, 405, { error: 'method' });
  } catch (e) {
    if (e?.status) return json(res, e.status, { error: e.message });
    console.error('decks error', e?.code || e?.message || 'unknown');
    const code = ['NO_BLOB', 'NO_SECRET', 'NO_DB'].includes(e?.code) ? 503 : 502;
    logError('decks', code, e);
    return json(res, code, { error: 'unavailable' });
  }
}

/* An image, stored once per content hash: the name IS the first 128 bits of the SHA-256 of the bytes (the server checks), the type
   is sniffed from the real structure (never the header), and the same bytes sent again are accepted and not stored twice. */
async function putAsset(req, res, deck, user, aid) {
  if (!(await limit('asset:' + user.id, 1200, HOUR))) return json(res, 429, { error: 'slow down' });
  if (!ASSET_ID.test(aid || '')) return json(res, 400, { error: 'asset id' });
  const buf = Buffer.isBuffer(req.body) ? req.body : null;
  if (!buf || !buf.length) return json(res, 400, { error: 'empty' });
  if (buf.length > LIMITS.asset) return json(res, 413, { error: 'Image too large (4 MB max per slide).' });
  if (createHash('sha256').update(buf).digest('hex').slice(0, 32) !== aid) return json(res, 400, { error: 'The image does not match its name.' });
  const kind = sniffImage(buf);
  if (!kind) return json(res, 415, { error: 'Not an image.' });
  const priv = getPrivate(), path = `decks/${deck.id}/a/${aid}.${kind.ext}`;
  if (!(await priv.has(path))) {
    // The quota is what the deck uses (images a slide or the preview names, deck.refs). Images that are uploaded but not named yet
    // are the ones on their way in (the editor uploads, then sends the update); they have a ceiling of their own (twice the quota, room for a re-import), and the daily
    // cleanup deletes the ones nothing names after 24 hours.
    const refs = new Set(await D.ensureRefs(deck));
    const files = await priv.list(`decks/${deck.id}/a/`);
    const used = files.filter((f) => refs.has(f.pathname.split('/').pop().split('.')[0])), pending = files.filter((f) => !used.includes(f));
    if (used.length >= LIMITS.slides + 12 || pending.length >= 2 * (LIMITS.slides + 12)) return json(res, 413, { error: 'Too many images.' });
    if (used.reduce((n, f) => n + f.size, 0) + buf.length > LIMITS.bytes || pending.reduce((n, f) => n + f.size, 0) + buf.length > 2 * LIMITS.bytes) return json(res, 413, { error: `Decks can be up to ${LIMITS.bytes / 1048576} MB.` });
    await priv.put(path, buf, { contentType: kind.type });
  }
  return json(res, 200, { ok: true, type: kind.type, w: kind.w, h: kind.h });
}

async function members(req, res, deck, role, user, arg) {
  const m = req.method, id = deck.id;
  if (m === 'GET') {
    if (!D.canWrite(role)) return json(res, 403, { error: 'forbidden' });
    return json(res, 200, { owner: deck.owner_email, ...(deck.owner_name ? { ownerName: deck.owner_name } : {}), general: deck.general_access, members: await D.listMembers(id), canManage: role === 'owner' });
  }
  if (role !== 'owner') return json(res, 403, { error: 'Only the owner can change access.' });
  if (m === 'POST') {
    if (!(await limit('s:' + user.id, 60, HOUR)) || !(await limit('si:' + clientIp(req), 120, HOUR))) return json(res, 429, { error: 'slow down' });
    const b = readBody(req, 6000);
    if (!b || !Array.isArray(b.emails) || !['view', 'edit'].includes(b.role)) return json(res, 400, { error: 'Add at least one email address.' });
    if (b.emails.length > SHARE.perSend * 3) return json(res, 400, { error: `Share with up to ${SHARE.perSend} people at a time.` });
    const seen = new Set(), emails = []; let rejected = 0;
    for (const raw of b.emails) {
      const e = typeof raw === 'string' ? normEmail(raw) : '';
      if (!e || !validEmail(e)) { rejected++; continue; }
      if (!seen.has(e)) { seen.add(e); emails.push(e); }
    }
    if (!emails.length) return json(res, 400, { error: 'Those do not look like email addresses.' });
    if (emails.length > SHARE.perSend) return json(res, 400, { error: `Share with up to ${SHARE.perSend} people at a time.` });
    const notify = b.notify !== false;
    if (notify && !(await spend([['sh:' + user.id, SHARE.ownerHour, HOUR], ['sd:' + user.id, SHARE.ownerDay, DAY], ['sg', SHARE.globalHour, HOUR]], emails.length))) return json(res, 429, { error: 'You have shared a lot just now. Try again later.' });
    const changed = await D.upsertMembers(deck, user, emails, b.role);
    if (changed.length) track('invite_sent', user.id, { count: changed.length });
    for (const e of changed) audit(req, { action: 'share.member_invited', targetKind: 'deck', targetId: id, deckId: id, user, memberEmail: e, details: { role: b.role } });
    json(res, 200, { members: await D.listMembers(id), rejected, notified: notify ? changed.length : 0 });
    if (notify && changed.length) {
      const state = await D.deckJson(id).catch(() => null);
      const cover = deck.general_access === 'link_view' && deck.cover ? `${APP_URL()}/api/a/${id}/${deck.cover}` : '';   // a private image cannot go in an email
      const note = cleanNote(b.note), base = FROM_NOREPLY(), addr = /<([^<>\s]+)>/.exec(base)?.[1] || base;
      const from = `${viaName(user.email, user.name)} <${addr}>`;   // the sender's name (or a guess from the address) via Decks; the address stays ours
      const work = (async () => {
        for (const to of changed) {
          const url = `${APP_URL()}/${b.role === 'edit' ? 'e' : 'd'}/${id}`;
          try { await sendMail({ to, from, replyTo: user.email, kind: 'invite', ...inviteEmail({ owner: user.email, ownerName: user.name, title: deck.title, slides: state?.slides?.length || deck.slide_count, url, cover, note, role: b.role }) }); }
          catch (e) { console.error('share mail error', e?.message); }   // never the address
        }
      })();
      waitUntil(work);
      await work;   // locally (no Vercel runtime) this keeps the work attached to the request; the response is already sent
    }
    return;
  }
  const email = normEmail(decodeURIComponent(arg || ''));
  if (!email) return json(res, 400, { error: 'email' });
  if (m === 'PATCH') {
    const b = readBody(req, 300);
    if (!b || !['view', 'edit'].includes(b.role)) return json(res, 400, { error: 'role' });
    if (!(await D.setMemberRole(id, email, b.role))) return notFound(res);
    audit(req, { action: 'share.member_role_changed', targetKind: 'deck', targetId: id, deckId: id, user, memberEmail: email, details: { role: b.role } });
    return json(res, 200, { ok: true });
  }
  if (m === 'DELETE') {
    if (!(await D.removeMember(id, email))) return notFound(res);
    audit(req, { action: 'share.member_removed', targetKind: 'deck', targetId: id, deckId: id, user, memberEmail: email });
    return json(res, 200, { ok: true });
  }
  return json(res, 405, { error: 'method' });
}

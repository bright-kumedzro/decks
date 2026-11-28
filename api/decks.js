/* Published decks. One function, routed by the rewrite in vercel.json (/api/decks/:path* -> ?__path=):
     GET    /api/decks                      this owner's decks (from the owner index) -> { decks: [{ id, title, updated, url, published }] }
     POST   /api/decks                      create an empty deck             -> { id, url }
     PUT    /api/decks/:id/asset/:aid       raw image body (<= 4 MB, <= 4096 px) -> { url }
     PUT    /api/decks/:id                  { deck } validate + publish      -> { id, url, bytes }
     DELETE /api/decks/:id                  remove the deck, its images and its index entry
     POST   /api/decks/:id/share            { emails, note? } email the link to up to 10 people (published decks only) -> { accepted, rejected }
   Every route needs a signed-in owner (a session issued before their last logout is refused), and edit/delete only works for
   the owner recorded in the deck's meta.json (a keyed hash of the email, never the address). Storage layout in Blob:
     decks/<id>/meta.json   decks/<id>/deck.json   decks/<id>/a/<aid>.<webp|jpg|png>   (one file per asset id)
     owners/<ownerId>/<id>  an empty index entry, so an owner can always list and unpublish their decks
   Decks that were created but never published (a failed upload) are removed by /api/cleanup after 24 hours. */
import { randomBytes } from 'node:crypto';
import { json, readBody, sameOrigin, rate, spend, clientIp, APP_URL } from '../lib/http.js';
import { currentOwner, normEmail, validEmail } from '../lib/auth.js';
import { waitUntil } from '@vercel/functions';
import { getStore } from '../lib/blob.js';
import { sendMail, FROM_NOREPLY } from '../lib/mail.js';
import { liveEmail, inviteEmail, cleanNote, viaName } from '../lib/emails.js';
import { sanitizeDeck, sniffImage, LIMITS } from '../lib/deckfmt.js';

const ID = /^[A-Za-z0-9_-]{16}$/;
const AID = /^[a-z0-9]{3,24}$/;
const MAX_DECKS = 200;
export const LIVE_MAILS_PER_HOUR = 10;   // per owner: "your deck is live" emails, a backstop against a script publishing in a loop
/* Sharing by email: recipients per send, per owner per hour and day, and across everyone per hour (so shares can never use up the
   mail quota that sign-in needs). Counted per instance, like the other limits. */
export const SHARE = { perSend: 10, ownerHour: 30, ownerDay: 100, globalHour: 100 };
const deckUrl = (id) => `${APP_URL()}/d/${id}`;

export default async function handler(req, res) {
  try {
    const owner = await currentOwner(req);
    if (!owner) return json(res, 401, { error: 'Sign in to publish.' });
    const path = String(req.query?.__path || '').split('/').filter(Boolean);
    const [id, kind, aid] = path;
    const m = req.method;
    if (m !== 'GET' && !sameOrigin(req, kind === 'asset' ? /^application\/octet-stream/i : /^application\/json/i)) return json(res, 403, { error: 'forbidden' });
    const store = getStore();

    if (!id && m === 'GET') return await list(store, owner, res);
    if (!id && m === 'POST') {
      if (!rate('c:' + owner.id, 30, 3600_000) || !rate('ci:' + clientIp(req), 60, 3600_000)) return json(res, 429, { error: 'slow down' });
      if ((await store.list(`owners/${owner.id}/`)).length >= MAX_DECKS) return json(res, 429, { error: `You can have up to ${MAX_DECKS} published decks. Unpublish some first.` });
      const newId = randomBytes(12).toString('base64url');
      await store.put(`decks/${newId}/meta.json`, JSON.stringify({ owner: owner.id, created: Date.now() }), { contentType: 'application/json', cache: 60 });
      await store.put(`owners/${owner.id}/${newId}`, '1', { contentType: 'text/plain', cache: 60 });
      return json(res, 200, { id: newId, url: deckUrl(newId) });
    }
    if (!id || !ID.test(id)) return json(res, 404, { error: 'not found' });

    const metaRaw = await store.read(`decks/${id}/meta.json`, { fresh: true });
    let meta = null; try { meta = JSON.parse(metaRaw?.toString('utf8')); } catch {}
    if (!meta || meta.owner !== owner.id) return json(res, 404, { error: 'not found' });   // someone else's deck looks the same as no deck

    if (kind === 'asset' && m === 'PUT') return await putAsset(store, id, aid, req, res, owner);
    if (kind === 'share' && m === 'POST') return await share(store, id, meta, req, res, owner);
    if (!kind && m === 'PUT') return await publish(store, id, meta, req, res, owner);
    if (!kind && m === 'DELETE') {
      const files = await store.list(`decks/${id}/`);
      await store.del([...files.map((f) => f.pathname), `owners/${owner.id}/${id}`]);
      return json(res, 200, { ok: true });
    }
    if (!kind && m === 'GET') return json(res, 200, { id, url: deckUrl(id), published: !!meta.published });
    return json(res, 405, { error: 'method' });
  } catch (e) {
    if (e?.status) return json(res, e.status, { error: e.message });
    console.error('decks error', e?.code || e?.message || 'unknown');
    return json(res, e?.code === 'NO_BLOB' || e?.code === 'NO_SECRET' ? 503 : 502, { error: 'unavailable' });
  }
}

async function putAsset(store, id, aid, req, res, owner) {
  if (!rate('a:' + owner.id, 600, 3600_000)) return json(res, 429, { error: 'slow down' });
  if (!AID.test(aid || '')) return json(res, 400, { error: 'asset id' });
  const buf = Buffer.isBuffer(req.body) ? req.body : null;
  if (!buf || !buf.length) return json(res, 400, { error: 'empty' });
  if (buf.length > LIMITS.asset) return json(res, 413, { error: 'Image too large (4 MB max per slide).' });
  const kind = sniffImage(buf);
  if (!kind) return json(res, 415, { error: 'Not an image.' });
  const files = await store.list(`decks/${id}/`);
  const path = `decks/${id}/a/${aid}.${kind.ext}`;
  const twins = files.filter((f) => f.pathname.startsWith(`decks/${id}/a/${aid}.`));   // this asset id under any extension
  if (files.filter((f) => !twins.includes(f)).reduce((n, f) => n + f.size, 0) + buf.length > LIMITS.bytes) return json(res, 413, { error: `Decks can be up to ${LIMITS.bytes / 1048576} MB.` });
  if (!twins.length && files.filter((f) => f.pathname.includes('/a/')).length >= LIMITS.slides + 10) return json(res, 413, { error: 'Too many images.' });
  const url = await store.put(path, buf, { contentType: kind.type, cache: 31536000 });
  const extra = twins.filter((f) => f.pathname !== path).map((f) => f.pathname);   // one asset id, one file
  if (extra.length) await store.del(extra);
  return json(res, 200, { url });
}

async function publish(store, id, meta, req, res, owner) {
  if (!rate('p:' + owner.id, 120, 3600_000)) return json(res, 429, { error: 'slow down' });
  const body = readBody(req, LIMITS.json + 2000);
  if (!body) return json(res, 400, { error: 'Deck JSON missing or too large.' });
  const deck = sanitizeDeck(body.deck, { id, base: store.base });
  const files = await store.list(`decks/${id}/`);
  const used = new Set(Object.values(deck.assets).map((a) => a.url.slice(store.base.length)));
  const stale = files.filter((f) => f.pathname.startsWith(`decks/${id}/a/`) && !used.has(f.pathname));
  const bytes = files.filter((f) => !stale.includes(f)).reduce((n, f) => n + f.size, 0);
  if (bytes > LIMITS.bytes) return json(res, 413, { error: `Decks can be up to ${LIMITS.bytes / 1048576} MB.` });
  await store.put(`decks/${id}/deck.json`, JSON.stringify(deck), { contentType: 'application/json', cache: 60 });
  await store.put(`decks/${id}/meta.json`, JSON.stringify({ ...meta, published: Date.now() }), { contentType: 'application/json', cache: 60 });
  await store.del(stale.map((f) => f.pathname));
  json(res, 200, { id, url: deckUrl(id), bytes });
  // the first publish only (meta.published was unset): tell the owner where it lives. After the response, so it never slows publishing.
  if (!meta.published && rate('m:' + owner.id, LIVE_MAILS_PER_HOUR, 3600_000)) {
    const cover = deck.og && deck.assets[deck.og]?.url;   // already checked to be one of this deck's own images
    const work = sendMail({ to: owner.email, ...liveEmail({ title: deck.title, slides: deck.slides.length, url: deckUrl(id), cover }) }).catch((e) => console.error('mail error', e?.message));
    waitUntil(work);
    await work;   // locally (no Vercel runtime) this keeps the work attached to the request; the response is already sent
  }
}

/* POST /api/decks/:id/share { emails: [..], note? } -> { accepted: [..], rejected: n }. One email per recipient, sent after the response.
   Nothing about recipients is stored anywhere (the browser keeps its own "shared with" list) and no address is logged. */
async function share(store, id, meta, req, res, owner) {
  if (!meta.published) return json(res, 409, { error: 'Publish the deck first.' });
  if (!rate('s:' + owner.id, 30, 3600_000) || !rate('si:' + clientIp(req), 60, 3600_000)) return json(res, 429, { error: 'slow down' });
  const body = readBody(req, 4000);
  if (!body || !Array.isArray(body.emails)) return json(res, 400, { error: 'Add at least one email address.' });
  if (body.emails.length > SHARE.perSend * 3) return json(res, 400, { error: `Share with up to ${SHARE.perSend} people at a time.` });
  const seen = new Set(), accepted = []; let rejected = 0;
  for (const raw of body.emails) {
    const e = typeof raw === 'string' ? normEmail(raw) : '';
    if (!e || !validEmail(e) || /[\u0000-\u001f\u007f]/.test(e)) { rejected++; continue; }
    if (seen.has(e)) continue;   // a repeat is not an error, it just counts once
    seen.add(e); accepted.push(e);
  }
  if (!accepted.length) return json(res, 400, { error: 'Those do not look like email addresses.' });
  if (accepted.length > SHARE.perSend) return json(res, 400, { error: `Share with up to ${SHARE.perSend} people at a time.` });
  if (!spend([['sh:' + owner.id, SHARE.ownerHour, 3600_000], ['sd:' + owner.id, SHARE.ownerDay, 86400_000], ['sg', SHARE.globalHour, 3600_000]], accepted.length)) return json(res, 429, { error: 'You have shared a lot just now. Try again later.' });
  let d = null; try { d = JSON.parse((await store.read(`decks/${id}/deck.json`, { fresh: true }))?.toString('utf8')); } catch {}
  if (!d) return json(res, 409, { error: 'Publish the deck first.' });
  const note = cleanNote(body.note), url = deckUrl(id);
  const cover = d.og && d.assets?.[d.og]?.url;
  const base = FROM_NOREPLY(), addr = /<([^<>\s]+)>/.exec(base)?.[1] || base;
  const from = `${viaName(owner.email)} <${addr}>`;
  json(res, 200, { accepted, rejected });
  const work = (async () => {
    for (const to of accepted) {
      try { await sendMail({ to, from, replyTo: owner.email, ...inviteEmail({ owner: owner.email, title: d.title, slides: d.slides?.length || 0, url, cover, note }) }); }
      catch (e) { console.error('share mail error', e?.message); }   // never the address
    }
  })();
  waitUntil(work);
  await work;   // locally this keeps the work attached to the request; the response is already sent
}

async function list(store, owner, res) {
  const entries = (await store.list(`owners/${owner.id}/`)).slice(0, MAX_DECKS);
  const rows = await Promise.all(entries.map(async (e) => {
    const id = e.pathname.split('/').pop();
    if (!ID.test(id)) return null;
    const [raw, meta] = await Promise.all([store.read(`decks/${id}/deck.json`, { fresh: true }), store.read(`decks/${id}/meta.json`, { fresh: true })]);
    let d = null, mt = null; try { d = JSON.parse(raw?.toString('utf8')); } catch {} try { mt = JSON.parse(meta?.toString('utf8')); } catch {}
    if (!mt || mt.owner !== owner.id) return null;
    return { id, title: typeof d?.title === 'string' ? d.title : 'Untitled deck', updated: mt.published || mt.created || 0, url: deckUrl(id), published: !!d };
  }));
  return json(res, 200, { decks: rows.filter(Boolean).sort((a, b) => b.updated - a.updated) });
}

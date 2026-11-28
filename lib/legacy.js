/* Decks published before accounts (public Blob store: decks/<id>/{meta.json,deck.json,a/*}, owners/<ownerId>/<id>) move into the
   owner's account the first time they sign in: same id (so the /d/<id> link is unchanged), general access "Anyone with the link",
   images re-stored privately under their content hash. The public copies are deleted only after the new copy is complete, so
   a deck going private later can never still be readable from the old public store. Until the owner signs in, /d/<id> falls
   back to the public copy (api/d.js), so no link breaks. Idempotent and safe to run twice at once (the deck row is the lock). */
import { createHash } from 'node:crypto';
import { getStore, blobConfigured, getPrivate } from './blob.js';
import { ownerId } from './http.js';
import { db } from './db.js';
import { cleanDeck } from '../public/js/player/schema.js';
import { sniffImage, cloudDeck } from './deckfmt.js';
import { applyJson, newDoc, Y } from '../public/js/doc/ydeck.js';
import { ID, coverOf, refsOf, previewOf } from './decks.js';

export async function migrateLegacy(user) {
  if (!blobConfigured() || !user?.owner) return { moved: 0 };
  const q = await db();
  const [u] = await q`SELECT legacy_checked_at FROM users WHERE id = ${user.id}`;
  if (u?.legacy_checked_at) return { moved: 0 };
  const pub = getStore(), priv = getPrivate(), oid = ownerId(user.email);
  let moved = 0, failed = 0;
  for (const e of await pub.list(`owners/${oid}/`)) {
    const id = e.pathname.split('/').pop();
    if (!ID.test(id)) continue;
    try { if (await moveOne(q, pub, priv, user, oid, id)) moved++; } catch (err) { failed++; console.error('legacy deck error', err?.message); }
  }
  if (!failed) await q`UPDATE users SET legacy_checked_at = now() WHERE id = ${user.id}`;   // a failure leaves it unset: the next sign-in or list tries again
  return { moved, failed };
}

async function moveOne(q, pub, priv, user, oid, id) {
  const [exists] = await q`SELECT owner_id FROM decks WHERE id = ${id}`;
  let meta = null; try { meta = JSON.parse((await pub.read(`decks/${id}/meta.json`, { fresh: true }))?.toString('utf8')); } catch {}
  if (!meta || meta.owner !== oid) return false;   // not this owner's deck (or no longer there)
  if (exists) {
    // moved already. If taking the public copy down failed last time, this is the retry: it must still happen (the copy would stay
    // readable for good, whatever the deck's access is now), but only for the owner it belongs to
    if (exists.owner_id === user.id) await takeDown(pub, oid, id);
    return false;
  }
  let raw = null; try { raw = JSON.parse((await pub.read(`decks/${id}/deck.json`, { fresh: true }))?.toString('utf8')); } catch {}
  if (!raw) return false;   // never published: the daily cleanup owns those
  const base = `${pub.base}decks/${id}/a/`;
  const d = cleanDeck(raw, { assetUrl: (u) => u.startsWith(base) && /^[A-Za-z0-9_-]+\.(webp|jpg|png)$/.test(u.slice(base.length)) });
  const map = {}, assets = {};
  for (const [aid, a] of Object.entries(d.assets)) {
    const buf = await pub.read(a.url.slice(pub.base.length));
    const kind = buf && sniffImage(buf);
    if (!kind) throw new Error('image unreadable');
    const hash = createHash('sha256').update(buf).digest('hex').slice(0, 32);
    await priv.put(`decks/${id}/a/${hash}.${kind.ext}`, buf, { contentType: kind.type });   // false when it is already there: fine
    map[aid] = hash; assets[hash] = { w: kind.w, h: kind.h, type: kind.type, size: buf.length };
  }
  const deck = cloudDeck({ ...d, og: d.og ? map[d.og] : undefined, assets, slides: d.slides.map((s) => (s.asset ? { ...s, asset: map[s.asset] } : s)) });
  const doc = newDoc(); applyJson(doc, deck, 'legacy');
  // the cover is the deck's real first image (its link-preview image when it has one), like every account deck
  const [row] = await q`INSERT INTO decks (id, owner_id, title, cover, slide_count, general_access, head_seq, refs, preview, created_at, updated_at)
    VALUES (${id}, ${user.id}, ${deck.title}, ${coverOf(deck)}, ${deck.slides.length}, 'link_view', 1, ${refsOf(deck)}, ${previewOf(deck)}, to_timestamp(${(meta.created || Date.now()) / 1000}), to_timestamp(${(meta.published || Date.now()) / 1000}))
    ON CONFLICT (id) DO NOTHING RETURNING id`;
  if (!row) return false;   // someone else is moving it right now
  try { await q`INSERT INTO deck_updates (deck_id, n, update, user_id) VALUES (${id}, 1, ${Buffer.from(Y.encodeStateAsUpdate(doc))}, ${user.id})`; }
  catch (e) { await q`DELETE FROM decks WHERE id = ${id}`; throw e; }
  // the new copy is complete: take the old public one down
  await takeDown(pub, oid, id);
  return true;
}
const takeDown = async (pub, oid, id) => pub.del([...(await pub.list(`decks/${id}/`)).map((f) => f.pathname), `owners/${oid}/${id}`]);

/* Account decks: access rules, the Yjs update log (validate, append, compact) and members.

   Access matrix (the only place it is decided; every route calls access()):
     owner   everything: content, sharing (members, general access), delete
     edit    read + write content (updates, images); cannot change sharing, members or delete
     view    read only (the viewer page /d/<id>)
     none    anonymous or signed-in without access: read only when general_access = 'link_view', otherwise the deck does not exist
   A caller that gets null from access() answers 404, so a deck you cannot see looks exactly like no deck. */
import { randomBytes } from 'node:crypto';
import { db, bytes } from './db.js';
import { Y, docFromState, docToJson, checkShape } from '../public/js/doc/ydeck.js';
import { cloudDeck, extOf, ASSET_ID } from './deckfmt.js';
import { LIMITS, STEP_KINDS } from '../public/js/player/schema.js';
import { getPrivate } from './blob.js';
import { purgeDeckCache } from './cdn.js';
import { tell } from './pubsub.js';
import { effectsJson } from './effects.js';

export const ID = /^[A-Za-z0-9_-]{16}$/;
export const newId = () => randomBytes(12).toString('base64url');   // 96 random bits: 16 characters
export const MAX_DECKS = 200, MAX_MEMBERS = 100;
export const UPDATE_MAX = 1024 * 1024;             // one update
export const DECK_MAX = 6 * 1024 * 1024;           // snapshot + all updates of a deck
export const COMPACT = { updates: 200, bytes: 1024 * 1024 };   // folded into a snapshot after this many updates / bytes SINCE the last snapshot
const err = (status, message) => Object.assign(new Error(message), { status });

/* ---------------- access ---------------- */
export async function getDeck(id, user) {
  if (!ID.test(id || '')) return null;
  const q = await db();
  const email = user?.email || '';
  const [d] = await q`SELECT d.*, o.email AS owner_email, o.name AS owner_name,
      (SELECT m.role FROM deck_members m WHERE m.deck_id = d.id AND m.email = ${email}) AS member_role,
      (SELECT m.seen_at IS NOT NULL FROM deck_members m WHERE m.deck_id = d.id AND m.email = ${email}) AS member_seen,
      COALESCE((SELECT s.ask_email FROM deck_settings s WHERE s.deck_id = d.id), false) AS ask_email_main
    FROM decks d JOIN users o ON o.id = d.owner_id WHERE d.id = ${id} AND d.deleted_at IS NULL`;
  return d || null;
}
/* The first time an invited person deliberately opens the deck (the /d/ page rendered for them, or the editor loading it: GET /api/decks/:id): from then on the people
   who share it see their name (listMembers). NOT called for images, the stream, view tracking or re-checks, so a redirect to one of those cannot trigger it. Once per member. */
export async function markSeen(deck, user) {
  if (!deck?.member_role || deck.member_seen !== false || !user?.email) return;
  const q = await db();
  try { await q`UPDATE deck_members SET seen_at = now() WHERE deck_id = ${deck.id} AND email = ${user.email} AND seen_at IS NULL`; } catch { /* the name just shows later */ }
}
/* Owner powers (sharing, members, delete, invites) need an address that is still allowed to own decks (user.owner: on
   ALLOWED_OWNERS or SIGNUP=open). A de-listed owner who can still sign in (an invite to somebody else's deck: user.invited) keeps
   read and edit on the decks they made, and nothing else; with no invite they lose them like any stranger (the session stays). */
export function access(deck, user) {
  if (!deck) return null;
  // taken down by the operator (lib/adminactions.js): only the owner still reaches it, and only to read (the viewer page shows them why); nobody else, whatever the link or the invite says
  if (deck.taken_down_at) return user && deck.owner_id === user.id ? 'view' : null;
  if (user && deck.owner_id === user.id) { if (user.owner) return 'owner'; if (user.invited) return 'edit'; return deck.general_access === 'link_view' ? 'view' : null; }
  if (user && deck.member_role) return deck.member_role;   // 'edit' | 'view'
  if (deck.general_access === 'link_view') return 'view';
  return null;
}
export const canWrite = (role) => role === 'owner' || role === 'edit';
/* a member of the deck (its owner, an invited person) as opposed to a stranger who only has the link */
export const isMember = (deck, user) => !!user && (deck.owner_id === user.id || !!deck.member_role);

/* ---------------- the update log ----------------
   Every row has n, its position in this deck's log, handed out by the compare-and-append below while it holds the deck row's
   lock (decks.head_seq is the highest n). So positions are gapless per deck, commit in order, and readers that ask for "n > since"
   can never skip a row that commits late (the bigserial seq could: ids are handed out before the commit). */
export async function loadState(id) {
  const q = await db();
  // one statement = one snapshot of the database: the snapshot row and the rows after it always belong together
  const rows = await q`SELECT 's' AS k, upto_seq AS n, state AS d FROM deck_snapshots WHERE deck_id = ${id}
    UNION ALL SELECT 'u', n, update FROM deck_updates WHERE deck_id = ${id} AND n > COALESCE((SELECT upto_seq FROM deck_snapshots WHERE deck_id = ${id}), 0)`;
  const snapRow = rows.find((r) => r.k === 's');
  const ups = rows.filter((r) => r.k === 'u').sort((x, y) => Number(x.n) - Number(y.n));
  const snap = snapRow ? { upto: Number(snapRow.n), state: bytes(snapRow.d) } : null;
  const bufs = ups.map((r) => bytes(r.d));
  const doc = docFromState(snap?.state || null, bufs);
  return { doc, snap, rows: ups.map((r, i) => ({ n: Number(r.n), size: bufs[i].length })), head: ups.length ? Number(ups[ups.length - 1].n) : snap?.upto || 0 };
}

/* Everything a client needs to catch up from `since`: one merged update (snapshot and later updates merged) and the position to
   ask from next time. `head` is decks.head_seq from the row the route already loaded: a client that is up to date costs no query. */
export async function updatesSince(id, since, head) {
  const floor = Math.max(since, 0);
  if (head != null && floor >= Number(head)) return { seq: Number(head), update: null };
  const q = await db();
  const rows = await q`SELECT 's' AS k, upto_seq AS n, state AS d FROM deck_snapshots WHERE deck_id = ${id} AND upto_seq > ${floor}::bigint
    UNION ALL SELECT 'u', n, update FROM deck_updates WHERE deck_id = ${id} AND n > GREATEST(${floor}::bigint, COALESCE((SELECT upto_seq FROM deck_snapshots WHERE deck_id = ${id}), 0))`;
  const parts = [...rows.filter((r) => r.k === 's'), ...rows.filter((r) => r.k === 'u').sort((x, y) => Number(x.n) - Number(y.n))];
  const seq = Math.max(floor, ...rows.map((r) => Number(r.n)));
  return { seq, update: parts.length ? Buffer.from(Y.mergeUpdates(parts.map((r) => bytes(r.d)))) : null };
}

/* The rows after `since`, one by one with who wrote each (for the live stream), or one merged update when compaction folded some
   of them into a snapshot meanwhile ({ merged: true }, no author). `seq` is the position reached. */
export async function rowsSince(id, since) {
  const floor = Math.max(since, 0);
  const q = await db();
  const rows = await q`SELECT 's' AS k, upto_seq AS n, state AS d, NULL::uuid AS u FROM deck_snapshots WHERE deck_id = ${id} AND upto_seq > ${floor}::bigint
    UNION ALL SELECT 'u', n, update, user_id FROM deck_updates WHERE deck_id = ${id} AND n > GREATEST(${floor}::bigint, COALESCE((SELECT upto_seq FROM deck_snapshots WHERE deck_id = ${id}), 0))`;
  if (!rows.length) return { seq: floor, items: [] };
  const sorted = [...rows.filter((r) => r.k === 's'), ...rows.filter((r) => r.k === 'u').sort((x, y) => Number(x.n) - Number(y.n))];
  const seq = Math.max(floor, ...rows.map((r) => Number(r.n)));
  if (rows.some((r) => r.k === 's')) return { seq, items: [{ n: seq, d: Buffer.from(Y.mergeUpdates(sorted.map((r) => bytes(r.d)))), by: null, merged: true }] };
  return { seq, items: sorted.map((r) => ({ n: Number(r.n), d: bytes(r.d), by: r.u || null })) };
}

/* What a deck is shown as in lists when it has no cover image: the first statement slide, small, in the deck's own theme (or the
   title in type). Only validated colours, a theme font name and a few short lines. */
export function previewOf(clean) {
  const st = clean.slides.find((x) => x.type === 'statement' && x.lines?.length);
  const th = st?.theme || clean.theme;
  const lines = st ? st.lines.slice(0, 3).map((l) => [...l].slice(0, 60).join('')) : [];
  return JSON.stringify({ bg: th.bg, ink: th.ink, accent: th.accent, font: th.font, lines, align: st?.align === 'center' ? 'center' : 'left' });
}
/* the images the document uses (slides and link preview): the only ones the proxy serves and the only ones the quota counts */
export const refsOf = (clean) => [...new Set([...clean.slides.map((x) => x.asset).filter(Boolean), ...(clean.og ? [clean.og] : [])])].filter((h) => ASSET_ID.test(h)).sort().join(' ');
/* the ids of the slides the player plays (images and statements), in order, space separated: mirrored on the deck row like refs, so a viewer's visit needs no read of the document */
export const playIds = (clean) => clean.slides.filter((x) => x.type === 'image' || x.type === 'statement').map((x) => x.id).join(' ');
export async function ensureSlideIds(deck) {
  if (deck.slide_ids != null) return deck.slide_ids ? deck.slide_ids.split(' ') : [];
  const st = await loadState(deck.id);
  const ids = playIds(cloudDeck(docToJson(st.doc)));
  const q = await db();
  await q`UPDATE decks SET slide_ids = ${ids} WHERE id = ${deck.id} AND slide_ids IS NULL`;
  return ids ? ids.split(' ') : [];
}
export const refList = (deck) => String(deck.refs || '').split(' ').filter(Boolean);
export function coverOf(clean) {
  const first = clean.slides.find((x) => x.type === 'image');
  const og = clean.og && clean.assets[clean.og] ? clean.og : first?.asset;
  return og && clean.assets[og] ? `${og}.${extOf(clean.assets[og].type)}` : null;
}
/* decks made before the mirrored columns existed have refs = NULL: work it out once from the document and keep it */
export async function ensureRefs(deck) {
  if (deck.refs != null) return refList(deck);
  const st = await loadState(deck.id);
  const clean = cloudDeck(docToJson(st.doc));
  const q = await db();
  await q`UPDATE decks SET refs = ${refsOf(clean)}, cover = COALESCE(cover, ${coverOf(clean)}), preview = COALESCE(preview, ${previewOf(clean)}) WHERE id = ${deck.id} AND refs IS NULL`;
  return refsOf(clean).split(' ').filter(Boolean);
}

/* What an update is allowed to be: apply it to the deck's current state on a throw-away document, then refuse it unless the
   result is complete (no missing history), strictly well formed (the raw structure too, see checkShape), a valid deck once
   cleaned, small enough for what it says (no hidden bulk), and every image it names is really stored. The result is therefore
   always a deck the viewer and the editor can open. */
export const HIDDEN = { ratio: 3, slack: 64 * 1024 };
async function validate(doc, update, deckId, priv) {
  try { return await validate_(doc, update, deckId, priv); }
  catch (e) { if (e?.status) throw e; throw err(400, 'That update is not a valid deck.'); }   // a hostile document can make Yjs itself throw
}
async function validate_(doc, update, deckId, priv) {
  const before = docToJson(doc);
  try { Y.applyUpdate(doc, update); } catch { throw err(400, 'That update could not be read.'); }
  if (doc.store.pendingStructs || doc.store.pendingDs) throw err(409, 'That update depends on changes the server does not have.');
  checkShape(doc);
  const json = docToJson(doc);
  let clean; try { clean = cloudDeck(json); } catch (e) { throw err(400, e.message); }
  const size = JSON.stringify(clean).length;
  if (size > LIMITS.json) throw err(413, 'This deck is too large.');
  // a deck is exactly what cleanDeck would keep: anything it would silently drop or clamp means the update was not well formed
  if (clean.slides.length !== json.slides.length || Object.keys(clean.assets).length !== Object.keys(json.assets).length) throw err(400, 'That deck is not valid.');
  if (Object.keys(clean.imports || {}).length !== Object.keys(json.imports || {}).length) throw err(400, 'That deck carries import details that are not valid.');
  json.slides.forEach((sl, i) => {
    const c = clean.slides[i];
    if ((sl.src ?? null) !== (c.src ?? null) || (sl.page ?? null) !== (c.page ?? null) || (sl.lo ?? null) !== (c.lo ?? null)) throw err(400, 'A slide carries import details that are not valid.');
    if ((sl.hotspots?.length || 0) !== (c.hotspots?.length || 0)) throw err(400, 'A link on a slide is not allowed (only http, https and mailto).');
    if ((sl.steps?.length || 0) !== c.steps.length || (sl.steps || []).some((st) => !STEP_KINDS.includes(st.kind))) throw err(400, 'A step on a slide is not valid.');
    // a count-up's numbers are exactly what cleanDeck keeps (nothing clamped or defaulted behind the author's back). A stamp's over-long text
    // or a count left on a step that is no longer a count-up is NOT refused: two editors can produce those by merging concurrent edits, and a
    // refusal would block that editor's sync; every reader trims them through cleanDeck anyway (and HIDDEN caps the dead weight).
    (sl.steps || []).forEach((st, k) => {
      const cs = c.steps[k], rc = st.count;
      if (rc !== undefined && cs.kind === 'countup' && (!cs.count || !rc || typeof rc !== 'object' || Object.entries(rc).some(([f, v]) => cs.count[f] !== v))) throw err(400, 'A count-up step has numbers that are not valid.');
    });
  });
  if (new Set(json.slides.map((s) => s.id)).size !== json.slides.length) throw err(409, 'duplicate slide id');
  // the stored bytes may not be much more than the deck says: whatever else a document carries is dead weight that would be kept for good
  if (Y.encodeStateAsUpdate(doc).length > HIDDEN.ratio * size + HIDDEN.slack) throw err(413, 'That deck carries much more data than it shows.');
  const known = new Set(Object.keys(before.assets));
  for (const [aid, a] of Object.entries(json.assets)) {
    if (!ASSET_ID.test(aid)) throw err(400, 'Images must be stored by content hash.');
    if (known.has(aid) && before.assets[aid].type === a.type) continue;
    if (!(await priv.has(`decks/${deckId}/a/${aid}.${extOf(a.type)}`))) throw err(409, 'asset missing');
  }
  return clean;
}

/* The compare-and-append, one statement: it takes the deck row's lock, moves head_seq from `head` to head + 1 only if it still
   is `head`, and inserts the row at the new position in the same statement, together with what the deck row mirrors (title,
   cover, slide count, referenced images, preview). Two writers that validated against the same head cannot both commit: the second
   waits for the first's lock, sees the new head_seq and changes nothing. Returns the new position, or null (lost: re-validate). */
export async function commitUpdate(deckId, head, update, userId, clean) {
  const q = await db();
  const [r] = await q`WITH h AS (
      UPDATE decks SET head_seq = head_seq + 1, title = ${clean.title}, cover = ${coverOf(clean)}, slide_count = ${clean.slides.length}, refs = ${refsOf(clean)}, preview = ${previewOf(clean)}, slide_ids = ${playIds(clean)}, effects = ${effectsJson(clean)}::jsonb, updated_at = now()
      WHERE id = ${deckId} AND head_seq = ${head}::bigint AND deleted_at IS NULL AND taken_down_at IS NULL RETURNING head_seq),
    a AS (INSERT INTO activity_days (user_id, day, kind) SELECT ${userId}::uuid, (now() AT TIME ZONE 'utc')::date, 'made' FROM h WHERE ${userId}::uuid IS NOT NULL ON CONFLICT DO NOTHING)
    INSERT INTO deck_updates (deck_id, n, update, user_id) SELECT ${deckId}::text, h.head_seq, ${update}::bytea, ${userId}::uuid FROM h RETURNING n`;
  return r ? Number(r.n) : null;
}

/* Append a client update: validate against the current state, then commitUpdate(); when another writer got there first, start over. */
export async function appendUpdate(deck, user, update) {
  if (deck.taken_down_at) throw err(403, 'This deck is not available.');
  if (!update.length || update.length > UPDATE_MAX) throw err(413, 'That update is too large.');
  const priv = getPrivate();
  for (let attempt = 0; attempt < 5; attempt++) {
    const st = await loadState(deck.id);
    const logBytes = st.rows.reduce((n, r) => n + r.size, 0);   // what compaction would fold away: the rows since the last snapshot only
    if ((st.snap?.state.length || 0) + logBytes + update.length > DECK_MAX) throw err(413, 'This deck has reached its size limit.');
    const clean = await validate(st.doc, update, deck.id, priv);
    const n = await commitUpdate(deck.id, st.head, update, user.id, clean);
    if (n == null) continue;
    await tell(deck.id, { t: 'u', n });   // the live streams read the row back by position; nothing of the document travels
    if (st.rows.length + 1 > COMPACT.updates || logBytes + update.length > COMPACT.bytes) await compact(deck.id).catch((e) => console.error('compact error', e?.message));
    return { seq: n, renamed: clean.title !== deck.title };
  }
  throw err(409, 'busy');
}

/* Fold the log into a snapshot at `head` (what loadState saw). The same statement takes the deck row's lock and goes ahead only
   while head_seq still is `head`: a row appended after the state was read changes head_seq, so a snapshot can never cover a row
   it did not include, and the delete only removes rows up to that position. Readers are correct at every moment. */
export async function compactAt(id, head, state) {
  const q = await db();
  const r = await q`WITH h AS (UPDATE decks SET head_seq = head_seq WHERE id = ${id} AND head_seq = ${head}::bigint RETURNING head_seq),
      s AS (INSERT INTO deck_snapshots (deck_id, upto_seq, state) SELECT ${id}::text, h.head_seq, ${state}::bytea FROM h
        ON CONFLICT (deck_id) DO UPDATE SET upto_seq = EXCLUDED.upto_seq, state = EXCLUDED.state, created_at = now() WHERE deck_snapshots.upto_seq < EXCLUDED.upto_seq RETURNING 1)
    DELETE FROM deck_updates WHERE deck_id = ${id} AND n <= ${head}::bigint AND EXISTS (SELECT 1 FROM h) RETURNING 1`;
  return r.length > 0;
}
export async function compact(id) {
  const st = await loadState(id);
  if (!st.rows.length) return false;
  return compactAt(id, st.head, Buffer.from(Y.encodeStateAsUpdate(st.doc)));
}

/* The current deck as JSON (from snapshot + updates). */
export async function deckJson(id) { return docToJson((await loadState(id)).doc); }

/* ---------------- listing ---------------- */
const coverUrl = (id, cover) => (cover ? `/api/a/${id}/${cover}` : null);
const previewJson = (p) => { try { const o = JSON.parse(p); return o && typeof o === 'object' ? o : null; } catch { return null; } };
export const card = (r) => ({ id: r.id, title: r.title, cover: coverUrl(r.id, r.cover), preview: r.cover ? null : previewJson(r.preview), slides: r.slide_count, updated: new Date(r.updated_at).getTime(), access: r.role, general: r.general_access, owner: r.owner_email, shared: !!Number(r.members || 0) || r.general_access === 'link_view', ...(r.taken_down_at ? { takenDown: true } : {}) });

export async function listDecks(user, scope) {
  const q = await db();
  if (scope === 'shared') {
    return (await q`SELECT d.*, m.role, o.email AS owner_email, 0 AS members FROM deck_members m JOIN decks d ON d.id = m.deck_id JOIN users o ON o.id = d.owner_id
      WHERE m.email = ${user.email} AND d.deleted_at IS NULL AND d.taken_down_at IS NULL AND d.owner_id <> ${user.id} ORDER BY d.updated_at DESC LIMIT 200`).map(card);
  }
  const role = user.owner ? 'owner' : user.invited ? 'edit' : null;   // a de-listed owner keeps their decks (no owner powers) only while invited
  if (!role) return [];
  return (await q`SELECT d.*, ${role}::text AS role, o.email AS owner_email, (SELECT count(*) FROM deck_members m WHERE m.deck_id = d.id) AS members
    FROM decks d JOIN users o ON o.id = d.owner_id WHERE d.owner_id = ${user.id} AND d.deleted_at IS NULL ORDER BY d.updated_at DESC LIMIT ${MAX_DECKS}`).map(card);
}

export async function createDeck(user, { id = newId(), generalAccess = 'restricted', title = 'Untitled deck' } = {}) {
  const q = await db();
  const [n] = await q`SELECT count(*) AS n FROM decks WHERE owner_id = ${user.id} AND deleted_at IS NULL`;
  if (Number(n.n) >= MAX_DECKS) throw err(429, `You can have up to ${MAX_DECKS} decks.`);
  const [r] = await q`INSERT INTO decks (id, owner_id, title, general_access) VALUES (${id}, ${user.id}, ${title}, ${generalAccess}) ON CONFLICT (id) DO NOTHING RETURNING id`;
  // the account's default view-email mode (Profile) becomes this deck's own; the built-in default needs no row
  if (r) await q`INSERT INTO deck_settings (deck_id, notify, notify_mode) SELECT ${id}::text, notify_default <> 'off', notify_default FROM users WHERE id = ${user.id} AND notify_default <> 'links' ON CONFLICT (deck_id) DO NOTHING`;
  if (r) await q`INSERT INTO activity_days (user_id, day, kind) VALUES (${user.id}, (now() AT TIME ZONE 'utc')::date, 'made') ON CONFLICT DO NOTHING`;
  return r ? id : null;
}

/* ---------------- members ---------------- */
/* Who has access. No "has an account" flag: it would tell the owner whether an address they typed is registered. For the same reason a member's name is
   given only once that person has opened the deck (seen_at): until then, and for an address with no account, only the email. */
export async function listMembers(id) {
  const q = await db();
  return (await q`SELECT m.email, m.role, CASE WHEN m.seen_at IS NOT NULL THEN u.name END AS name FROM deck_members m LEFT JOIN users u ON u.email = m.email WHERE m.deck_id = ${id} ORDER BY m.created_at`)
    .map((m) => ({ email: m.email, role: m.role, ...(m.name ? { name: m.name } : {}) }));
}
/* add or change people; returns the rows that are new or changed (the ones worth an email) */
export async function upsertMembers(deck, owner, emails, role) {
  const q = await db();
  const [n] = await q`SELECT count(*) AS n FROM deck_members WHERE deck_id = ${deck.id}`;
  const existing = new Map((await listMembers(deck.id)).map((m) => [m.email, m.role]));
  const fresh = emails.filter((e) => !existing.has(e));
  if (Number(n.n) + fresh.length > MAX_MEMBERS) throw err(400, `A deck can be shared with up to ${MAX_MEMBERS} people.`);
  const changed = [];
  for (const email of emails) {
    if (email === deck.owner_email) continue;   // the owner already has everything
    const [u] = await q`SELECT id FROM users WHERE email = ${email}`;
    await q`INSERT INTO deck_members (deck_id, email, user_id, role, invited_by) VALUES (${deck.id}, ${email}, ${u?.id || null}, ${role}, ${owner.id})
      ON CONFLICT (deck_id, email) DO UPDATE SET role = EXCLUDED.role`;
    if (existing.get(email) !== role) changed.push(email);
  }
  if (changed.length) await tell(deck.id, { t: 'a' });
  return changed;
}
export async function setMemberRole(id, email, role) {
  const q = await db();
  const ok = (await q`UPDATE deck_members SET role = ${role} WHERE deck_id = ${id} AND email = ${email} RETURNING email`).length > 0;
  if (ok) await tell(id, { t: 'a' });   // live streams of this deck re-check access now
  return ok;
}
export async function removeMember(id, email) {
  const q = await db();
  const gone = (await q`DELETE FROM deck_members WHERE deck_id = ${id} AND email = ${email} RETURNING email`).length > 0;
  if (gone) { await purgeDeckCache(id); await tell(id, { t: 'a' }); }
  return gone;
}

/* ---------------- delete ---------------- */
export async function softDelete(id) {
  const q = await db();
  await q`UPDATE decks SET deleted_at = now() WHERE id = ${id}`;
  await q`DELETE FROM visits WHERE deck_id = ${id}`;   // a deleted deck takes its viewer analytics with it (visit_slides cascade; the rest goes with the row at purge)
  await q`DELETE FROM view_notices WHERE deck_id = ${id}`;
  await purgeDeckCache(id); await tell(id, { t: 'a' });
}
/* hard delete (daily cleanup, a week after the owner deleted it): rows, then the images */
export async function purgeDeck(id) {
  const q = await db(), priv = getPrivate();
  await priv.del((await priv.list(`decks/${id}/`)).map((f) => f.pathname));
  await q`DELETE FROM decks WHERE id = ${id}`;
}

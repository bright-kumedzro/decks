/* Housekeeping for the Blob store (run daily by api/cleanup.js):
   - a deck folder with no deck.json whose newest file is older than 24 h was never published (a failed upload): delete it,
     and its owner index entry
   - an owner index entry whose deck folder is gone, older than 24 h: delete it
   - single-use sign-in markers (auth/used/*) older than 24 h: delete them (the links expire after 15 minutes)
   Published decks are never touched. */
const DAY = 86400_000;

export async function cleanupOrphans(store, now = Date.now()) {
  const decks = new Map();   // id -> { files: [], newest }
  for (const f of await store.list('decks/')) {
    const id = f.pathname.split('/')[1];
    const d = decks.get(id) || { files: [], newest: 0, published: false };
    d.files.push(f.pathname); d.newest = Math.max(d.newest, f.uploadedAt ?? now);
    if (f.pathname === `decks/${id}/deck.json`) d.published = true;
    decks.set(id, d);
  }
  const del = [], out = { decks: 0, markers: 0, used: 0 };
  for (const [id, d] of decks) {
    if (d.published || now - d.newest < DAY) continue;
    del.push(...d.files); out.decks++;
    try {
      const meta = JSON.parse((await store.read(`decks/${id}/meta.json`, { fresh: true }))?.toString('utf8'));
      if (meta?.owner) del.push(`owners/${meta.owner}/${id}`);
    } catch { /* no readable meta: the index entry is swept below */ }
  }
  for (const f of await store.list('owners/')) {
    const id = f.pathname.split('/')[2];
    const gone = !decks.has(id) || (decks.get(id).files.every((p) => del.includes(p)));
    if (gone && now - (f.uploadedAt ?? now) >= DAY && !del.includes(f.pathname)) { del.push(f.pathname); out.markers++; }
  }
  for (const f of await store.list('auth/used/')) if (now - (f.uploadedAt ?? now) >= DAY) { del.push(f.pathname); out.used++; }
  await store.del([...new Set(del)]);
  return out;
}

/* Accounts: decks deleted more than a week ago are removed for good (rows and images); spent or expired sign-in rows, old
   sessions and stale rate-limit counters go too. */
import { db } from './db.js';
import { purgeDeck, ensureRefs, ID } from './decks.js';
import { sweepLimits } from './limits.js';
import { getPrivate, privateConfigured } from './blob.js';
import { ownerId } from './http.js';
import { backfillEffects } from './effects.js';
import { backfillActivity } from './backfill.js';
export async function cleanupAccounts() {
  const q = await db();
  const old = await q`SELECT id FROM decks WHERE deleted_at IS NOT NULL AND deleted_at < now() - interval '7 days'`;
  let decks = 0;
  for (const d of old) { try { await purgeDeck(d.id); decks++; } catch (e) { console.error('purge error', e?.message); } }
  const lt = (await q`DELETE FROM login_tokens WHERE expires_at < now() - interval '1 day' RETURNING 1`).length;
  const ss = (await q`DELETE FROM sessions WHERE expires_at < now() OR revoked_at < now() - interval '30 days' RETURNING 1`).length;
  await q`DELETE FROM auth_challenges WHERE expires_at < now()`;   // unused passkey challenges and spent Google states
  const visits = (await q`DELETE FROM visits WHERE started_at < now() - interval '12 months' RETURNING 1`).length;   // viewer analytics: 12 months (visit_slides cascade)
  await q`DELETE FROM view_notices WHERE day < current_date - 3`;
  // the security log: 24 months. The setting and the DELETE are one statement, so the append-only trigger lets exactly this through.
  const audit = (await q`WITH s AS (SELECT set_config('decks.audit_prune', 'on', true) AS v) DELETE FROM audit_log WHERE at < now() - interval '24 months' AND (SELECT count(*) FROM s WHERE v = 'on') = 1 RETURNING 1`).length;
  const events = (await q`DELETE FROM product_events WHERE at < now() - interval '24 months' RETURNING 1`).length;   // platform usage events: 24 months
  await q`DELETE FROM stream_conns WHERE expires_at < now()`;   // streams that died without saying goodbye
  // the admin dashboard's own records (lib/errlog.js, lib/cron.js, lib/mail.js, lib/adminactions.js)
  const emails = (await q`DELETE FROM email_log WHERE sent_at < now() - interval '90 days' RETURNING 1`).length;
  const crons = (await q`DELETE FROM cron_runs WHERE started_at < now() - interval '90 days' RETURNING 1`).length;
  const errors = (await q`DELETE FROM error_log WHERE at < now() - interval '30 days' RETURNING 1`).length;
  const reasons = (await q`DELETE FROM admin_access_reasons WHERE created_at < now() - interval '24 months' RETURNING 1`).length;   // the typed reasons for opening a deck: 24 months, like the security log rows they belong to
  const days = (await q`DELETE FROM activity_days WHERE day < (now() AT TIME ZONE 'utc')::date - 740 RETURNING 1`).length;
  let counted = 0; try { counted = await backfillEffects(200); } catch (e) { console.error('effects count error', e?.message); }   // decks made before their effects were counted: a few hundred a day until none are left
  let filled = 0; try { filled = (await backfillActivity({ batches: 25 })).batches; } catch (e) { console.error('activity backfill error', e?.message); }   // resumable, small batches (lib/backfill.js)
  return { purged: decks, visits, events, audit, filled, emails, crons, errors, reasons, days, counted, loginTokens: lt, sessions: ss, limits: await sweepLimits(), images: privateConfigured() ? await cleanupImages() : 0 };
}

/* Images in the private store that no deck uses: an upload nothing ever named (or that a deleted slide let go of) is deleted once
   it is 24 hours old, so editors cannot park data there and a removed slide's image does not linger. The 24 hours leave room for an
   upload that is still on its way in, and for undoing a delete. Folders of decks that do not exist (a failed move, a purged deck)
   go the same way. */
export async function cleanupImages(now = Date.now()) {
  const q = await db(), priv = getPrivate();
  const byDeck = new Map();
  for (const f of await priv.list('decks/')) { const [, id] = f.pathname.split('/'); if (!byDeck.has(id)) byDeck.set(id, []); byDeck.get(id).push(f); }
  const del = [];
  for (const [id, files] of byDeck) {
    if (!ID.test(id)) continue;
    const [d] = await q`SELECT id, refs FROM decks WHERE id = ${id}`;   // a deck in its week of soft delete still has its row
    let keep = null;
    if (d) { try { keep = new Set(await ensureRefs(d)); } catch (e) { console.error('refs error', e?.message); continue; } }
    for (const f of files) {
      if (now - (f.uploadedAt ?? now) < 86400_000) continue;
      const hash = f.pathname.split('/').pop().split('.')[0];
      if (!keep || !keep.has(hash)) del.push(f.pathname);
    }
  }
  await priv.del(del);
  return del.length;
}

/* Public copies of decks that now live in an account (a migration whose delete failed once and was never retried): when the deck id
   exists in `decks` and its owner is the one the public copy names, the public folder and the owner index entry go. */
export async function sweepMigrated(store) {
  const q = await db();
  const ids = new Set();
  for (const f of await store.list('decks/')) { const id = f.pathname.split('/')[1]; if (ID.test(id || '')) ids.add(id); }
  let n = 0;
  for (const id of ids) {
    const [row] = await q`SELECT o.email FROM decks d JOIN users o ON o.id = d.owner_id WHERE d.id = ${id}`;
    if (!row) continue;
    let meta = null; try { meta = JSON.parse((await store.read(`decks/${id}/meta.json`, { fresh: true }))?.toString('utf8')); } catch {}
    if (!meta || meta.owner !== ownerId(row.email)) continue;
    await store.del([...(await store.list(`decks/${id}/`)).map((f) => f.pathname), `owners/${meta.owner}/${id}`]);
    n++;
  }
  return n;
}

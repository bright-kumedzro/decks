/* Deleting an account for good (POST /api/auth/delete, lib/accountroutes.js; the caller has checked the typed address and a fresh sign-in).
   What goes: the decks the account OWNS (rows, update log, snapshots, links, settings, viewer analytics, and their images in the private
   Blob store), any pre-accounts public copy of its decks and its owner index in the public store (or the next sign-in with that address
   would bring them back), its sessions, passkeys, Pro list entry, unused sign-in codes, passkey challenges, live-stream slots, daily-summary
   rows, and the address on other people's decks (it stays out of their member lists and out of the viewer rows it typed at an email gate).
   What stays: decks other people own that this account was invited to (they keep them; their edits stay, no longer attributed), product
   usage counts (anonymous: user_id becomes NULL), the security log (the database trigger rewrites this account's rows to "deleted
   user #..." and writes account.deleted, see lib/db.js).
   ORDER (so a failure never leaves a half-deleted account):
     1. the pre-accounts public copies. They are what a new sign-in with this address would re-import (lib/legacy.js), so this must succeed:
        if the public store fails, the deletion is refused with a retryable error and NOTHING else has been touched (the step is idempotent).
     2. ONE database transaction. It locks the user row first (FOR UPDATE), so a deck created from another tab at the same moment either
        finishes before the lock and is deleted with the rest, or waits on the foreign key and fails once the user is gone: no deck can
        appear after the decks are deleted and make the final DELETE fail. A failure rolls everything back: the account is whole.
     3. only after the commit, best effort and after the response: the private Blob folders, the CDN copies and the live streams. A store
        that is down must not undo a deletion that already happened; folders left behind belong to decks that no longer exist, and the
        daily image cleanup (lib/cleanup.js cleanupImages) deletes those after 24 hours, which also covers a deck made during the race. */
import { db } from './db.js';
import { getPrivate, getStore, privateConfigured, blobConfigured } from './blob.js';
import { ownerId } from './http.js';
import { purgeDeckCache } from './cdn.js';
import { tell } from './pubsub.js';
import { audit } from './audit.js';

export async function deleteAccount(user, req) {
  const q = await db();
  const owned = (await q`SELECT id FROM decks WHERE owner_id = ${user.id}`).map((r) => r.id);
  const others = (await q`SELECT DISTINCT deck_id FROM deck_members WHERE email = ${user.email}`).map((r) => r.deck_id);

  // 1. the pre-accounts public copies: must succeed, or nothing is deleted (see above)
  if (blobConfigured()) {
    try {
      const pub = getStore(), oid = ownerId(user.email), entries = await pub.list(`owners/${oid}/`);
      for (const e of entries) {
        const id = e.pathname.split('/').pop();
        await pub.del([...(await pub.list(`decks/${id}/`)).map((f) => f.pathname), e.pathname]);
      }
    } catch (e) { console.error('account delete: public copies could not be removed, nothing deleted', e?.message); throw Object.assign(new Error('retry'), { status: 503, code: 'RETRY' }); }
  }

  // 2. the rows, all or nothing
  await audit(req, { action: 'account.deletion_started', targetKind: 'user', targetId: user.id, user });   // written first, so the trigger anonymises it with the rest
  const steps = [
    (t) => t`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`,   // a deck created meanwhile waits on this lock (foreign key) and then fails: none can appear after the next step
    (t) => t`DELETE FROM decks WHERE owner_id = ${user.id}`,   // deck_members, deck_updates, deck_snapshots, deck_links, deck_settings, link_opened, visits (+ visit_slides), view_notices follow
    (t) => t`DELETE FROM deck_members WHERE email = ${user.email}`,
    (t) => t`UPDATE deck_updates SET user_id = NULL WHERE user_id = ${user.id}`,
    (t) => t`UPDATE visits SET viewer_email = NULL WHERE viewer_email = ${user.email}`,
    (t) => t`DELETE FROM login_tokens WHERE email = ${user.email}`,
    (t) => t`DELETE FROM auth_challenges WHERE user_id = ${user.id}`,
    (t) => t`DELETE FROM stream_conns WHERE user_id = ${user.id}`,
    (t) => t`DELETE FROM users WHERE id = ${user.id}`,   // sessions, passkeys, pro_waitlist and digests_sent cascade; product_events.user_id and visits.user_id become NULL; the audit trigger runs here
  ];
  if (typeof q.transaction === 'function') await q.transaction((t) => steps.map((f) => f(t)));
  else for (const f of steps) await f(q);   // a stand-in without transactions

  // 3. after the commit, best effort: the files, the CDN copies and the live streams
  const after = (async () => {
    let queued = 0;
    if (privateConfigured()) {
      const priv = getPrivate();
      for (const id of owned) { try { await priv.del((await priv.list(`decks/${id}/`)).map((f) => f.pathname)); } catch (e) { queued++; console.error('account delete: blob cleanup left for the daily image cleanup', e?.message); } }
    }
    for (const id of owned) await purgeDeckCache(id).catch(() => {});
    for (const id of [...owned, ...others]) { try { await tell(id, { t: 'a' }); } catch { /* the periodic re-check catches up */ } }
    return queued;
  })().catch((e) => { console.error('account delete: cleanup error', e?.message); return 0; });
  return { decks: owned.length, after };
}

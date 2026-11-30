/* Names of accounts (users.name, users.name_set_at). The rules for a name are in public/js/doc/name.js, shared with the browser.
   A name is shown only to people who share a deck with you (Share, presence, Analytics for invited viewers) and in emails you trigger
   (an invitation you send, a view notice to the owner, your own passkey notice). Public /d/ pages never carry it.
   name_set_at is NULL until the person confirms a name (Continue with Google with a usable name, the sign-up step, the one-time
   prompt, or the account menu): then we ask once. */
import { cleanName } from '../public/js/doc/name.js';
import { firstName } from '../public/js/doc/people.js';
import { db } from './db.js';
import { track } from './events.js';
import { audit } from './audit.js';

export const NAME_CHANGES_PER_DAY = 10;
export const SOURCES = ['google', 'signup', 'prompt', 'menu', 'account'];
/* a new account is asked at once (sign-up); a window this long after the account was made counts as "just signed up" */
export const SIGNUP_MINUTES = 30;
/* what the browser should do about the name: 'required' (new account: one step before the app), 'offer' (an older account: a small card, once), or null */
export const nameStep = (u) => (!u || u.nameSetAt ? null : Date.now() - u.joinedAt < SIGNUP_MINUTES * 60_000 ? 'required' : 'offer');
export const guessName = (email) => firstName(email);

/* Save a name for this account. Returns { ok, name } or { ok: false, reason }. With onlyIfUnset (Google) a name the person already chose is never overwritten. */
export async function saveName(userId, raw, source, { req = null, onlyIfUnset = false } = {}) {
  const r = cleanName(raw);
  if (!r.ok) return r;
  const q = await db();
  const rows = onlyIfUnset
    ? await q`UPDATE users SET name = ${r.name}, name_set_at = now() WHERE id = ${userId} AND name_set_at IS NULL RETURNING id`
    : await q`UPDATE users SET name = ${r.name}, name_set_at = now() WHERE id = ${userId} RETURNING id`;
  if (!rows.length) return { ok: false, reason: 'kept' };
  const src = SOURCES.includes(source) ? source : 'menu';
  track('name_set', userId, { source: src });
  audit(req, { action: 'account.renamed', targetKind: 'user', targetId: userId, user: { id: userId }, details: { source: src } });   // never the name itself
  return { ok: true, name: r.name };
}

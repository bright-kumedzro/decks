/* The last step of every sign-in method (emailed code, emailed link, Google, passkey): the address has been proven, so whoever was
   signed in on this browser is signed out, other unused codes and links for the address are spent, the account is made (pending
   invites attach) and a session starts. Returns { userId, cookie }; the caller sets the cookie. Callers decide `canSignIn` BEFORE. */
import { waitUntil } from '@vercel/functions';
import { allowedAny, startSession, revokeRaw, retireOthers, isSuspended } from './auth.js';
import { migrateLegacy } from './legacy.js';
import { track } from './events.js';
import { audit } from './audit.js';
import { saveName } from './names.js';
import { sessionMeta } from './devices.js';

export async function beginSession(req, email, method = 'email', { name = '' } = {}) {
  if (await isSuspended(email)) throw Object.assign(new Error('suspended'), { code: 'SUSPENDED' });   // a suspended account gets no session by any method (and nothing is spent or revoked here)
  await revokeRaw(req);       // a different account never inherits the session that was on this browser
  await retireOthers(email);  // every other unused code and link for this address is spent now
  const s = await startSession(email, sessionMeta(req));   // a coarse device label and the country, for the Devices list: never the IP or the user agent
  track(s.created ? 'signed_up' : 'signed_in', s.userId, { method });
  if (s.created) audit(req, { action: 'account.created', targetKind: 'user', targetId: s.userId, user: { id: s.userId }, details: { method } });
  audit(req, { action: 'auth.signin', targetKind: 'user', targetId: s.userId, user: { id: s.userId }, details: { method } });   // usage counts for the product owner: the method only, never the address
  // Continue with Google: its display name is used when it passes the same rules as a typed name and the person has not chosen one yet; otherwise the app asks
  if (name) await saveName(s.userId, name, 'google', { req, onlyIfUnset: true }).catch(() => {});
  if (await allowedAny(email)) {       // published decks from before accounts move into the account, after the response
    waitUntil(migrateLegacy({ id: s.userId, email, owner: true }).catch((e) => console.error('legacy migration error', e?.message)));
  }
  return s;
}

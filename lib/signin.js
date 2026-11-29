/* The last step of every sign-in method (emailed code, emailed link, Google, passkey): the address has been proven, so whoever was
   signed in on this browser is signed out, other unused codes and links for the address are spent, the account is made (pending
   invites attach) and a session starts. Returns { userId, cookie }; the caller sets the cookie. Callers decide `canSignIn` BEFORE. */
import { waitUntil } from '@vercel/functions';
import { allowed, startSession, revokeRaw, retireOthers } from './auth.js';
import { migrateLegacy } from './legacy.js';

export async function beginSession(req, email) {
  await revokeRaw(req);       // a different account never inherits the session that was on this browser
  await retireOthers(email);  // every other unused code and link for this address is spent now
  const s = await startSession(email);
  if (allowed(email)) {       // published decks from before accounts move into the account, after the response
    waitUntil(migrateLegacy({ id: s.userId, email, owner: true }).catch((e) => console.error('legacy migration error', e?.message)));
  }
  return s;
}

/* How a person is shown to others: initials, colour and a name. One source for the browser (avatars in the top bar, the share
   dialog) and the server (presence, which never carries a name a client typed). The palette and the hash match the invitation
   emails (lib/emails.js). The name is the one the person chose (users.name, validated by ./name.js); without one it is a guess
   from the address, never blank. The colour always comes from the address, so it does not change when a name does. */
import { initialsOf, nameOrEmpty } from './name.js';
export const PALETTE = ['#0070c9', '#7c3aed', '#c2410c', '#047857', '#be123c', '#a16207'];
export const avatarColor = (s) => PALETTE[[...String(s)].reduce((a, c) => (a + c.codePointAt(0)) % 997, 0) % PALETTE.length];
export const initialOf = (e) => ([...String(e || '?')][0] || '?').toUpperCase();
/* "ama.mensah@x.com" -> "Ama" (first name only: it is what a toast says); falls back to the mailbox, then "Someone" */
export function firstName(email) {
  const local = String(email || '').split('@')[0];
  const parts = local.split(/[._+-]+/).filter(Boolean);
  if (parts.length && /^[\p{L}]{2,20}$/u.test(parts[0])) return parts[0][0].toUpperCase() + parts[0].slice(1).toLowerCase();
  return local.slice(0, 20) || 'Someone';
}
/* what to call a person: their name, else the guess from the address */
export const nameFor = (email, name) => nameOrEmpty(name) || firstName(email);
/* up to two letters: the first letters of the first and last word of the name; the first letter of the address without one */
export const initialsFor = (email, name) => initialsOf(nameOrEmpty(name)) || initialOf(email);
export const personOf = (email, name) => ({ name: nameFor(email, name), email, initial: initialsFor(email, name), color: avatarColor(email) });

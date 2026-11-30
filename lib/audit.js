/* The security log (table audit_log): who did what, when, from which country and device class, for account, sharing and link changes.
   Append only: the application has no UPDATE or DELETE path; a trigger in lib/db.js refuses both. Two narrow exceptions, both inside
   the database: the retention cleanup (24 months) sets the transaction-local setting `decks.audit_prune = on` in the same statement as its
   DELETE (lib/cleanup.js), and deleting an account runs a trigger that sets `decks.audit_anon = on` and replaces that user's actor id with
   the label "deleted user #<8 hex of SHA-256(id)>" (non-reversible, no email) in the rows they wrote.
   audit(req, { action, targetKind, targetId, deckId, details, user, kind, memberEmail }) never throws and never makes the request wait
   (same contract as track() in lib/events.js). The actor comes from `user` or, failing that, from the session cookie of `req`. The country is
   x-vercel-ip-country and the device a coarse class (phone, tablet, desktop) from the user agent: no IP address, no user agent is stored.
   details pass a per-action allow-list of enums, ids, booleans and small integers: no email, title, name or free text can be stored.
   admin.* rows are written by the admin dashboard (lib/adminroutes.js): kind 'admin', the actor is the admin, details are enums, ids and counts only (never an address, a title or free text:
   the typed reason for opening a private deck is kept in admin_access_reasons, linked by this row's id). Reserved for later, not written yet: billing.* (billing.plan_changed, billing.payment_recorded). */
import { createHash } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { db } from './db.js';
import { currentUser } from './auth.js';
import { countryOf, deviceOf } from './viewlog.js';

const SECTION = ['overview', 'money', 'users', 'user', 'decks', 'deck', 'deck_preview', 'audit', 'system', 'events', 'access', 'pro'];
const METHOD = ['email', 'google', 'passkey'], ROLE = ['view', 'edit'], GENERAL = ['restricted', 'link_view'];
/* action -> { detail: enum array | 'bool' | 'int' | 'id' } */
export const ACTIONS = {
  'auth.signin': { method: METHOD }, 'auth.signin_limited': { kind: ['email_request', 'code', 'code_daily', 'link', 'google', 'passkey'] },
  'auth.signout': {}, 'auth.signout_all': {}, 'auth.session_revoked': { scope: ['others', 'one'] },
  'account.created': { method: METHOD }, 'account.renamed': { source: ['google', 'signup', 'prompt', 'menu', 'account'] },   // never the name itself
  'passkey.added': {}, 'passkey.renamed': {}, 'passkey.removed': {},
  'deck.created': { source: ['blank', 'pdf_import', 'duplicate'] }, 'deck.deleted': {}, 'deck.restored': {}, 'deck.renamed': {},
  'share.general_changed': { general: GENERAL },
  'share.member_invited': { role: ROLE, member: 'id' }, 'share.member_role_changed': { role: ROLE, member: 'id' }, 'share.member_removed': { member: 'id' },
  'link.created': { ask_email: 'bool', has_expiry: 'bool' }, 'link.renamed': {}, 'link.enabled': {}, 'link.disabled': {}, 'link.expiry_set': { has_expiry: 'bool' },
  'link.ask_email_changed': { ask_email: 'bool' }, 'link.deleted': {},
  'analytics.viewer_deleted': { count: 'int' }, 'analytics.deleted_all': { count: 'int' },
  'settings.notify_changed': { mode: ['links', 'every', 'daily', 'off'] }, 'settings.gate_changed': { ask_email: 'bool' },
  'pro.joined': {}, 'viewer.opted_out': {},
  'admin.view': { section: SECTION }, 'admin.search': { section: SECTION }, 'admin.export': { kind: ['users', 'audit', 'pro_list', 'user_data'], count: 'int' },
  'admin.deck_opened': { category: ['support', 'abuse', 'legal', 'other'], reason_len: 'int' },
  'admin.action.signout_all': {}, 'admin.action.passkeys_removed': { count: 'int' }, 'admin.action.suspend': { reason: ['abuse', 'security', 'request', 'other'] }, 'admin.action.unsuspend': {},
  'admin.action.delete_account': {}, 'admin.action.access_added': {}, 'admin.action.access_removed': {}, 'admin.action.pro_removed': {},
  'admin.action.links_off': { count: 'int' }, 'admin.action.takedown': { reason: ['abuse', 'illegal', 'copyright', 'other'] }, 'admin.action.restore': {}, 'admin.action.effects_counted': { count: 'int' },
  'settings.notify_default_changed': { mode: ['links', 'every', 'daily', 'off'] }, 'account.exported': {}, 'account.deletion_started': {},   // the account.deleted row itself is written by the database trigger (lib/db.js)
};
const KINDS = ['user', 'admin', 'system', 'viewer'];
const IDV = /^[A-Za-z0-9_-]{1,40}$/;
export function cleanDetails(action, details) {
  const spec = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  if (!spec) return null;
  const out = {};
  for (const [k, rule] of Object.entries(spec)) {
    const v = details?.[k];
    if (Array.isArray(rule)) { if (typeof v === 'string' && rule.includes(v)) out[k] = v; }
    else if (rule === 'bool') { if (typeof v === 'boolean') out[k] = v; }
    else if (rule === 'int') { if (Number.isInteger(v) && v >= 0 && v <= 100000) out[k] = v; }
    else if (rule === 'id') { if (typeof v === 'string' && IDV.test(v)) out[k] = v; }
  }
  return out;
}
export const short = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

export function audit(req, { action, targetKind = '', targetId = '', deckId = null, details = {}, user, kind = 'user', memberEmail } = {}) {
  try {
    const d = cleanDetails(action, details);
    if (!d || !KINDS.includes(kind) || action.startsWith('admin.') !== (kind === 'admin')) return Promise.resolve();   // admin.* rows are written as kind 'admin' and nothing else is
    const tk = String(targetKind).slice(0, 20).replace(/[^a-z_]/g, ''), ti = String(targetId).slice(0, 64);
    const country = req?.headers ? countryOf(req) : null, device = req?.headers?.['user-agent'] ? deviceOf(req.headers['user-agent']) : null;
    const run = (async () => {
      const q = await db();
      const actor = kind !== 'user' && kind !== 'admin' ? null : user !== undefined ? user : req?.headers ? await currentUser(req).catch(() => null) : null;
      if (memberEmail) { const [m] = await q`SELECT id FROM users WHERE email = ${String(memberEmail).toLowerCase()}`; if (m) d.member = m.id; }
      const [r] = await q`INSERT INTO audit_log (actor_user_id, actor_kind, action, target_kind, target_id, deck_id, details, country, device)
        VALUES (${actor?.id || null}, ${kind}, ${action}, ${tk}, ${ti}, ${deckId}, ${JSON.stringify(d)}::jsonb, ${country}, ${device}) RETURNING id`;
      return r?.id ? Number(r.id) : null;   // the log row's id (admin_access_reasons links to it)
    })().catch((e) => { if (process.env.DEBUG) console.debug('audit error', e?.code || e?.message); return null; });
    try { waitUntil(run); } catch { /* no Vercel runtime (tests, dev) */ }
    return run;
  } catch { return Promise.resolve(); }
}

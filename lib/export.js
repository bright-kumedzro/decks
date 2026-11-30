/* "Download my data": everything the account holds about its own person, as one JSON document, built on demand for the signed-in user
   only (lib/accountroutes.js: POST /api/auth/export, 3 a day, audited).
   Included: the account (address, name, settings, Pro list), sessions (device label, country, dates), passkeys (name and dates), the
   decks they OWN with their content (slides, speaker notes, theme; images are listed by content hash and size, not copied), each deck's
   sharing, named links (name, state, expiry; never the secret link itself), settings and viewer analytics AGGREGATES (counts, countries,
   device kinds), the decks shared with them (id and role only), and their own security-log entries.
   Never included: passkey keys, session or link secrets, hashes, IP addresses, other people's names or notes, the addresses viewers typed at
   an email gate, anybody else's private data beyond what the owner already sees in Share. Decks are added newest first until the size
   budget (a function response is limited to a few MB) is used; the rest are listed with contentOmitted: true. */
import { db } from './db.js';
import { deckJson } from './decks.js';
import { listPasskeys } from './passkeys.js';
import { listSessions } from './auth.js';
import { cloudDeck } from './deckfmt.js';
import { modeOf } from './stats.js';

/* All sizes are BYTES of the JSON text (Buffer.byteLength): a character of CJK or emoji text is 3 to 4 bytes. A function may answer with 4.5 MB at most, so the whole body is
   held to `body`; `content` is the part of it deck content may use. When the body is still too big the oldest security-log rows go first, then the content of the last decks,
   each with a note in the file. The numbers are an object only so a test can shrink them. */
export const EXPORT_LIMITS = { content: 3_000_000, body: 4_000_000 };
export const EXPORT_BUDGET = EXPORT_LIMITS.content;
const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
const iso = (d) => (d ? new Date(d).toISOString() : null);

export async function buildExport(user) {
  const q = await db();
  const [u] = await q`SELECT email, name, name_set_at, created_at, notify_default FROM users WHERE id = ${user.id}`;
  const [pro] = await q`SELECT created_at FROM pro_waitlist WHERE user_id = ${user.id}`;
  const decks = await q`SELECT id, title, slide_count, general_access, created_at, updated_at, deleted_at, refs FROM decks WHERE owner_id = ${user.id} ORDER BY updated_at DESC LIMIT 500`;
  const out = [];
  let used = 0, omitted = 0;
  for (const d of decks) {
    const members = await q`SELECT email, role, created_at FROM deck_members WHERE deck_id = ${d.id} ORDER BY created_at`;
    const links = await q`SELECT name, enabled, ask_email, expires_at, created_at FROM deck_links WHERE deck_id = ${d.id} ORDER BY created_at`;
    const [s] = await q`SELECT notify, notify_mode, ask_email FROM deck_settings WHERE deck_id = ${d.id}`;
    const [a] = await q`SELECT count(*)::int AS opens, count(DISTINCT visitor_key)::int AS viewers, COALESCE(sum(active_ms), 0)::bigint AS total_ms, min(started_at) AS first_at, max(started_at) AS last_at FROM visits WHERE deck_id = ${d.id}`;
    const countries = await q`SELECT COALESCE(country, 'unknown') AS country, count(*)::int AS opens FROM visits WHERE deck_id = ${d.id} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 50`;
    const devices = await q`SELECT device, count(*)::int AS opens FROM visits WHERE deck_id = ${d.id} GROUP BY 1 ORDER BY 2 DESC, 1`;
    let content = null;
    if (!d.deleted_at && used < EXPORT_LIMITS.content) {
      try { const j = cloudDeck(await deckJson(d.id)), n = bytes(j); if (used + n <= EXPORT_LIMITS.content) { content = j; used += n; } } catch { /* unreadable: listed without content */ }
    }
    if (!content && !d.deleted_at) omitted++;
    out.push({
      id: d.id, title: d.title, slides: d.slide_count, generalAccess: d.general_access, createdAt: iso(d.created_at), updatedAt: iso(d.updated_at), ...(d.deleted_at ? { deletedAt: iso(d.deleted_at), note: 'in the bin: removed for good a week after deletion' } : {}),
      ...(content ? { content } : d.deleted_at ? {} : { contentOmitted: true }),
      images: String(d.refs || '').split(' ').filter(Boolean),
      members: members.map((m) => ({ email: m.email, role: m.role, addedAt: iso(m.created_at) })),
      links: links.map((l) => ({ name: l.name, enabled: l.enabled, asksEmail: l.ask_email, expiresAt: iso(l.expires_at), createdAt: iso(l.created_at) })),
      settings: { viewEmails: modeOf(s), asksEmailOnMainLink: s ? s.ask_email : false },
      analytics: { opens: a.opens, uniqueViewers: a.viewers, totalViewingSeconds: Math.round(Number(a.total_ms) / 1000), firstOpen: iso(a.first_at), lastOpen: iso(a.last_at), countries, devices },
    });
  }
  const shared = await q`SELECT m.deck_id, m.role, m.created_at FROM deck_members m JOIN decks d ON d.id = m.deck_id WHERE m.email = ${user.email} AND d.owner_id <> ${user.id} AND d.deleted_at IS NULL ORDER BY m.created_at LIMIT 500`;
  const log = await q`SELECT at, action, target_kind, country, device FROM audit_log WHERE actor_user_id = ${user.id} ORDER BY at DESC LIMIT 1000`;
  const res = {
    format: 'decks-export-1', exportedAt: new Date().toISOString(),
    account: { email: u.email, name: u.name || null, nameConfirmedAt: iso(u.name_set_at), createdAt: iso(u.created_at), settings: { viewEmailsForNewDecks: u.notify_default }, proList: pro ? { joinedAt: iso(pro.created_at) } : null },
    sessions: (await listSessions(user)).map((s) => ({ device: s.device, country: s.country, signedInAt: s.created, lastActiveAt: s.lastSeen, thisDevice: s.current })),
    passkeys: (await listPasskeys(user.id)).map((p) => ({ name: p.name, addedAt: p.created, lastUsedAt: p.lastUsed })),
    decks: out, ...(omitted ? { note: `${omitted} deck${omitted === 1 ? ' is' : 's are'} listed without content because this file reached its size limit. Export again after deleting decks you do not need, or write to contact@brightkumedzro.com.` } : {}),
    sharedWithYou: shared.map((m) => ({ deckId: m.deck_id, role: m.role, since: iso(m.created_at) })),
    securityLog: log.map((r) => ({ at: iso(r.at), action: r.action, target: r.target_kind || undefined, country: r.country, device: r.device })),
  };
  return fit(res);
}

/* keep the whole body under EXPORT_LIMITS.body: oldest security-log rows first, then the content of the last decks (never the account, sessions, passkeys or deck metadata) */
function fit(res) {
  const notes = [];
  let size = bytes(res), cut = 0;
  while (size > EXPORT_LIMITS.body && res.securityLog.length) {
    const drop = Math.max(1, Math.floor(res.securityLog.length / 4));
    res.securityLog.splice(res.securityLog.length - drop, drop); cut += drop; size = bytes(res);
  }
  if (cut) notes.push(`${cut} of the oldest security-log entries are left out because this file reached its size limit.`);
  let dropped = 0;
  for (let k = res.decks.length - 1; k >= 0 && size > EXPORT_LIMITS.body; k--) {
    if (res.decks[k].content) { delete res.decks[k].content; res.decks[k].contentOmitted = true; dropped++; size = bytes(res); }
  }
  if (dropped) notes.push(`${dropped} more deck${dropped === 1 ? ' is' : 's are'} listed without content for the same reason.`);
  if (notes.length) res.note = [res.note, ...notes].filter(Boolean).join(' ');
  return res;
}

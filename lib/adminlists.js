/* The admin dashboard's lists and detail pages: users, decks, the security log (lib/adminroutes.js decides who may call them and writes the audit rows).
   Lists are paged on the server (50 a page) and sorted by a fixed list of keys; the sort and the filters are values compared in SQL, never text put into it.
   A deck's title and content are never selected here: a private deck is shown by its id, its owner and its counts. The only code that reads content is
   deckPreview(), and it runs only inside a recorded "Open for support" window (lib/adminactions.js). */
import { db } from './db.js';
import { getPrivate, privateConfigured } from './blob.js';
import { deckJson } from './decks.js';
import { cloudDeck, extOf } from './deckfmt.js';
import { listPasskeys } from './passkeys.js';
import { isAdmin } from './admin.js';
import { ownerList, signupOpen } from './auth.js';
import { ACTIONS } from './audit.js';
import { PRO_TRANSITIONS, PRO_STEPS, TRANSITION_NAMES, STEP_NAMES } from './effects.js';

export const PAGE = 50, EXPORT_MAX = 20000;
const iso = (d) => (d ? new Date(d).toISOString() : null);
const likeOf = (t) => { const s = String(t || '').trim().slice(0, 100); return s ? '%' + s.replace(/[\\%_]/g, (c) => '\\' + c) + '%' : null; };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const pageOf = (p) => Math.max(1, Math.min(100000, Math.floor(Number(p)) || 1));

/* a CSV cell: quoted, and a cell that starts with = + - @ (a spreadsheet formula) or a tab or return is defused with a leading apostrophe */
export const csvCell = (v) => {
  let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export const toCsv = (cols, rows) => [cols.map((c) => c[0]).join(','), ...rows.map((r) => cols.map((c) => csvCell(c[1](r))).join(','))].join('\r\n') + '\r\n';

/* ---------------- users ---------------- */
export const USER_SORTS = ['name', 'email', 'created', 'last', 'decks', 'shared', 'visits', 'plan'];
export const USER_FILTERS = ['all', 'active', 'inactive', 'pro', 'suspended'];
const usersRows = async ({ text, filter, sort, dir, limit, offset }) => {
  const q = await db();
  const like = likeOf(text), f = USER_FILTERS.includes(filter) ? filter : 'all', k = USER_SORTS.includes(sort) ? sort : 'created', sign = dir === 'asc' ? 1 : -1;
  return q`WITH dk AS (SELECT d.owner_id, count(*) FILTER (WHERE d.deleted_at IS NULL)::int AS decks,
        count(*) FILTER (WHERE d.deleted_at IS NULL AND (d.general_access = 'link_view' OR EXISTS (SELECT 1 FROM deck_members m WHERE m.deck_id = d.id)))::int AS shared FROM decks d GROUP BY d.owner_id),
      vs AS (SELECT d.owner_id, count(*)::int AS visits FROM visits v JOIN decks d ON d.id = v.deck_id GROUP BY d.owner_id),
      ss AS (SELECT user_id, max(COALESCE(last_seen_at, created_at)) AS at FROM sessions GROUP BY user_id),
      ac AS (SELECT user_id, max(day) AS day FROM activity_days WHERE kind = 'seen' GROUP BY user_id),
      base AS (SELECT u.id, u.name, u.email, u.created_at, u.suspended_at, COALESCE(dk.decks, 0) AS decks, COALESCE(dk.shared, 0) AS shared, COALESCE(vs.visits, 0) AS visits,
          GREATEST(ss.at, ac.day::timestamptz, u.created_at) AS last_at, EXISTS (SELECT 1 FROM pro_waitlist p WHERE p.user_id = u.id) AS pro
        FROM users u LEFT JOIN dk ON dk.owner_id = u.id LEFT JOIN vs ON vs.owner_id = u.id LEFT JOIN ss ON ss.user_id = u.id LEFT JOIN ac ON ac.user_id = u.id)
    SELECT *, count(*) OVER()::int AS total FROM base
    WHERE (${like}::text IS NULL OR email ILIKE ${like}::text OR name ILIKE ${like}::text)
      AND (${f}::text = 'all' OR (${f}::text = 'active' AND last_at > now() - interval '7 days') OR (${f}::text = 'inactive' AND last_at < now() - interval '30 days') OR (${f}::text = 'pro' AND pro) OR (${f}::text = 'suspended' AND suspended_at IS NOT NULL))
    ORDER BY
      CASE WHEN ${k}::text = 'name' AND ${sign}::int = 1 THEN lower(COALESCE(name, email)) END ASC NULLS LAST,
      CASE WHEN ${k}::text = 'name' AND ${sign}::int = -1 THEN lower(COALESCE(name, email)) END DESC NULLS LAST,
      CASE WHEN ${k}::text = 'email' AND ${sign}::int = 1 THEN email END ASC NULLS LAST,
      CASE WHEN ${k}::text = 'email' AND ${sign}::int = -1 THEN email END DESC NULLS LAST,
      (CASE ${k}::text WHEN 'created' THEN extract(epoch FROM created_at) WHEN 'last' THEN extract(epoch FROM last_at) WHEN 'decks' THEN decks WHEN 'shared' THEN shared WHEN 'visits' THEN visits WHEN 'plan' THEN pro::int END) * ${sign}::int ASC NULLS LAST,
      id
    LIMIT ${limit}::int OFFSET ${offset}::int`;
};
const userRow = (r, methods) => ({ id: r.id, name: r.name || '', email: r.email, createdAt: iso(r.created_at), lastActive: iso(r.last_at), plan: 'Free', pro: !!r.pro, suspended: !!r.suspended_at, decks: r.decks, shared: r.shared, visits: r.visits, methods: methods?.get(r.id) || [] });
const methodsFor = async (ids) => {
  const out = new Map();
  if (!ids.length) return out;
  const q = await db();
  for (const r of await q`SELECT actor_user_id AS id, array_agg(DISTINCT details->>'method') AS m FROM audit_log WHERE actor_user_id = ANY(${ids}::uuid[]) AND action IN ('auth.signin', 'account.created') AND details ? 'method' GROUP BY 1`) out.set(r.id, (r.m || []).filter(Boolean).sort());
  return out;
};
export async function listUsers(p) {
  const page = pageOf(p.page), rows = await usersRows({ ...p, limit: PAGE, offset: (page - 1) * PAGE });
  const methods = await methodsFor(rows.map((r) => r.id));
  return { page, pageSize: PAGE, total: rows[0]?.total ?? 0, users: rows.map((r) => userRow(r, methods)) };
}
export async function exportUsers(p) {
  const rows = await usersRows({ ...p, limit: EXPORT_MAX, offset: 0 }), methods = await methodsFor(rows.map((r) => r.id));
  const us = rows.map((r) => userRow(r, methods));
  return { count: us.length, csv: toCsv([['name', (u) => u.name], ['email', (u) => u.email], ['signed_up', (u) => u.createdAt], ['sign_in_methods', (u) => u.methods.join(' ')], ['last_active', (u) => u.lastActive], ['plan', (u) => u.plan], ['on_pro_list', (u) => (u.pro ? 'yes' : 'no')], ['suspended', (u) => (u.suspended ? 'yes' : 'no')], ['decks', (u) => u.decks], ['decks_shared', (u) => u.shared], ['viewer_visits', (u) => u.visits]], us) };
}

export async function userDetail(id) {
  if (!UUID.test(id || '')) return null;
  const q = await db();
  const [u] = await q`SELECT id, name, email, created_at, suspended_at, suspended_reason, plan, plan_until FROM users WHERE id = ${id}`;
  if (!u) return null;
  const [pro] = await q`SELECT created_at FROM pro_waitlist WHERE user_id = ${id}`;
  const [listed] = await q`SELECT created_at FROM allowed_emails WHERE email = ${u.email}`;
  const [last] = await q`SELECT GREATEST((SELECT max(COALESCE(last_seen_at, created_at)) FROM sessions WHERE user_id = ${id}), (SELECT max(day)::timestamptz FROM activity_days WHERE user_id = ${id} AND kind = 'seen'), ${u.created_at}::timestamptz) AS at`;
  const decks = await q`SELECT d.id, d.created_at, d.updated_at, d.slide_count, d.general_access, d.taken_down_at, d.deleted_at,
      (SELECT count(*) FROM deck_links l WHERE l.deck_id = d.id)::int AS links, (SELECT count(*) FROM deck_members m WHERE m.deck_id = d.id)::int AS members, (SELECT count(*) FROM visits v WHERE v.deck_id = d.id)::int AS visits
    FROM decks d WHERE d.owner_id = ${id} ORDER BY d.updated_at DESC LIMIT 200`;
  const sessions = await q`SELECT device, country, created_at, COALESCE(last_seen_at, created_at) AS last_at FROM sessions WHERE user_id = ${id} AND revoked_at IS NULL AND expires_at > now() ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT 50`;
  const act = await q`SELECT to_char(w, 'YYYY-MM-DD') AS week, count(a.day) FILTER (WHERE a.kind = 'seen')::int AS seen, count(a.day) FILTER (WHERE a.kind = 'made')::int AS made
    FROM generate_series(date_trunc('week', now() AT TIME ZONE 'utc') - interval '12 weeks', date_trunc('week', now() AT TIME ZONE 'utc'), interval '1 week') w
    LEFT JOIN activity_days a ON a.user_id = ${id} AND date_trunc('week', a.day::timestamp) = w GROUP BY w ORDER BY w`;
  const methods = await methodsFor([id]);
  const [v] = await q`SELECT count(*)::int AS n FROM visits v JOIN decks d ON d.id = v.deck_id WHERE d.owner_id = ${id}`;
  const envListed = ownerList().includes(u.email);
  return {
    user: { id: u.id, name: u.name || '', email: u.email, createdAt: iso(u.created_at), lastActive: iso(last?.at), plan: 'Free', planUntil: iso(u.plan_until), suspendedAt: iso(u.suspended_at), suspendedReason: u.suspended_reason || null,
      admin: isAdmin(u), proListedAt: iso(pro?.created_at), access: { database: !!listed, env: envListed, open: signupOpen() }, methods: methods.get(id) || [], visitsReceived: v.n },
    activity: act,
    decks: decks.map((d) => ({ id: d.id, createdAt: iso(d.created_at), updatedAt: iso(d.updated_at), slides: d.slide_count, general: d.general_access, links: d.links, members: d.members, visits: d.visits, takenDown: !!d.taken_down_at, deleted: !!d.deleted_at })),
    sessions: sessions.map((s) => ({ device: s.device || 'Unknown device', country: s.country || null, createdAt: iso(s.created_at), lastActive: iso(s.last_at) })),
    passkeys: (await listPasskeys(id)).map((p) => ({ name: p.name, createdAt: p.created, lastUsed: p.lastUsed || null })),
  };
}

/* ---------------- decks ---------------- */
export const DECK_SORTS = ['created', 'edited', 'slides', 'visits', 'size', 'owner'];
export const DECK_FILTERS = ['all', 'link', 'restricted', 'taken_down', 'bin'];
const usedOf = (e) => {
  const t = Object.keys(e?.t || {}).filter((k) => k !== 'none'), f = Object.keys(e?.f || {});
  return { count: new Set([...t, ...f.map((x) => 'f:' + x)]).size, pro: t.some((k) => PRO_TRANSITIONS.includes(k)) || f.some((k) => PRO_STEPS.includes(k)), counted: !!e };
};
const decksRows = async ({ text, filter, sort, dir, limit, offset }) => {
  const q = await db();
  const like = likeOf(text), f = DECK_FILTERS.includes(filter) ? filter : 'all', k = DECK_SORTS.includes(sort) ? sort : 'edited', sign = dir === 'asc' ? 1 : -1;
  return q`WITH base AS (SELECT d.id, d.created_at, d.updated_at, d.slide_count, d.general_access, d.taken_down_at, d.deleted_at, d.effects, o.id AS owner_id, o.email AS owner_email, o.name AS owner_name,
        (SELECT count(*) FROM deck_links l WHERE l.deck_id = d.id)::int AS links, (SELECT count(*) FROM deck_members m WHERE m.deck_id = d.id)::int AS members, (SELECT count(*) FROM visits v WHERE v.deck_id = d.id)::int AS visits,
        (COALESCE((SELECT sum(octet_length(u.update)) FROM deck_updates u WHERE u.deck_id = d.id), 0) + COALESCE((SELECT octet_length(s.state) FROM deck_snapshots s WHERE s.deck_id = d.id), 0))::bigint AS bytes
      FROM decks d JOIN users o ON o.id = d.owner_id)
    SELECT *, count(*) OVER()::int AS total FROM base
    WHERE (${like}::text IS NULL OR id ILIKE ${like}::text OR owner_email ILIKE ${like}::text OR owner_name ILIKE ${like}::text)
      AND (CASE ${f}::text WHEN 'bin' THEN deleted_at IS NOT NULL ELSE deleted_at IS NULL END)
      AND (${f}::text IN ('all', 'bin') OR (${f}::text = 'link' AND general_access = 'link_view') OR (${f}::text = 'restricted' AND general_access = 'restricted') OR (${f}::text = 'taken_down' AND taken_down_at IS NOT NULL))
    ORDER BY
      CASE WHEN ${k}::text = 'owner' AND ${sign}::int = 1 THEN lower(owner_email) END ASC NULLS LAST,
      CASE WHEN ${k}::text = 'owner' AND ${sign}::int = -1 THEN lower(owner_email) END DESC NULLS LAST,
      (CASE ${k}::text WHEN 'created' THEN extract(epoch FROM created_at) WHEN 'edited' THEN extract(epoch FROM updated_at) WHEN 'slides' THEN slide_count WHEN 'visits' THEN visits WHEN 'size' THEN bytes END) * ${sign}::int ASC NULLS LAST,
      id
    LIMIT ${limit}::int OFFSET ${offset}::int`;
};
const deckRow = (r) => ({ id: r.id, owner: { id: r.owner_id, name: r.owner_name || '', email: r.owner_email }, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), slides: r.slide_count, effects: usedOf(r.effects), general: r.general_access, links: r.links, members: r.members, visits: r.visits, bytes: Number(r.bytes), takenDown: !!r.taken_down_at, deleted: !!r.deleted_at });
export async function listDecks(p) {
  const page = pageOf(p.page), rows = await decksRows({ ...p, limit: PAGE, offset: (page - 1) * PAGE });
  return { page, pageSize: PAGE, total: rows[0]?.total ?? 0, decks: rows.map(deckRow) };
}

export async function deckDetail(id, adminId) {
  if (!/^[A-Za-z0-9_-]{16}$/.test(id || '')) return null;
  const q = await db();
  const [d] = await q`SELECT d.id, d.created_at, d.updated_at, d.slide_count, d.general_access, d.taken_down_at, d.taken_down_reason, d.deleted_at, d.effects, d.refs, o.id AS owner_id, o.email AS owner_email, o.name AS owner_name
    FROM decks d JOIN users o ON o.id = d.owner_id WHERE d.id = ${id}`;
  if (!d) return null;
  const [lk] = await q`SELECT count(*)::int AS total, count(*) FILTER (WHERE enabled AND (expires_at IS NULL OR expires_at > now()))::int AS on_, count(*) FILTER (WHERE ask_email)::int AS gated FROM deck_links WHERE deck_id = ${id}`;
  const [mb] = await q`SELECT count(*)::int AS total, count(*) FILTER (WHERE role = 'edit')::int AS editors FROM deck_members WHERE deck_id = ${id}`;
  const [vs] = await q`SELECT count(*)::int AS total, count(*) FILTER (WHERE started_at > now() - interval '30 days')::int AS last30, count(DISTINCT visitor_key)::int AS viewers, COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY active_ms), 0)::float8 AS median_ms FROM visits WHERE deck_id = ${id}`;
  const [sz] = await q`SELECT (COALESCE((SELECT sum(octet_length(update)) FROM deck_updates WHERE deck_id = ${id}), 0) + COALESCE((SELECT octet_length(state) FROM deck_snapshots WHERE deck_id = ${id}), 0))::bigint AS bytes`;
  let images = null;
  try { if (privateConfigured()) { const files = await getPrivate().list(`decks/${id}/`); images = { files: files.length, bytes: files.reduce((n, f) => n + (f.size || 0), 0) }; } } catch { images = null; }
  const [grant] = await q`SELECT expires_at FROM admin_access_reasons WHERE deck_id = ${id} AND admin_id = ${adminId} AND expires_at > now() ORDER BY id DESC LIMIT 1`;
  const e = d.effects || { t: {}, f: {} };
  const used = [...Object.entries(e.t || {}).filter(([k]) => k !== 'none').map(([k, n]) => ({ kind: 'transition', id: k, name: TRANSITION_NAMES[k] || k, pro: PRO_TRANSITIONS.includes(k), uses: n })),
    ...Object.entries(e.f || {}).map(([k, n]) => ({ kind: 'focus step', id: k, name: STEP_NAMES[k] || k, pro: PRO_STEPS.includes(k), uses: n }))];
  return {
    id: d.id, owner: { id: d.owner_id, name: d.owner_name || '', email: d.owner_email }, createdAt: iso(d.created_at), updatedAt: iso(d.updated_at), slides: d.slide_count, general: d.general_access,
    links: { total: lk.total, on: lk.on_, gated: lk.gated }, members: { total: mb.total, editors: mb.editors }, visits: { total: vs.total, last30: vs.last30, viewers: vs.viewers, medianMs: Math.round(vs.median_ms) },
    effects: { counted: !!d.effects, used }, storage: { dataBytes: Number(sz.bytes), images }, deleted: !!d.deleted_at, takenDown: d.taken_down_at ? { at: iso(d.taken_down_at), reason: d.taken_down_reason } : null,
    support: grant ? { until: iso(grant.expires_at) } : null,
  };
}

/* the title and a read-only look at the slides, for an admin whose "Open for support" window is open (the route checks the window) */
export async function deckPreview(id) {
  const q = await db();
  const [d] = await q`SELECT id FROM decks WHERE id = ${id} AND deleted_at IS NULL`;
  if (!d) return null;
  const j = cloudDeck(await deckJson(id));
  return {
    title: j.title,
    slides: j.slides.map((s, i) => ({ n: i + 1, type: s.type, title: s.title || '', lines: s.type === 'statement' ? s.lines : [], image: s.type === 'image' && j.assets[s.asset] ? `${s.asset}.${extOf(j.assets[s.asset].type)}` : null, transition: s.transition?.effect || 'fade', steps: (s.steps || []).length })),
  };
}

/* ---------------- the security log ---------------- */
export const actionNames = () => Object.keys(ACTIONS);
const ACTION_RE = /^[a-z_]+(\.[a-z_]+)*(\.\*)?$/;
async function peopleIds(text) {
  const t = String(text || '').trim().slice(0, 100);
  if (!t) return null;
  if (UUID.test(t)) return [t.toLowerCase()];
  const q = await db(), like = likeOf(t);
  return (await q`SELECT id FROM users WHERE email ILIKE ${like}::text OR name ILIKE ${like}::text LIMIT 25`).map((r) => r.id);
}
const auditRows = async ({ person, userId, deck, action, from, to, before, limit }) => {
  const q = await db();
  const ids = userId && UUID.test(userId) ? [userId.toLowerCase()] : await peopleIds(person);
  const like = person && !userId ? likeOf(person) : null;
  const act = typeof action === 'string' && ACTION_RE.test(action) ? action : null;
  const exact = act && !act.endsWith('*') ? act : null, prefix = act?.endsWith('*') ? act.slice(0, -1).replace(/[\\%_]/g, (c) => '\\' + c) + '%' : null;
  const dk = /^[A-Za-z0-9_-]{16}$/.test(deck || '') ? deck : null;
  const f = /^\d{4}-\d{2}-\d{2}$/.test(from || '') ? from : null, t = /^\d{4}-\d{2}-\d{2}$/.test(to || '') ? to : null;
  const b = Number.isInteger(before) && before > 0 ? before : null;
  return q`SELECT al.id, al.at, al.actor_user_id, al.actor_label, al.actor_kind, al.action, al.target_kind, al.target_id, al.deck_id, al.details, al.country, al.device,
      a.name AS actor_name, a.email AS actor_email, tu.name AS target_name, tu.email AS target_email, ar.reason AS access_reason
    FROM audit_log al LEFT JOIN users a ON a.id = al.actor_user_id LEFT JOIN users tu ON al.target_kind = 'user' AND al.target_id = tu.id::text
      LEFT JOIN admin_access_reasons ar ON al.action = 'admin.deck_opened' AND ar.audit_id = al.id
    WHERE (${ids}::uuid[] IS NULL OR al.actor_user_id = ANY(${ids}::uuid[]) OR (al.target_kind = 'user' AND al.target_id = ANY(${ids}::uuid[]::text[])) OR (${like}::text IS NOT NULL AND al.actor_label ILIKE ${like}::text))
      AND (${dk}::text IS NULL OR al.deck_id = ${dk}::text OR (al.target_kind = 'deck' AND al.target_id = ${dk}::text))
      AND (${exact}::text IS NULL OR al.action = ${exact}::text) AND (${prefix}::text IS NULL OR al.action LIKE ${prefix}::text)
      AND (${f}::text IS NULL OR al.at >= ${f}::date) AND (${t}::text IS NULL OR al.at < ${t}::date + 1)
      AND (${b}::bigint IS NULL OR al.id < ${b}::bigint)
    ORDER BY al.id DESC LIMIT ${limit}::int`;
};
const auditOut = (r) => ({
  id: Number(r.id), at: iso(r.at), kind: r.actor_kind, action: r.action,
  actor: r.actor_user_id ? { id: r.actor_user_id, name: r.actor_name || '', email: r.actor_email || '' } : { label: r.actor_label || (r.actor_kind === 'system' ? 'System' : r.actor_kind === 'viewer' ? 'A viewer' : 'Someone not signed in') },
  target: r.target_kind === 'user' ? (r.target_email ? { kind: 'user', id: r.target_id, name: r.target_name || '', email: r.target_email } : { kind: 'user', label: /^[0-9a-f-]{36}$/.test(r.target_id) ? 'A removed account' : r.target_id }) : r.target_kind ? { kind: r.target_kind, id: r.target_id } : null,
  deck: r.deck_id || null, details: r.details || {}, ...(r.access_reason ? { reason: r.access_reason } : {}), country: r.country || null, device: r.device || null,
});
export async function listAudit(p) {
  const rows = await auditRows({ ...p, limit: PAGE + 1 });
  return { actions: actionNames(), rows: rows.slice(0, PAGE).map(auditOut), next: rows.length > PAGE ? Number(rows[PAGE - 1].id) : null };
}
export async function exportAudit(p) {
  const rows = (await auditRows({ ...p, before: null, limit: EXPORT_MAX })).map(auditOut);
  const who = (a) => (a.id ? `${a.name ? a.name + ' ' : ''}<${a.email}>` : a.label);
  return { count: rows.length, csv: toCsv([['when', (r) => r.at], ['who', (r) => who(r.actor)], ['action', (r) => r.action], ['target', (r) => (r.target ? (r.target.email || r.target.label || r.target.id) : '')], ['deck', (r) => r.deck || ''], ['details', (r) => Object.entries(r.details).map(([k, v]) => `${k}=${v}`).join(' ')], ['support_reason', (r) => r.reason || ''], ['country', (r) => r.country || ''], ['device', (r) => r.device || '']], rows) };
}

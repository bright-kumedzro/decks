/* Neon Postgres over the serverless HTTP driver (DATABASE_URL, pooled). Tables are created on first use. Every query in this
   project is a tagged template, so values are always parameters, never concatenated. DATABASE_URL_UNPOOLED is reserved for
   Phase B (LISTEN/NOTIFY over WebSockets) and is not used here. Tests and the dev server swap in PGlite with __setSql(). */
const DB_URL = () => process.env.DATABASE_URL || process.env.POSTGRES_URL;
let sql = null, ready = null;
export function __setSql(fn) { sql = fn; ready = null; }
export const dbConfigured = () => !!sql || !!DB_URL();

const SCHEMA = [
  (q) => q`CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE CHECK (email = lower(email)),
    legacy_checked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now())`,
  // sessions: the cookie holds a random token, only its SHA-256 is stored; revoked_at ends a session at once
  (q) => q`CREATE TABLE IF NOT EXISTS sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz)`,
  (q) => q`CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
  // one row per sign-in email: the link carries the nonce (id), the email carries the code; both hashed, either one signs in once
  (q) => q`CREATE TABLE IF NOT EXISTS login_tokens (
    id text PRIMARY KEY,
    email text NOT NULL,
    code_hash text NOT NULL,
    attempts int NOT NULL DEFAULT 0,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    pre_hash text,
    created_at timestamptz NOT NULL DEFAULT now())`,
  (q) => q`CREATE INDEX IF NOT EXISTS login_tokens_email ON login_tokens (email, created_at DESC)`,
  (q) => q`CREATE TABLE IF NOT EXISTS decks (
    id text PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES users(id),
    title text NOT NULL DEFAULT 'Untitled deck',
    cover text,
    slide_count int NOT NULL DEFAULT 0,
    general_access text NOT NULL DEFAULT 'restricted' CHECK (general_access IN ('restricted','link_view')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    head_seq bigint NOT NULL DEFAULT 0,
    refs text,
    preview text)`,
  (q) => q`CREATE INDEX IF NOT EXISTS decks_owner ON decks (owner_id) WHERE deleted_at IS NULL`,
  (q) => q`CREATE TABLE IF NOT EXISTS deck_members (
    deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
    email text NOT NULL CHECK (email = lower(email)),
    user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    role text NOT NULL CHECK (role IN ('view','edit')),
    invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (deck_id, email))`,
  (q) => q`CREATE INDEX IF NOT EXISTS deck_members_email ON deck_members (email)`,
  (q) => q`CREATE TABLE IF NOT EXISTS deck_updates (
    seq bigserial PRIMARY KEY,
    deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
    n bigint,
    update bytea NOT NULL,
    user_id uuid,
    created_at timestamptz NOT NULL DEFAULT now())`,
  (q) => q`CREATE INDEX IF NOT EXISTS deck_updates_deck ON deck_updates (deck_id, seq)`,
  (q) => q`CREATE TABLE IF NOT EXISTS deck_snapshots (
    deck_id text PRIMARY KEY REFERENCES decks(id) ON DELETE CASCADE,
    upto_seq bigint NOT NULL,
    state bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now())`,
  // fixed-window counters shared by every serverless instance; key = a salted hash, never a raw address
  (q) => q`CREATE TABLE IF NOT EXISTS rate_limits (
    key text NOT NULL,
    win bigint NOT NULL,
    n int NOT NULL DEFAULT 0,
    at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (key, win))`,
  // live editing streams (lib/collab.js): one row per open connection, so per-user and per-address caps hold across instances; rows expire on their own
  (q) => q`CREATE TABLE IF NOT EXISTS stream_conns (
    id text PRIMARY KEY,
    user_id uuid NOT NULL,
    ip_key text NOT NULL,
    deck_id text NOT NULL,
    expires_at timestamptz NOT NULL)`,
  (q) => q`CREATE INDEX IF NOT EXISTS stream_conns_user ON stream_conns (user_id)`,
  (q) => q`CREATE INDEX IF NOT EXISTS stream_conns_ip ON stream_conns (ip_key)`,
  // passkeys (WebAuthn): one row per credential. id = the credential id (base64url), public_key = SPKI DER (base64url). Rows go with the user.
  (q) => q`CREATE TABLE IF NOT EXISTS passkeys (
    id text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key text NOT NULL,
    alg int NOT NULL CHECK (alg IN (-7, -257)),
    sign_count bigint NOT NULL DEFAULT 0,
    transports text NOT NULL DEFAULT '',
    name text NOT NULL DEFAULT 'Passkey',
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    flagged_at timestamptz)`,
  (q) => q`CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id)`,
  // the cap of 10 per account, atomic: the trigger locks the user's row, so parallel registrations queue up and each counts what the one before it stored
  (q) => q`CREATE OR REPLACE FUNCTION passkeys_cap() RETURNS trigger AS $$ BEGIN
    PERFORM 1 FROM users WHERE id = NEW.user_id FOR UPDATE;
    IF (SELECT count(*) FROM passkeys WHERE user_id = NEW.user_id) >= 10 THEN RAISE EXCEPTION 'passkey cap' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW; END $$ LANGUAGE plpgsql`,
  (q) => q`CREATE OR REPLACE TRIGGER passkeys_cap BEFORE INSERT ON passkeys FOR EACH ROW EXECUTE FUNCTION passkeys_cap()`,
  // single-use challenges and one-time markers: kind 'reg' / 'auth' (WebAuthn), 'goog' (an OAuth state that was already used). id = SHA-256 of the secret.
  (q) => q`CREATE TABLE IF NOT EXISTS auth_challenges (
    id text PRIMARY KEY,
    kind text NOT NULL,
    user_id uuid,
    pre_hash text,
    expires_at timestamptz NOT NULL)`,
  (q) => q`CREATE INDEX IF NOT EXISTS auth_challenges_exp ON auth_challenges (expires_at)`,
  // viewer analytics (lib/viewlog.js, lib/stats.js). Visitors are anonymous: visitor_key is an HMAC of a random per-browser id, never an IP or user agent.
  (q) => q`CREATE TABLE IF NOT EXISTS deck_links (
    id text PRIMARY KEY,
    deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
    name text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    expires_at timestamptz,
    ask_email boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now())`,
  (q) => q`CREATE INDEX IF NOT EXISTS deck_links_deck ON deck_links (deck_id)`,
  (q) => q`CREATE TABLE IF NOT EXISTS deck_settings (
    deck_id text PRIMARY KEY REFERENCES decks(id) ON DELETE CASCADE,
    notify boolean NOT NULL DEFAULT true,
    ask_email boolean NOT NULL DEFAULT false)`,
  (q) => q`CREATE TABLE IF NOT EXISTS visits (
    id text PRIMARY KEY,
    deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
    link_id text REFERENCES deck_links(id) ON DELETE SET NULL,
    link_name text,
    visitor_key text NOT NULL,
    viewer_email text,
    user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    country text,
    device text NOT NULL DEFAULT 'desktop',
    n_slides int NOT NULL DEFAULT 0,
    slide_ids text NOT NULL DEFAULT '',
    seq int NOT NULL DEFAULT 0,
    events int NOT NULL DEFAULT 0,
    active_ms bigint NOT NULL DEFAULT 0,
    max_slide int NOT NULL DEFAULT 0,
    started_at timestamptz NOT NULL DEFAULT now(),
    last_at timestamptz NOT NULL DEFAULT now())`,
  (q) => q`CREATE INDEX IF NOT EXISTS visits_deck ON visits (deck_id, started_at DESC)`,
  (q) => q`CREATE INDEX IF NOT EXISTS visits_deck_key ON visits (deck_id, visitor_key)`,
  (q) => q`CREATE INDEX IF NOT EXISTS visits_started ON visits (started_at)`,
  (q) => q`CREATE TABLE IF NOT EXISTS visit_slides (
    visit_id text NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
    idx int NOT NULL,
    slide_id text NOT NULL,
    ms int NOT NULL DEFAULT 0,
    ord int NOT NULL DEFAULT 0,
    PRIMARY KEY (visit_id, idx))`,
  (q) => q`CREATE INDEX IF NOT EXISTS visit_slides_slide ON visit_slides (slide_id)`,
  // one row per (deck, viewer, day) that already caused an "opened" email: at most one per viewer per deck per day
  (q) => q`CREATE TABLE IF NOT EXISTS view_notices (
    deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
    visitor_key text NOT NULL,
    day date NOT NULL,
    PRIMARY KEY (deck_id, visitor_key, day))`,
  (q) => q`CREATE TABLE IF NOT EXISTS pro_waitlist (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now())`,
  // platform usage events for the product owner (lib/events.js): enums and numbers only, 24 months, user_id goes NULL with the account
  (q) => q`CREATE TABLE IF NOT EXISTS product_events (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    name text NOT NULL,
    props jsonb NOT NULL DEFAULT '{}'::jsonb)`,
  (q) => q`CREATE INDEX IF NOT EXISTS product_events_name ON product_events (name, at)`,
  // the security log (lib/audit.js): append only. The trigger refuses UPDATE, DELETE and TRUNCATE, except (1) the retention cleanup, which sets the
  // transaction-local setting decks.audit_prune = on in the same statement as its DELETE, and (2) the users delete trigger below, which replaces the
  // actor id of that user's rows with a non-reversible label (decks.audit_anon = on). No foreign keys: the log outlives decks and accounts.
  (q) => q`CREATE TABLE IF NOT EXISTS audit_log (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    actor_user_id uuid,
    actor_label text,
    actor_kind text NOT NULL CHECK (actor_kind IN ('user','admin','system','viewer')),
    action text NOT NULL,
    target_kind text NOT NULL DEFAULT '',
    target_id text NOT NULL DEFAULT '',
    deck_id text,
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    country text,
    device text)`,
  (q) => q`CREATE INDEX IF NOT EXISTS audit_at ON audit_log (at)`,
  (q) => q`CREATE INDEX IF NOT EXISTS audit_actor ON audit_log (actor_user_id, at)`,
  (q) => q`CREATE INDEX IF NOT EXISTS audit_target ON audit_log (target_kind, target_id, at)`,
  (q) => q`CREATE INDEX IF NOT EXISTS audit_deck ON audit_log (deck_id, at)`,
  (q) => q`CREATE OR REPLACE FUNCTION audit_guard() RETURNS trigger AS $$ BEGIN
    IF TG_OP = 'DELETE' AND current_setting('decks.audit_prune', true) = 'on' THEN RETURN OLD; END IF;
    IF TG_OP = 'UPDATE' AND current_setting('decks.audit_anon', true) = 'on'
      AND (to_jsonb(NEW) - 'actor_user_id' - 'actor_label' - 'target_id' - 'details') = (to_jsonb(OLD) - 'actor_user_id' - 'actor_label' - 'target_id' - 'details') THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'insufficient_privilege'; END $$ LANGUAGE plpgsql`,
  (q) => q`CREATE OR REPLACE TRIGGER audit_guard BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_guard()`,
  (q) => q`CREATE OR REPLACE TRIGGER audit_notruncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_guard()`,
  (q) => q`CREATE OR REPLACE FUNCTION audit_user_gone() RETURNS trigger AS $$ DECLARE lbl text; BEGIN
    lbl := 'deleted user #' || substr(md5(random()::text || clock_timestamp()::text || OLD.id::text), 1, 8);   -- random per deletion: not derivable from the id (rows of one deletion share it)
    PERFORM set_config('decks.audit_anon', 'on', true);
    UPDATE audit_log SET actor_user_id = NULL, actor_label = lbl WHERE actor_user_id = OLD.id;
    UPDATE audit_log SET target_id = lbl WHERE target_kind = 'user' AND target_id = OLD.id::text;
    UPDATE audit_log SET details = jsonb_set(details, '{member}', to_jsonb(lbl)) WHERE details->>'member' = OLD.id::text;
    PERFORM set_config('decks.audit_anon', 'off', true);
    INSERT INTO audit_log (actor_kind, action, target_kind, target_id) VALUES ('system', 'account.deleted', 'user', lbl);
    RETURN OLD; END $$ LANGUAGE plpgsql`,
  (q) => q`CREATE OR REPLACE TRIGGER audit_user_gone BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION audit_user_gone()`,
  // Databases made before head_seq/n/refs/pre_hash existed (every step above is IF NOT EXISTS, so this list simply runs again):
  (q) => q`ALTER TABLE login_tokens ADD COLUMN IF NOT EXISTS pre_hash text`,
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS head_seq bigint NOT NULL DEFAULT 0`,
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS refs text`,
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS preview text`,
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS slide_ids text`,   // playable slide ids, mirrored by commitUpdate (NULL = not computed yet: lib/decks.js ensureSlideIds)
  (q) => q`ALTER TABLE deck_updates ADD COLUMN IF NOT EXISTS n bigint`,
  // n is the per-deck position in the log, assigned by the compare-and-append (lib/decks.js). Existing rows get a position in seq
  // order, continuing after the deck's snapshot, and head_seq starts at the highest.
  (q) => q`UPDATE deck_updates u SET n = r.n FROM (
      SELECT x.seq, COALESCE(s.upto_seq, 0) + row_number() OVER (PARTITION BY x.deck_id ORDER BY x.seq) AS n
      FROM deck_updates x LEFT JOIN deck_snapshots s ON s.deck_id = x.deck_id WHERE x.n IS NULL) r WHERE u.seq = r.seq AND u.n IS NULL`,
  (q) => q`UPDATE decks d SET head_seq = GREATEST(COALESCE((SELECT max(n) FROM deck_updates WHERE deck_id = d.id), 0), COALESCE((SELECT upto_seq FROM deck_snapshots WHERE deck_id = d.id), 0)) WHERE d.head_seq = 0`,
  (q) => q`ALTER TABLE deck_updates ALTER COLUMN n SET NOT NULL`,
  (q) => q`CREATE UNIQUE INDEX IF NOT EXISTS deck_updates_n ON deck_updates (deck_id, n)`,
  // names (what a name may be: public/js/doc/name.js). name_set_at NULL = never confirmed: we ask once. seen_at: the first time an invited person opened the deck;
  // an invited person's name is shown to the people who share the deck only from then on, so typing an address into Share cannot be used to look names up.
  (q) => q`ALTER TABLE users ADD COLUMN IF NOT EXISTS name text`,
  // the length check is added NOT VALID (no scan under the exclusive lock) and validated after, once; the app validates names before they get here (public/js/doc/name.js)
  (q) => q`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_name_len') THEN ALTER TABLE users ADD CONSTRAINT users_name_len CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 200) NOT VALID; END IF; END $$`,
  (q) => q`ALTER TABLE users VALIDATE CONSTRAINT users_name_len`,
  (q) => q`ALTER TABLE users ADD COLUMN IF NOT EXISTS name_set_at timestamptz`,
  (q) => q`ALTER TABLE deck_members ADD COLUMN IF NOT EXISTS seen_at timestamptz`,
  // Account settings. Sessions record a coarse device label ("Chrome on Windows", from lib/devices.js: never the user agent itself), the country code and when the
  // session was last used (written at most every 10 minutes); all nullable, older sessions show as "Unknown device". (the per-deck
  // view-email mode default is users.notify_default, below).
  (q) => q`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device text`,
  (q) => q`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS country text`,
  (q) => q`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at timestamptz`,
  // How views are mailed (public/js/doc/notify.js): one mode per deck (NULL = derive from the old on/off switch: on is "links", off is "off") and a default for new decks
  (q) => q`ALTER TABLE deck_settings ADD COLUMN IF NOT EXISTS notify_mode text`,
  (q) => q`UPDATE deck_settings SET notify_mode = CASE WHEN notify THEN 'links' ELSE 'off' END WHERE notify_mode IS NULL`,
  (q) => q`ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_default text NOT NULL DEFAULT 'links'`,
  // the first open of each named link (the one instant email in the default mode), claimed atomically
  (q) => q`CREATE TABLE IF NOT EXISTS link_opened (
    link_id text PRIMARY KEY REFERENCES deck_links(id) ON DELETE CASCADE,
    at timestamptz NOT NULL DEFAULT now())`,
  // the daily summary: one row per owner per UTC day, claimed before sending, so a retry or a second run never mails it twice
  (q) => q`CREATE TABLE IF NOT EXISTS digests_sent (
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day date NOT NULL,
    decks int NOT NULL DEFAULT 0,
    sent_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, day))`,
  // ---- the admin dashboard (lib/admin*.js) ----
  // Suspension: a suspended account cannot sign in by any method and its sessions are revoked (lib/adminactions.js). plan / plan_until are reserved for billing (Phase 2): every account is 'free'.
  (q) => q`ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at timestamptz`,
  (q) => q`ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason text`,
  (q) => q`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'free'`,
  (q) => q`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_until timestamptz`,
  (q) => q`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_suspended_reason') THEN ALTER TABLE users ADD CONSTRAINT users_suspended_reason CHECK (suspended_reason IS NULL OR suspended_reason IN ('abuse','security','request','other')) NOT VALID; END IF; END $$`,
  (q) => q`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_plan_ok') THEN ALTER TABLE users ADD CONSTRAINT users_plan_ok CHECK (plan IN ('free','pro','pitch_pass')) NOT VALID; END IF; END $$`,
  (q) => q`CREATE INDEX IF NOT EXISTS users_created ON users (created_at)`,
  // where the one-off fill of activity_days from older rows has got to (lib/backfill.js: small batches from the daily clean-up and the admin "Count older decks" button, never in the migration)
  (q) => q`CREATE TABLE IF NOT EXISTS backfill_state (
    name text PRIMARY KEY,
    cursor text NOT NULL DEFAULT '',
    done boolean NOT NULL DEFAULT false)`,
  // Take-down: viewers and members get a neutral page, the owner a banner (lib/decks.js access(), api/d.js). effects: how many slides use each transition and focus step, mirrored by commitUpdate (lib/effects.js); NULL = not counted yet
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS taken_down_at timestamptz`,
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS taken_down_reason text`,
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS effects jsonb`,
  (q) => q`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decks_taken_down_reason') THEN ALTER TABLE decks ADD CONSTRAINT decks_taken_down_reason CHECK (taken_down_reason IS NULL OR taken_down_reason IN ('abuse','illegal','copyright','other')) NOT VALID; END IF; END $$`,
  (q) => q`CREATE INDEX IF NOT EXISTS decks_created ON decks (created_at)`,
  // the early-access list kept in the database (managed from the admin dashboard); ALLOWED_OWNERS stays a read-only fallback
  (q) => q`CREATE TABLE IF NOT EXISTS allowed_emails (
    email text PRIMARY KEY CHECK (email = lower(email)),
    added_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now())`,
  // one row per (person, UTC day, kind): 'seen' = used Decks while signed in, 'made' = created or edited a deck. Written at most once a day per kind; kept 24 months.
  (q) => q`CREATE TABLE IF NOT EXISTS activity_days (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day date NOT NULL,
    kind text NOT NULL CHECK (kind IN ('seen','made')),
    PRIMARY KEY (user_id, kind, day))`,
  (q) => q`CREATE INDEX IF NOT EXISTS activity_days_day ON activity_days (kind, day)`,
  // "Open for support": the typed reason for opening a private deck, kept apart from the security log (which holds only the reason's length and category), linked to the log row. 24 months.
  (q) => q`CREATE TABLE IF NOT EXISTS admin_access_reasons (
    id bigserial PRIMARY KEY,
    audit_id bigint,
    admin_id uuid,
    deck_id text NOT NULL,
    category text NOT NULL,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL)`,
  (q) => q`CREATE INDEX IF NOT EXISTS admin_access_deck ON admin_access_reasons (deck_id, admin_id, expires_at)`,
  // every email we send: the kind, who (an account, else a keyed hash: never an address of a non-account), and how it went. 90 days.
  (q) => q`CREATE TABLE IF NOT EXISTS email_log (
    id bigserial PRIMARY KEY,
    sent_at timestamptz NOT NULL DEFAULT now(),
    kind text NOT NULL,
    to_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    to_hash text,
    status text NOT NULL CHECK (status IN ('sent','failed','retried_default_sender')),
    provider_id text)`,
  (q) => q`CREATE INDEX IF NOT EXISTS email_log_at ON email_log (sent_at)`,
  // the scheduled jobs (cleanup, digest): one row per run. 90 days.
  (q) => q`CREATE TABLE IF NOT EXISTS cron_runs (
    id bigserial PRIMARY KEY,
    job text NOT NULL,
    started_at timestamptz NOT NULL,
    duration_ms int NOT NULL,
    ok boolean NOT NULL,
    counts jsonb NOT NULL DEFAULT '{}'::jsonb)`,
  (q) => q`CREATE INDEX IF NOT EXISTS cron_runs_job ON cron_runs (job, started_at DESC)`,
  // server errors from the top-level API handlers: the route, the status, the error class and a short scrubbed message (no bodies, no addresses, no tokens). 30 days.
  (q) => q`CREATE TABLE IF NOT EXISTS error_log (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    route text NOT NULL,
    status int NOT NULL,
    class text NOT NULL DEFAULT '',
    message text NOT NULL DEFAULT '')`,
  (q) => q`CREATE INDEX IF NOT EXISTS error_log_at ON error_log (at)`,
  // which limit a counter belongs to (the part of its name before the first colon: never an address) and its ceiling, so the dashboard can say how busy each one was
  (q) => q`ALTER TABLE rate_limits ADD COLUMN IF NOT EXISTS bucket text`,
  (q) => q`ALTER TABLE rate_limits ADD COLUMN IF NOT EXISTS lim int`,
];

export async function db() {
  if (!sql) {
    const url = DB_URL();
    if (!url) throw Object.assign(new Error('database not configured'), { code: 'NO_DB' });
    const { neon } = await import('@neondatabase/serverless');
    sql = neon(url);
  }
  const q = sql;
  ready ??= (async () => {
    const [r] = await q`SELECT count(*)::int AS t FROM information_schema.columns WHERE table_schema = current_schema()
      AND ((table_name = 'decks' AND column_name = 'preview') OR (table_name = 'login_tokens' AND column_name = 'pre_hash') OR (table_name = 'deck_updates' AND column_name = 'n') OR (table_name = 'stream_conns' AND column_name = 'expires_at') OR (table_name = 'passkeys' AND column_name = 'flagged_at') OR (table_name = 'auth_challenges' AND column_name = 'pre_hash') OR (table_name = 'visits' AND column_name = 'slide_ids') OR (table_name = 'product_events' AND column_name = 'props') OR (table_name = 'audit_log' AND column_name = 'actor_label') OR (table_name = 'decks' AND column_name = 'slide_ids') OR (table_name = 'users' AND column_name = 'name_set_at') OR (table_name = 'deck_members' AND column_name = 'seen_at') OR (table_name = 'sessions' AND column_name = 'last_seen_at') OR (table_name = 'users' AND column_name = 'notify_default') OR (table_name = 'deck_settings' AND column_name = 'notify_mode') OR (table_name = 'users' AND column_name = 'suspended_at'))`;
    const [tg] = await q`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname IN ('passkeys_cap', 'audit_guard', 'audit_notruncate', 'audit_user_gone')`;
    if (r?.t === 16 && tg?.n === 4) return;
    /* One transaction under an advisory lock: instances that start cold together queue instead of racing (no "trigger already exists", no window where
       the append-only guard or the passkey cap is dropped), and a lock that cannot be had in 3 s fails this request instead of hanging the site. */
    const lock = (t) => [t`SELECT pg_advisory_xact_lock(727401)`, t`SET LOCAL lock_timeout = '3s'`, t`SET LOCAL statement_timeout = '60s'`, ...SCHEMA.map((s) => s(t))];
    if (typeof q.transaction === 'function') await q.transaction(lock);
    else for (const step of SCHEMA) await step(q);   // a stand-in without transactions
  })().catch((e) => { ready = null; throw e; });
  await ready;
  return q;
}
/* bytea helpers: the HTTP driver returns Buffers/Uint8Arrays for bytea and takes hex strings; PGlite returns Uint8Array */
export const bytes = (v) => (v == null ? null : Buffer.isBuffer(v) ? v : Buffer.from(v));

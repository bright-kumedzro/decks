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
  (q) => q`DROP TRIGGER IF EXISTS passkeys_cap ON passkeys`,
  (q) => q`CREATE TRIGGER passkeys_cap BEFORE INSERT ON passkeys FOR EACH ROW EXECUTE FUNCTION passkeys_cap()`,
  // single-use challenges and one-time markers: kind 'reg' / 'auth' (WebAuthn), 'goog' (an OAuth state that was already used). id = SHA-256 of the secret.
  (q) => q`CREATE TABLE IF NOT EXISTS auth_challenges (
    id text PRIMARY KEY,
    kind text NOT NULL,
    user_id uuid,
    pre_hash text,
    expires_at timestamptz NOT NULL)`,
  (q) => q`CREATE INDEX IF NOT EXISTS auth_challenges_exp ON auth_challenges (expires_at)`,
  // Databases made before head_seq/n/refs/pre_hash existed (every step above is IF NOT EXISTS, so this list simply runs again):
  (q) => q`ALTER TABLE login_tokens ADD COLUMN IF NOT EXISTS pre_hash text`,
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS head_seq bigint NOT NULL DEFAULT 0`,
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS refs text`,
  (q) => q`ALTER TABLE decks ADD COLUMN IF NOT EXISTS preview text`,
  (q) => q`ALTER TABLE deck_updates ADD COLUMN IF NOT EXISTS n bigint`,
  // n is the per-deck position in the log, assigned by the compare-and-append (lib/decks.js). Existing rows get a position in seq
  // order, continuing after the deck's snapshot, and head_seq starts at the highest.
  (q) => q`UPDATE deck_updates u SET n = r.n FROM (
      SELECT x.seq, COALESCE(s.upto_seq, 0) + row_number() OVER (PARTITION BY x.deck_id ORDER BY x.seq) AS n
      FROM deck_updates x LEFT JOIN deck_snapshots s ON s.deck_id = x.deck_id WHERE x.n IS NULL) r WHERE u.seq = r.seq AND u.n IS NULL`,
  (q) => q`UPDATE decks d SET head_seq = GREATEST(COALESCE((SELECT max(n) FROM deck_updates WHERE deck_id = d.id), 0), COALESCE((SELECT upto_seq FROM deck_snapshots WHERE deck_id = d.id), 0)) WHERE d.head_seq = 0`,
  (q) => q`ALTER TABLE deck_updates ALTER COLUMN n SET NOT NULL`,
  (q) => q`CREATE UNIQUE INDEX IF NOT EXISTS deck_updates_n ON deck_updates (deck_id, n)`,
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
      AND ((table_name = 'decks' AND column_name = 'preview') OR (table_name = 'login_tokens' AND column_name = 'pre_hash') OR (table_name = 'deck_updates' AND column_name = 'n') OR (table_name = 'stream_conns' AND column_name = 'expires_at') OR (table_name = 'passkeys' AND column_name = 'flagged_at') OR (table_name = 'auth_challenges' AND column_name = 'pre_hash'))`;
    const [tg] = await q`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'passkeys_cap'`;
    if (r?.t === 6 && tg?.n === 1) return;
    for (const step of SCHEMA) await step(q);
  })().catch((e) => { ready = null; throw e; });
  await ready;
  return q;
}
/* bytea helpers: the HTTP driver returns Buffers/Uint8Arrays for bytea and takes hex strings; PGlite returns Uint8Array */
export const bytes = (v) => (v == null ? null : Buffer.isBuffer(v) ? v : Buffer.from(v));

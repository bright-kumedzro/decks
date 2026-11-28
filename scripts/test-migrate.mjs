// The schema migration: a database made before decks.head_seq / deck_updates.n existed is upgraded in place.  node scripts/test-migrate.mjs
import { memSql } from './lib/pg.mjs';
import { __setSql, db } from '../lib/db.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const sql = await memSql(); __setSql(sql);
console.log('migrating a database from before head_seq/n');
try {
  await sql`CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE, legacy_checked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())`;
  await sql`CREATE TABLE login_tokens (id text PRIMARY KEY, email text NOT NULL, code_hash text NOT NULL, attempts int NOT NULL DEFAULT 0, expires_at timestamptz NOT NULL, used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())`;
  await sql`CREATE TABLE decks (id text PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), title text NOT NULL DEFAULT 'Untitled deck', cover text, slide_count int NOT NULL DEFAULT 0, general_access text NOT NULL DEFAULT 'restricted', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz)`;
  await sql`CREATE TABLE deck_updates (seq bigserial PRIMARY KEY, deck_id text NOT NULL REFERENCES decks(id) ON DELETE CASCADE, update bytea NOT NULL, user_id uuid, created_at timestamptz NOT NULL DEFAULT now())`;
  await sql`CREATE TABLE deck_snapshots (deck_id text PRIMARY KEY REFERENCES decks(id) ON DELETE CASCADE, upto_seq bigint NOT NULL, state bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
  await sql`CREATE TABLE rate_limits (key text NOT NULL, win bigint NOT NULL, n int NOT NULL DEFAULT 0, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (key, win))`;
  const [{ id: uid }] = await sql`INSERT INTO users (email) VALUES ('a@example.com') RETURNING id`;
  for (const d of ['plain', 'snapped']) await sql`INSERT INTO decks (id, owner_id) VALUES (${d}, ${uid})`;
  for (let i = 0; i < 20; i++) await sql`INSERT INTO deck_updates (deck_id, update) VALUES (${i % 2 ? 'plain' : 'snapped'}, ${Buffer.from([i])})`;   // seq 1..20, interleaved
  await sql`DELETE FROM deck_updates WHERE deck_id = 'snapped' AND seq <= 6`;
  await sql`INSERT INTO deck_snapshots (deck_id, upto_seq, state) VALUES ('snapped', 6, ${Buffer.from([1])})`;
  await db();
  const rows = (d) => sql`SELECT n, seq FROM deck_updates WHERE deck_id = ${d} ORDER BY seq`;
  const plain = (await rows('plain')).map((r) => Number(r.n)), snapped = (await rows('snapped')).map((r) => Number(r.n));
  ok(plain.join() === '1,2,3,4,5,6,7,8,9,10', 'a deck without a snapshot: n = 1..k in seq order');
  ok(snapped[0] === 7 && snapped.every((n, i) => n === 7 + i), 'a deck with a snapshot: n continues after the snapshot position');
  const heads = Object.fromEntries((await sql`SELECT id, head_seq FROM decks`).map((r) => [r.id, Number(r.head_seq)]));
  ok(heads.plain === 10 && heads.snapped === 6 + snapped.length, `head_seq starts at the highest position (${JSON.stringify(heads)})`);
  ok((await sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'login_tokens' AND column_name = 'pre_hash'`).length === 1, 'login_tokens gets pre_hash');
  let dup = false; try { await sql`INSERT INTO deck_updates (deck_id, n, update) VALUES ('plain', 3, ${Buffer.from([9])})`; } catch { dup = true; }
  ok(dup, 'two rows can never share a position in a deck (unique index)');
  await db(); ok(true, 'running it again is harmless');
} catch (e) { console.error('TEST CRASHED', e); fail++; }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

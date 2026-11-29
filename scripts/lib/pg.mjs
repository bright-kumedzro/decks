// An in-memory Postgres (PGlite) with the same tagged-template shape as @neondatabase/serverless, for tests and the dev server.
import { PGlite } from '@electric-sql/pglite';
export async function memSql(dataDir) {
  const pg = new PGlite(dataDir);
  await pg.waitReady;
  const sql = (strings, ...values) => {
    const text = strings.reduce((a, s, i) => a + s + (i < values.length ? '$' + (i + 1) : ''), '');
    return pg.query(text, values).then((r) => r.rows);
  };
  /* the Neon driver's sql.transaction(fn): fn gets a tagged template that only describes a query, and returns the list to run in one transaction */
  sql.transaction = async (fn) => {
    const t = (strings, ...values) => ({ text: strings.reduce((a, s, i) => a + s + (i < values.length ? '$' + (i + 1) : ''), ''), values });
    const items = fn(t);
    return pg.transaction(async (tx) => { const out = []; for (const it of items) out.push((await tx.query(it.text, it.values)).rows); return out; });
  };
  sql.pg = pg;
  return sql;
}

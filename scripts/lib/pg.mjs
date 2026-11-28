// An in-memory Postgres (PGlite) with the same tagged-template shape as @neondatabase/serverless, for tests and the dev server.
import { PGlite } from '@electric-sql/pglite';
export async function memSql(dataDir) {
  const pg = new PGlite(dataDir);
  await pg.waitReady;
  const sql = (strings, ...values) => {
    const text = strings.reduce((a, s, i) => a + s + (i < values.length ? '$' + (i + 1) : ''), '');
    return pg.query(text, values).then((r) => r.rows);
  };
  sql.pg = pg;
  return sql;
}

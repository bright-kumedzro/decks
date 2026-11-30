/* Rate limits shared by every serverless instance: fixed-window counters in Postgres (table rate_limits). The key is hashed
   with the server secret, so no raw address or email is ever stored. limit() counts the attempt and answers whether it is
   still within the budget; spend() spends n units against several budgets at once and spends nothing unless all have room. */
import { createHmac } from 'node:crypto';
import { db } from './db.js';
import { secret } from './http.js';

const k = (key, windowMs) => createHmac('sha256', secret()).update(`rl|${windowMs}|${key}`).digest('base64url').slice(0, 32);
const bucketOf = (key) => { const b = String(key).split(/[:|]/)[0]; return /^[A-Za-z_]{1,24}$/.test(b) ? b : null; };   // the name of the limit, never what follows the colon (an address, an id)
const winOf = (windowMs) => Math.floor(Date.now() / windowMs);
/* the stored (hashed) key and window of a counter: for tests that need to put a counter at a given value */
export const counterOf = (key, windowMs) => ({ key: k(key, windowMs), win: winOf(windowMs) });

export async function limit(key, max, windowMs) {
  const q = await db();
  const [r] = await q`INSERT INTO rate_limits (key, win, n, bucket, lim) VALUES (${k(key, windowMs)}, ${winOf(windowMs)}, 1, ${bucketOf(key)}, ${max})
    ON CONFLICT (key, win) DO UPDATE SET n = rate_limits.n + 1, at = now() RETURNING n`;
  return r.n <= max;
}
export async function spend(budgets, n) {
  const q = await db();
  for (const [key, max, windowMs] of budgets) {
    const [r] = await q`SELECT n FROM rate_limits WHERE key = ${k(key, windowMs)} AND win = ${winOf(windowMs)}`;
    if ((r?.n || 0) + n > max) return false;
  }
  for (const [key, max, windowMs] of budgets) await q`INSERT INTO rate_limits (key, win, n, bucket, lim) VALUES (${k(key, windowMs)}, ${winOf(windowMs)}, ${n}, ${bucketOf(key)}, ${max}) ON CONFLICT (key, win) DO UPDATE SET n = rate_limits.n + ${n}, at = now()`;
  return true;
}
/* old windows are useless: the daily cleanup drops counters untouched for two days */
export async function sweepLimits() {
  const q = await db();
  return (await q`DELETE FROM rate_limits WHERE at < now() - interval '2 days' RETURNING 1`).length;
}
/* read a counter without counting: true while it is still below `max` */
export async function peek(key, max, windowMs) {
  const q = await db();
  const [r] = await q`SELECT n FROM rate_limits WHERE key = ${k(key, windowMs)} AND win = ${winOf(windowMs)}`;
  return (r?.n || 0) < max;
}

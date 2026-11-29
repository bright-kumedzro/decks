import { createHmac, timingSafeEqual } from 'node:crypto';

export const APP_URL = () => (process.env.APP_URL || 'https://decks.brightkumedzro.com').replace(/\/$/, '');

const MIN_SECRET = 32;
export const goodSecret = (s) => typeof s === 'string' && s.length >= MIN_SECRET;
export function secret() {
  const s = process.env.SESSION_SECRET;
  if (!goodSecret(s)) throw Object.assign(new Error('SESSION_SECRET not set (32+ characters)'), { code: 'NO_SECRET' });
  return s;
}
/* keys that may VERIFY a signature: the current secret, then SESSION_SECRET_PREVIOUS while a rotation is in progress */
const verifyKeys = () => [secret(), ...(goodSecret(process.env.SESSION_SECRET_PREVIOUS) ? [process.env.SESSION_SECRET_PREVIOUS] : [])];
const mac = (key, data, scope) => createHmac('sha256', key).update(scope + '|' + data).digest('base64url');
export const hmac = (data, scope = '') => mac(secret(), data, scope);
/* Owner ids come from their own long-lived key, so rotating SESSION_SECRET never orphans published decks.
   Falls back to SESSION_SECRET only when OWNER_KEY is unset: set OWNER_KEY before the first publish. */
export function ownerKey() {
  const k = process.env.OWNER_KEY;
  if (k !== undefined && k !== '') { if (!goodSecret(k)) throw Object.assign(new Error('OWNER_KEY too short'), { code: 'NO_SECRET' }); return k; }
  return secret();
}
export const ownerId = (email) => mac(ownerKey(), email, 'owner').slice(0, 32);
export const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

/* A small signed token: base64url(JSON).signature. Used for magic links and sessions, so no database is needed. */
export function sign(payload, scope) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + hmac(body, scope);
}
export function verify(token, scope) {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig || !verifyKeys().some((k) => safeEq(sig, mac(k, body, scope)))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return p && typeof p.exp === 'number' && p.exp > Date.now() ? p : null;
  } catch { return null; }
}

export function clientIp(req) {
  const h = req.headers || {};
  return (h['x-real-ip'] || h['x-forwarded-for'] || req.socket?.remoteAddress || '').toString().split(',')[0].trim() || 'unknown';
}

/* The address of a WebSocket upgrade, or '' when the platform gave none we can trust. The upgrade request's own socket address may be
   the proxy's, shared by everybody, so it is never used: x-real-ip, else the first hop of x-forwarded-for, else nothing (the caller then
   skips its per-address cap and keeps the per-user cap). */
export function edgeIp(req) {
  const h = req.headers || {};
  return String(h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || '').trim().slice(0, 64);
}

export function json(res, code, obj) {
  if (!res.getHeader?.('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(code).end(JSON.stringify(obj));
}

export function readBody(req, max = 10_000) {
  let b = req.body;
  if (b == null) return null;
  if (Buffer.isBuffer(b)) b = b.toString('utf8');
  if (typeof b === 'string') {
    if (b.length > max) return null;
    try { b = JSON.parse(b); } catch { return null; }
  } else if (JSON.stringify(b).length > max) return null;
  return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
}

/* CSRF for the JSON API: a content type cross-site forms cannot send, and an Origin that is ours. */
export function sameOrigin(req, types = /^application\/json/i) {
  if (!types.test(req.headers['content-type'] || '')) return false;
  return originOk(req);
}
/* the Origin header names this site (browsers always send it on a WebSocket handshake and on cross-site writes) */
export function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  let host;
  try { host = new URL(origin).host; } catch { return false; }
  const mine = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  let app = ''; try { app = new URL(APP_URL()).host; } catch {}
  return host === mine || host === app;
}
/* Rate limits live in the database, shared by every instance: see lib/limits.js. */

/* One cookie by exact name from the Cookie header (a plain parser: no regular expression built from a name, no partial matches). */
export function readCookie(req, name) {
  for (const part of String(req?.headers?.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

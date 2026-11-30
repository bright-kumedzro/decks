/* Email through Resend's REST API. No SDK. Tests and the dev server inject a stand-in. */
import { createHmac } from 'node:crypto';
let mailer = null;
export function __setMailer(fn) { mailer = fn; }
export const FROM_NOREPLY = () => process.env.FROM_NOREPLY || 'Decks <no-reply@brightkumedzro.com>';
export const mailConfigured = () => !!mailer || !!process.env.RESEND_API_KEY;

/* `to`, `from` and `replyTo` are checked here as well as by callers: no CR, LF or control character can reach a header. */
const headerSafe = (v) => typeof v === 'string' && !/[\u0000-\u001f\u007f]/.test(v);
/* `kind` says which email this is, for the email log (admin dashboard, System): one of MAIL_KINDS. */
export const MAIL_KINDS = ['sign_in', 'invite', 'view', 'digest', 'account_deleted', 'passkey', 'other'];
export async function sendMail({ to, subject, text, html, from, replyTo, kind = 'other' }) {
  const k = MAIL_KINDS.includes(kind) ? kind : 'other';
  let status = 'sent', id = null;
  try { const r = await deliver({ to, subject, text, html, from, replyTo }); id = r?.id || null; if (r?.retried) status = 'retried_default_sender'; return r; }
  catch (e) { status = 'failed'; throw e; }
  finally { await logMail(k, to, status, id); }
}
/* one row per email: an account is recorded by id, anybody else only by a keyed hash (never their address) */
async function logMail(kind, to, status, providerId) {
  try {
    const { db } = await import('./db.js'), { secret } = await import('./http.js');
    const q = await db(), addr = String(to || '').trim().toLowerCase();
    const [u] = await q`SELECT id FROM users WHERE email = ${addr}`;
    await q`INSERT INTO email_log (kind, to_user_id, to_hash, status, provider_id) VALUES (${kind}, ${u?.id || null}, ${u ? null : createHmac('sha256', secret()).update('mail|' + addr).digest('base64url').slice(0, 22)}, ${status}, ${providerId ? String(providerId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) : null})`;
  } catch { /* the log never stops a mail */ }
}
async function deliver({ to, subject, text, html, from, replyTo }) {
  if (!headerSafe(to) || (from && !headerSafe(from)) || (replyTo && !headerSafe(replyTo))) throw new Error('bad mail header');
  const mail = { to, subject: String(subject).replace(/[\r\n]+/g, ' ').slice(0, 200), text, html, from: from || FROM_NOREPLY(), ...(replyTo ? { replyTo } : {}) };
  if (mailer) { const r = await mailer(mail); return r && typeof r === 'object' && 'id' in r ? { id: r.id } : {}; }
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY not set');
  const post = (from) => fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  let r = await post(mail.from), retried = false;
  /* A person's name in the From display name (for example a non-ASCII one) can be refused by the provider with a 4xx that names the from field. One retry with our own
     default From, so the invitation is still sent; the log says why, never the name. */
  if (!r.ok && r.status >= 400 && r.status < 500 && mail.from !== FROM_NOREPLY()) {
    const why = (await r.text().catch(() => '')).slice(0, 2000);
    if (/from/i.test(why)) { console.error('mail: sender display name refused (' + r.status + '), retrying with the default sender'); r = await post(FROM_NOREPLY()); retried = true; }
  }
  if (!r.ok) throw new Error('resend ' + r.status);
  const j = await r.json().catch(() => null);
  return { id: typeof j?.id === 'string' ? j.id : null, retried };
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

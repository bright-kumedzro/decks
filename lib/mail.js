/* Email through Resend's REST API. No SDK. Tests and the dev server inject a stand-in. */
let mailer = null;
export function __setMailer(fn) { mailer = fn; }
export const FROM_NOREPLY = () => process.env.FROM_NOREPLY || 'Decks <no-reply@brightkumedzro.com>';
export const mailConfigured = () => !!mailer || !!process.env.RESEND_API_KEY;

/* `to`, `from` and `replyTo` are checked here as well as by callers: no CR, LF or control character can reach a header. */
const headerSafe = (v) => typeof v === 'string' && !/[\u0000-\u001f\u007f]/.test(v);
export async function sendMail({ to, subject, text, html, from, replyTo }) {
  if (!headerSafe(to) || (from && !headerSafe(from)) || (replyTo && !headerSafe(replyTo))) throw new Error('bad mail header');
  const mail = { to, subject: String(subject).replace(/[\r\n]+/g, ' ').slice(0, 200), text, html, from: from || FROM_NOREPLY(), ...(replyTo ? { replyTo } : {}) };
  if (mailer) return mailer(mail);
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY not set');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: mail.from, to: [mail.to], subject: mail.subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  if (!r.ok) throw new Error('resend ' + r.status);
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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
  const post = (from) => fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  let r = await post(mail.from);
  /* A person's name in the From display name (for example a non-ASCII one) can be refused by the provider with a 4xx that names the from field. One retry with our own
     default From, so the invitation is still sent; the log says why, never the name. */
  if (!r.ok && r.status >= 400 && r.status < 500 && mail.from !== FROM_NOREPLY()) {
    const why = (await r.text().catch(() => '')).slice(0, 2000);
    if (/from/i.test(why)) { console.error('mail: sender display name refused (' + r.status + '), retrying with the default sender'); r = await post(FROM_NOREPLY()); }
  }
  if (!r.ok) throw new Error('resend ' + r.status);
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Email through Resend's REST API. No SDK. Tests and the dev server inject a stand-in. */
let mailer = null;
export function __setMailer(fn) { mailer = fn; }
export const FROM_NOREPLY = () => process.env.FROM_NOREPLY || 'Decks <no-reply@brightkumedzro.com>';
export const mailConfigured = () => !!mailer || !!process.env.RESEND_API_KEY;

export async function sendMail({ to, subject, text, html, from }) {
  const mail = { to, subject: String(subject).replace(/[\r\n]+/g, ' ').slice(0, 200), text, html, from: from || FROM_NOREPLY() };
  if (mailer) return mailer(mail);
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY not set');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: mail.from, to: [mail.to], subject: mail.subject, text, html }),
  });
  if (!r.ok) throw new Error('resend ' + r.status);
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

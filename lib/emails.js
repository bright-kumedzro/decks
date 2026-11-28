/* The sign-in email, in Bright Kumedzro's light system: table layout, inline styles, 560 px card, one soft accent pill. */
import { esc } from './mail.js';
import { APP_URL } from './http.js';

const FONT = "'Plus Jakarta Sans', -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const INK = '#0c0c0c', BODY = '#3f3f46', MUTED = '#71717a', LINE = '#e4e4e7', GROUND = '#f4f4f5', ACCENT = '#33adff';

function button(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 8px"><tr>
    <td align="center" bgcolor="${ACCENT}" style="background:${ACCENT};border-radius:999px">
      <a href="${esc(href)}" target="_blank" style="display:inline-block;padding:15px 34px;font-family:${FONT};font-size:16px;font-weight:700;line-height:20px;color:#04121c;text-decoration:none;border-radius:999px">${esc(label)}</a>
    </td></tr></table>`;
}

export function signInEmail({ link, minutes = 15 }) {
  const subject = 'Your sign-in link';
  const text = `Decks by Bright Kumedzro

Sign in to Decks:
${link}

The link works once and expires in ${minutes} minutes.
Didn't ask for this? Ignore this email and nothing happens.
`;
  const mark = `${APP_URL()}/email-mark.png`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>Decks by Bright Kumedzro</title></head>
<body style="margin:0;padding:0;background:${GROUND};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${GROUND};font-size:1px;line-height:1px">Your sign-in link works once and expires in ${minutes} minutes.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${GROUND}" style="background:${GROUND}"><tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px">
    <tr><td style="padding:0 4px 20px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="vertical-align:middle"><img src="${esc(mark)}" width="40" height="40" alt="BK" style="display:block;border:0;border-radius:11px"></td>
      <td style="vertical-align:middle;padding-left:12px;font-family:${FONT};font-size:15px;font-weight:700;color:${INK}">Decks</td>
    </tr></table></td></tr>
    <tr><td bgcolor="#ffffff" style="background:#ffffff;border:1px solid ${LINE};border-radius:20px;padding:36px 32px;font-family:${FONT};color:${BODY};font-size:16px;line-height:26px">
      <h1 style="margin:0 0 12px;font-family:${FONT};font-size:26px;line-height:32px;font-weight:700;letter-spacing:-0.02em;color:${INK}">Sign in to Decks</h1>
      <p style="margin:0;color:${BODY}">Press the button to finish signing in. Decks is made by Bright Kumedzro.</p>
      ${button(link, 'Sign in')}
      <p style="margin:20px 0 0;font-size:14px;line-height:22px;color:${MUTED}">The link works once and expires in ${minutes} minutes. Didn't ask for this? Ignore this email and nothing happens.</p>
      <p style="margin:24px 0 0;padding-top:20px;border-top:1px solid ${LINE};font-size:12px;line-height:18px;color:${MUTED}">Button not working? Copy this link into your browser:<br><a href="${esc(link)}" style="color:${MUTED};word-break:break-all">${esc(link)}</a></p>
    </td></tr>
    <tr><td style="padding:22px 8px 0;font-family:${FONT};font-size:13px;line-height:20px;color:${MUTED}">Decks by <a href="https://www.brightkumedzro.com" target="_blank" rel="noopener" style="color:${MUTED}">Bright Kumedzro</a></td></tr>
  </table>
</td></tr></table>
</body></html>`;
  return { subject, text, html };
}

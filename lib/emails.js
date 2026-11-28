/* The two transactional emails, in Bright Kumedzro's light system (same pattern as the Feedback app): table layout, inline
   styles, 560 px card on a light grey ground, ink text, brand blue for actions, no web fonts, no tracking pixels.
   Images: the logo, and (live email only) the deck's own cover card. The sign-in email never carries anything user-made
   except the deck title, which is escaped: it is sent on an unauthenticated request. Every dynamic value goes through esc(). */
import { esc } from './mail.js';
import { APP_URL } from './http.js';

const FONT = "'Plus Jakarta Sans', -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const INK = '#0c0c0c', BODY = '#3f3f46', MUTED = '#71717a', LINE = '#e4e4e7', GROUND = '#f4f4f5', ACCENT = '#33adff', TINT = '#eff8ff';
const BRAND = 'https://www.brightkumedzro.com';

/* A deck title coming from a request: a string, control and line-break characters removed, whitespace collapsed, at most 80
   characters (counted as characters, not UTF-16 units). Anything else gives ''. HTML is NOT stripped here: it is escaped
   where it is printed, so a title like "Q3 <b>review</b>" stays readable text. */
export function cleanDeckTitle(v) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...s].slice(0, 80).join('').trim();
}

/* An optional note from the owner: plain text, line breaks kept (at most three in a row), other control characters removed,
   at most 280 characters. Escaped where printed. */
export function cleanNote(v) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]|[\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return [...s].slice(0, 280).join('').trim();
}

/* The name shown next to the no-reply address: the owner's mailbox name, letters, digits and . _ - only, so no quote, angle
   bracket or line break can end up in the From header. */
export function viaName(ownerEmail) {
  const n = String(ownerEmail || '').split('@')[0].replace(/[^A-Za-z0-9._-]+/g, ' ').trim().slice(0, 30).trim();
  return `${n || 'Someone'} via Decks`;
}

const p = (html, style = '') => `<p style="margin:0;${style}">${html}</p>`;

function button(href, label, { primary = true } = {}) {
  const bg = primary ? ACCENT : '#ffffff', fg = primary ? '#04121c' : INK, border = primary ? ACCENT : LINE;
  return `<td align="center" bgcolor="${bg}" style="background:${bg};border:1px solid ${border};border-radius:999px">
      <a href="${esc(href)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:15px;font-weight:700;line-height:20px;color:${fg};text-decoration:none;border-radius:999px">${esc(label)}</a></td>`;
}
const buttons = (...cells) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 4px"><tr>${cells.filter(Boolean).join('<td style="width:10px">&nbsp;</td>')}</tr></table>`;
const chip = (text) => `<span style="display:inline-block;margin:0 6px 6px 0;padding:5px 12px;border-radius:999px;background:${GROUND};font-size:13px;line-height:18px;font-weight:600;color:${BODY};white-space:nowrap">${text}</span>`;

function steps(items) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items.map(([lead, line], i) => `<tr>
      <td width="34" style="width:34px;padding:9px 0;vertical-align:top"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="${ACCENT}" style="width:24px;height:24px;background:${ACCENT};border-radius:999px;font-family:${FONT};font-size:12px;line-height:24px;font-weight:800;color:#04121c">${i + 1}</td></tr></table></td>
      <td style="padding:9px 0;vertical-align:top;font-family:${FONT};font-size:15px;line-height:22px;color:${BODY}"><strong style="color:${INK}">${lead}</strong>${line ? `<br><span style="font-size:14px;color:${MUTED}">${line}</span>` : ''}</td>
    </tr>`).join('')}</table>`;
}

const panel = (label, inner, { bg = GROUND } = {}) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0"><tr><td bgcolor="${bg}" style="background:${bg};border-radius:16px;padding:18px 20px 10px">
      <div style="font-family:${FONT};font-size:12px;line-height:18px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${MUTED}">${label}</div>
      ${inner}
    </td></tr></table>`;

function shell({ preheader, body, footer }) {
  const mark = `${APP_URL()}/email-mark.png`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>Decks by Bright Kumedzro</title></head>
<body style="margin:0;padding:0;background:${GROUND};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${GROUND};font-size:1px;line-height:1px">${esc(preheader)}${'&#847; &zwnj; '.repeat(30)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${GROUND}" style="background:${GROUND}"><tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px">
    <tr><td style="padding:0 4px 20px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="vertical-align:middle"><img src="${esc(mark)}" width="40" height="40" alt="BK" style="display:block;border:0;border-radius:11px"></td>
      <td style="vertical-align:middle;padding-left:12px;font-family:${FONT};font-size:16px;line-height:18px;font-weight:700;color:${INK}">Decks<br><a href="${BRAND}" style="font-size:10px;line-height:14px;font-weight:600;letter-spacing:0.14em;text-transform:uppercase;color:${MUTED};text-decoration:none">by Bright Kumedzro</a></td>
    </tr></table></td></tr>
    <tr><td bgcolor="#ffffff" style="background:#ffffff;border:1px solid ${LINE};border-top:4px solid ${ACCENT};border-radius:20px;padding:32px 32px 30px;font-family:${FONT};color:${BODY};font-size:16px;line-height:26px">
      ${body}
    </td></tr>
    <tr><td style="padding:22px 8px 0;font-family:${FONT};font-size:13px;line-height:20px;color:${MUTED}">${footer}</td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

const eyebrow = (t) => p(esc(t), `margin:0 0 8px;font-size:12px;line-height:18px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${MUTED}`);
const h1 = (html) => `<h1 style="margin:0 0 10px;font-family:${FONT};font-size:26px;line-height:32px;font-weight:800;letter-spacing:-0.02em;color:${INK}">${html}</h1>`;
const brandFooter = `Decks by <a href="${BRAND}" target="_blank" rel="noopener" style="color:${MUTED}">Bright Kumedzro</a>`;

/* Sign-in. `deck` (optional, already cleaned or raw: it is cleaned again) names what the person is publishing. */
export function signInEmail({ link, minutes = 15, deck = '' }) {
  const title = cleanDeckTitle(deck);
  const subject = 'Your sign-in link';
  const lead = title ? `Sign in to publish “${title}”` : 'Sign in to Decks';
  const text = [
    'Decks by Bright Kumedzro', '',
    `${lead}:`, link, '',
    `The link works once and expires in ${minutes} minutes.`, '',
    'What happens next:',
    '1. Open this link and press Sign in.',
    '2. Go back to your Decks tab. Publishing continues by itself.',
    '3. We email you the link to your live deck.', '',
    'Didn’t ask for this? Ignore this email and nothing happens. Nobody can sign in without this link.',
  ].join('\n') + '\n';
  const html = shell({
    preheader: `${title ? `Publish “${title}”: ` : ''}tap to sign in. The link works once and expires in ${minutes} minutes.`,
    body: `${eyebrow(title ? 'Sign in to publish' : 'Sign in')}
      ${h1(title ? `Sign in to publish<br>“${esc(title)}”` : 'Here’s your sign-in link')}
      ${p(title ? 'Press the button, then go back to your Decks tab. Your deck publishes from there.' : 'Press the button to finish signing in to Decks.', `color:${BODY}`)}
      ${buttons(button(link, 'Sign in to Decks'))}
      <div style="margin:14px 0 0">${chip(`⏱&nbsp; Expires in ${minutes} minutes`)}${chip('🔒&nbsp; Works once')}</div>
      ${panel('What happens next', steps([
        ['Open this link', 'Check the address it names is yours, then press Sign in.'],
        ['Go back to your Decks tab', 'Publishing continues by itself. Keep that tab open.'],
        ['We email you the link', 'To your live deck, ready to share.'],
      ]), { bg: TINT })}
      ${panel('Didn’t ask for this?', p('Ignore this email and nothing happens. Nobody can sign in without this link.', `padding:6px 0 10px;font-size:14px;line-height:22px;color:${BODY}`))}
      ${p(`Button not working? Copy this link into your browser:<br><a href="${esc(link)}" style="color:${MUTED};word-break:break-all">${esc(link)}</a>`, `margin:24px 0 0;font-size:12px;line-height:18px;color:${MUTED}`)}`,
    footer: brandFooter,
  });
  return { subject, text, html };
}

/* Sent once, after a deck's first publish. The cover is the deck's own card image (a public https URL on the Blob store). */
export function liveEmail({ title, slides, url, cover = '' }) {
  const t = String(title || 'Untitled deck');
  const n = Math.max(0, slides | 0);
  const count = `${n} slide${n === 1 ? '' : 's'}`;
  const subject = `Your deck is live: ${t}`.slice(0, 100);
  const text = [
    'Decks by Bright Kumedzro', '',
    `Your deck is live: ${t}`, `${count}`, '',
    `Open your deck: ${url}`, '',
    'Share it: copy the link above. Anyone with it can view the deck; it is not listed anywhere.', '',
    'To take it down: open Decks, then Decks, then Published, then Unpublish.',
    '', 'Decks by Bright Kumedzro: ' + BRAND,
  ].join('\n') + '\n';
  const img = /^https?:\/\//i.test(cover) ? `<a href="${esc(url)}" target="_blank" style="display:block;margin:20px 0 0"><img src="${esc(cover)}" width="496" alt="${esc(t)}" style="display:block;width:100%;max-width:496px;height:auto;border:1px solid ${LINE};border-radius:12px"></a>` : '';
  const html = shell({
    preheader: `${t}: ${count}. Anyone with the link can view it.`,
    body: `${eyebrow('Published')}
      ${h1('Your deck is live')}
      ${p(`<strong style="color:${INK}">${esc(t)}</strong>`, 'font-size:17px;line-height:26px')}
      ${img}
      <div style="margin:16px 0 0">${chip(esc(count))}${chip('🔗&nbsp; Unlisted link')}</div>
      ${buttons(button(url, 'Open your deck'))}
      ${panel('Share it', p(`Copy this link. Anyone who has it can view the deck.<br><a href="${esc(url)}" style="color:${INK};font-weight:600;word-break:break-all">${esc(url)}</a>`, `padding:6px 0 10px;font-size:14px;line-height:22px;color:${BODY}`), { bg: TINT })}
      ${p(`Need to take it down? Open Decks, then <strong>Decks</strong>, then <strong>Published</strong>, then <strong>Unpublish</strong>. The link stops working at once.`, `margin:22px 0 0;font-size:13px;line-height:20px;color:${MUTED}`)}`,
    footer: `You get this once, the first time a deck is published. Updates do not send another.<br>${brandFooter}`,
  });
  return { subject, text, html };
}

/* Sent to each person the owner shares a deck with, one email per recipient (nobody sees the other recipients). The owner's
   address is shown so the recipient knows who it is from, and is the Reply-To. The note is the owner's own words, escaped. */
export function inviteEmail({ owner, title, slides, url, cover = '', note = '' }) {
  const t = String(title || 'Untitled deck'), o = String(owner || '');
  const n = Math.max(0, slides | 0), count = n + ' slide' + (n === 1 ? '' : 's');
  const nt = cleanNote(note);
  const subject = `${o} shared a deck with you: ${t}`.slice(0, 120);
  const text = [
    'Decks by Bright Kumedzro', '',
    `${o} shared a deck with you: ${t} (${count})`, '',
    ...(nt ? [`“${nt}”`, ''] : []),
    `Open the deck: ${url}`, '',
    `You got this because ${o} shared it with you. Reply to this email to answer them.`,
    'Decks by Bright Kumedzro: ' + BRAND,
  ].join('\n') + '\n';
  const img = /^https?:\/\//i.test(cover) ? `<a href="${esc(url)}" target="_blank" style="display:block;margin:20px 0 0"><img src="${esc(cover)}" width="496" alt="${esc(t)}" style="display:block;width:100%;max-width:496px;height:auto;border:1px solid ${LINE};border-radius:12px"></a>` : '';
  const quote = nt ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 0"><tr><td bgcolor="${GROUND}" style="background:${GROUND};border-left:3px solid ${ACCENT};border-radius:10px;padding:14px 18px;font-family:${FONT};font-size:16px;line-height:25px;color:${INK};white-space:pre-wrap;word-break:break-word">${esc(nt)}</td></tr></table>` : '';
  const html = shell({
    preheader: `${o} shared “${t}” with you (${count}).`,
    body: `${eyebrow('Shared with you')}
      ${h1(`${esc(o)} shared a deck with you`)}
      ${p(`<strong style="color:${INK}">${esc(t)}</strong>`, 'font-size:17px;line-height:26px')}
      ${img}
      <div style="margin:16px 0 0">${chip(esc(count))}</div>
      ${quote}
      ${buttons(button(url, 'Open the deck'))}
      ${p(`Or copy this link:<br><a href="${esc(url)}" style="color:${MUTED};word-break:break-all">${esc(url)}</a>`, `margin:18px 0 0;font-size:13px;line-height:20px;color:${MUTED}`)}`,
    footer: `You got this because ${esc(o)} shared it with you. Reply to this email to answer them.<br>${brandFooter}`,
  });
  return { subject, text, html };
}

/* Decks transactional emails: sign-in (code first, then a link) and the share invite (view or edit). There is no "your deck is live" email: sharing is not a publish step any more, so nothing happens once that deserves a message.

   Design system (Bright Kumedzro's: the portfolio's black pill buttons, near-black ink, one brand blue for links):
   - A white page, 560 px column, left aligned, generous rhythm (8 px grid). No grey ground, no coloured panels, no emoji:
     hierarchy comes from type size, weight and space.
   - One primary action per email, a black pill. Links in an accessible blue.
   - The deck is shown as an object: a bordered card with the cover full-bleed on top, then title, meta and the action.
   - Invites lead with who sent it (initial avatar, name, address): that is what a recipient uses to decide to trust it.
   - Light by default; Apple Mail / Outlook apps get a real dark version via prefers-color-scheme (Gmail keeps light).
   - Table layout + inline styles for every client; classes only carry the dark and phone overrides.
   Safety: every dynamic value goes through esc(). Images: the logo, and the deck's own cover card on live/invite emails
   (an https URL on our Blob store). The sign-in email carries nothing a requester typed except the address it is sent to: it is the same text for everyone. */
import { esc } from './mail.js';
import { APP_URL } from './http.js';
import { nameOrEmpty, initialsOf } from '../public/js/doc/name.js';

const FONT = "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";
const INK = '#0c0c0c', BODY = '#3f3f46', MUTED = '#71717a', LINE = '#e7e7e4', SURFACE = '#f6f6f5', LINK = '#0070c9';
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

/* The name shown next to the no-reply address: "<Name> via Decks" with the sender's chosen name (it passed cleanName: letters, marks, spaces and . ' - only,
   so no quote, angle bracket, backslash or line break can end up in the From header; it is put in double quotes because of the dots), else the owner's
   mailbox name, letters, digits and . _ - only. The address itself is always ours (deckroutes.js). */
export function viaName(ownerEmail, name = '') {
  const v = [...nameOrEmpty(name)].slice(0, 40).join('').trim();
  if (v) return `"${v} via Decks"`;
  const n = String(ownerEmail || '').split('@')[0].replace(/[^A-Za-z0-9._-]+/g, ' ').trim().slice(0, 30).trim();
  return `${n || 'Someone'} via Decks`;
}

/* A friendly display name from an address: "ama.mensah@x.com" -> "Ama Mensah". Falls back to the mailbox as typed. */
function displayName(email) {
  const local = String(email || '').split('@')[0];
  const parts = local.split(/[._-]+/).filter(Boolean);
  if (parts.length && parts.every((w) => /^[\p{L}]{2,20}$/u.test(w))) return parts.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  return local || 'Someone';
}
const AVATAR = ['#0070c9', '#7c3aed', '#c2410c', '#047857', '#be123c', '#a16207'];
const avatarColor = (s) => AVATAR[[...String(s)].reduce((a, c) => (a + c.codePointAt(0)) % 997, 0) % AVATAR.length];

/* ---------- building blocks ---------- */
const sp = (h) => `<div style="height:${h}px;line-height:${h}px;font-size:1px">&nbsp;</div>`;
const p = (html, style = '', cls = 'c-body') => `<p class="${cls}" style="margin:0;font-family:${FONT};font-size:16px;line-height:26px;color:${BODY};${style}">${html}</p>`;
const h1 = (html) => `<h1 class="c-ink" style="margin:0;font-family:${FONT};font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.025em;color:${INK}">${html}</h1>`;
const small = (html, style = '') => p(html, `font-size:13px;line-height:20px;color:${MUTED};${style}`, 'c-muted');
const a = (href, label, style = '') => `<a href="${esc(href)}" target="_blank" class="c-link" style="color:${LINK};text-decoration:underline;${style}">${label}</a>`;
const rule = (m = 32) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:${m}px 0"><tr><td class="c-line" style="border-top:1px solid ${LINE};font-size:1px;line-height:1px">&nbsp;</td></tr></table>`;

// the primary action: the portfolio's black pill; full width on phones. bgcolor on the cell keeps it solid where link styles are stripped.
function button(href, label, { block = false } = {}) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btn-wrap" ${block ? 'width="100%"' : ''}><tr>
    <td align="center" bgcolor="${INK}" class="btn" style="background:${INK};border-radius:999px">
      <a href="${esc(href)}" target="_blank" class="btn-a" style="display:block;padding:14px 28px;font-family:${FONT};font-size:15px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:999px;text-align:center">${esc(label)}</a>
    </td></tr></table>`;
}

// a numbered list without decoration: quiet numerals, a bold lead, a muted line
function steps(items) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items.map(([lead, line], i) => `<tr>
      <td width="28" valign="top" class="c-muted" style="width:28px;padding:0 0 14px;font-family:${FONT};font-size:15px;line-height:24px;font-weight:600;color:${MUTED}">${i + 1}.</td>
      <td valign="top" style="padding:0 0 14px;font-family:${FONT};font-size:15px;line-height:24px">
        <span class="c-ink" style="color:${INK};font-weight:600">${lead}</span>${line ? `<br><span class="c-muted" style="color:${MUTED}">${line}</span>` : ''}
      </td></tr>`).join('')}</table>`;
}

// the deck as an object: cover full-bleed, then title, meta and (optionally) the action
function deckCard({ title, meta, url, cover, action }) {
  const img = /^https?:\/\//i.test(cover || '')
    ? `<tr><td style="padding:0;border-bottom:1px solid ${LINE}" class="c-line"><a href="${esc(url)}" target="_blank" style="display:block"><img src="${esc(cover)}" width="558" alt="${esc(title)}" style="display:block;width:100%;max-width:558px;height:auto;border:0;border-radius:15px 15px 0 0"></a></td></tr>`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="card c-line" style="border:1px solid ${LINE};border-radius:16px;border-collapse:separate">
    ${img}
    <tr><td class="pad" style="padding:22px 24px 24px">
      <p class="c-ink" style="margin:0;font-family:${FONT};font-size:19px;line-height:26px;font-weight:700;letter-spacing:-0.01em;color:${INK}">${esc(title)}</p>
      <p class="c-muted" style="margin:4px 0 0;font-family:${FONT};font-size:14px;line-height:20px;color:${MUTED}">${meta}</p>
      ${action ? sp(20) + action : ''}
    </td></tr></table>`;
}

function shell({ preheader, body, footer }) {
  const mark = `${APP_URL()}/email-mark.png`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>Decks</title>
<style>
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  @media (prefers-color-scheme: dark) {
    .bg { background: #0c0c0c !important; }
    .c-ink { color: #f4f4f2 !important; } .c-body { color: #c9c9c6 !important; } .c-muted { color: #8d8d8d !important; }
    .c-link { color: #5cbcff !important; } .c-line { border-color: #2a2a2a !important; }
    .card { background: #141414 !important; } .surface { background: #161616 !important; }
    .btn { background: #f4f4f2 !important; } .btn-a { color: #0c0c0c !important; }
  }
  @media only screen and (max-width: 600px) {
    .outer { padding: 28px 20px 36px !important; } .pad { padding: 20px 20px 22px !important; }
    .btn-wrap { width: 100% !important; } .btn-a { padding: 15px 20px !important; }
    h1 { font-size: 25px !important; line-height: 31px !important; }
  }
</style></head>
<body class="bg" style="margin:0;padding:0;background:#ffffff;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:#ffffff">${esc(preheader)}${'&#847; &zwnj; '.repeat(40)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" bgcolor="#ffffff" style="background:#ffffff"><tr><td align="center" class="outer" style="padding:44px 24px 48px">
  <table role="article" aria-label="Decks" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px">
    <tr><td style="padding:0 0 36px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td valign="middle"><img src="${esc(mark)}" width="28" height="28" alt="" style="display:block;border:0;border-radius:8px"></td>
      <td valign="middle" class="c-ink" style="padding-left:10px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:700;letter-spacing:-0.01em;color:${INK}">Decks</td>
    </tr></table></td></tr>
    <tr><td style="font-family:${FONT}">${body}</td></tr>
    <tr><td>${rule(40)}${footer}
      ${small(`${a(APP_URL(), 'Decks', `color:${MUTED}`)} by ${a(BRAND, 'Bright Kumedzro', `color:${MUTED}`)} &nbsp;·&nbsp; Present the slides you already have.`, 'margin-top:10px')}
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

/* ---------- 1. Sign-in: the 6-digit code first (type it in the tab you are in), the button second. ---------- */
const codeBlock = (code) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="left" class="surface c-line" bgcolor="${SURFACE}" style="background:${SURFACE};border:1px solid ${LINE};border-radius:16px;padding:22px 24px">
    <p class="c-muted" style="margin:0 0 8px;font-family:${FONT};font-size:13px;line-height:18px;font-weight:600;color:${MUTED}">Your sign-in code</p>
    <p class="c-ink" style="margin:0;font-family:${MONO};font-size:40px;line-height:48px;font-weight:700;letter-spacing:0.28em;color:${INK};-webkit-user-select:all;user-select:all">${esc(code)}</p>
  </td></tr></table>`;
export function signInEmail({ link, code, minutes = 10 }) {
  const subject = `${code} is your Decks sign-in code`;
  const text = [
    'Decks by Bright Kumedzro', '',
    'Sign in to Decks.', '',
    `Your code: ${code}`, '',
    'Or open this link and press Sign in:', link, '',
    `The code and the link expire in ${minutes} minutes and work once.`, '',
    'Didn’t ask for this? Ignore this email and nothing happens. Nobody can sign in without the code or the link.',
  ].join('\n') + '\n';
  const html = shell({
    preheader: `Your code is ${code}. It expires in ${minutes} minutes.`,
    body: `${h1('Your sign-in code')}
      ${sp(14)}${p('Type this code in the Decks tab where you asked to sign in. No password needed.')}
      ${sp(24)}${codeBlock(code)}
      ${sp(24)}${p('Prefer a link? This one signs you in on the device you open it on.', 'margin-bottom:0')}
      ${sp(16)}${button(link, 'Sign in to Decks')}
      ${sp(14)}${small(`Expires in ${minutes} minutes &nbsp;·&nbsp; Works once`)}`,
    footer: `${small('<strong style="font-weight:600">Didn’t ask for this?</strong> You can safely ignore this email. Nobody can sign in without the code or the link.')}
      ${small(`Button not working? Paste this into your browser: ${a(link, esc(link), 'word-break:break-all;color:' + MUTED)}`, 'margin-top:10px')}`,
  });
  return { subject, text, html };
}

/* ---------- 1b. Sent to the account holder when a passkey is added (the alarm for a hijacked session). ---------- */
export function passkeyAddedEmail({ name, when, link, person = '' }) {
  const hi = nameOrEmpty(person).split(' ')[0];   // greets by name when the account has one
  const stamp = new Date(when).toUTCString().replace(' GMT', ' UTC');
  const subject = 'A passkey was added to your Decks account';
  const text = [
    'Decks by Bright Kumedzro', '',
    ...(hi ? [`Hi ${hi},`, ''] : []),
    'A passkey was added to your Decks account.', '',
    `Device: ${name}`, `Time: ${stamp}`, '',
    'Wasn’t you? Sign in, remove it under Profile, Passkeys, then sign out your other devices under Devices:', link, '',
    'If this was you, there is nothing to do.',
  ].join('\n') + '\n';
  const html = shell({
    preheader: 'A passkey was added to your account.',
    body: `${h1('A passkey was added')}
      ${sp(14)}${p(`${hi ? `Hi ${esc(hi)}, a` : 'A'} passkey can now sign in to your Decks account.`)}
      ${sp(16)}${p(`<strong style="font-weight:600">Device:</strong> ${esc(name)}<br><strong style="font-weight:600">Time:</strong> ${esc(stamp)}`)}
      ${sp(16)}${p('If this wasn’t you, sign in, remove it under Profile, Passkeys, then sign out your other devices under Devices.', 'margin-bottom:0')}
      ${sp(16)}${button(link, 'Open Decks')}`,
    footer: `${small('If this was you, there is nothing to do.')}`,
  });
  return { subject, text, html };
}

/* ---------- 2. Sent to each person the owner shares a deck with (one email each; nobody sees the other recipients). ---------- */
/* ---------- 3. "Someone just opened your deck": to the deck owner. Names the viewer only as the owner will see it in Analytics
   (the address a viewer typed at an email gate, the invited person's address, or just "Someone"). One click turns these off. ---------- */
const DEVICE = { phone: 'a phone', tablet: 'a tablet', desktop: 'a computer' };
export function viewEmail({ title, who = '', whoEmail = '', entered = false, linkName = '', country = '', device = '', firstLink = false, mode = 'every', url, unsubUrl }) {
  const t = cleanDeckTitle(title) || 'Untitled deck', w = String(who || '').slice(0, 254);
  // a typed address is not verified and never goes in the subject; it is plain text in the body, labelled as entered, not as a fact
  const name = !w ? 'Someone' : entered ? 'Someone' : w, lead = entered && w ? `Someone who entered ${w} (not verified) opened` : `${name} just opened`;
  let place = '';
  try { place = /^[A-Z]{2}$/.test(country) ? new Intl.DisplayNames(['en'], { type: 'region' }).of(country) : ''; } catch { place = ''; }
  const bits = [linkName ? `through the link “${cleanDeckTitle(linkName)}”` : '', place ? `from ${place}` : '', DEVICE[device] ? `on ${DEVICE[device]}` : ''].filter(Boolean);
  const detail = bits.length ? bits.join(', ') : 'with your link';
  const ln = cleanDeckTitle(linkName), opened = firstLink && !entered && ln;   // the first open of a named link: the link is the news
  const subject = (opened ? `${ln} opened ${t}` : `${name} just opened ${t}`).slice(0, 120);
  const why = mode === 'links' ? 'You get this because it is the first time this link was opened, or somebody entered an email. Everything else is in your daily summary.' : 'You get this because emails about views are on for this deck, at most once per viewer per day.';
  const text = ['Decks by Bright Kumedzro', '', `${lead} “${t}” (${detail}).`, ...(whoEmail && !entered && whoEmail !== w ? [`(${whoEmail})`] : []), '', `See who viewed it and how far they got: ${url}`, '',
    `${why} Turn these emails off with one click: ${unsubUrl}`, 'Decks by Bright Kumedzro: ' + BRAND].join('\n') + '\n';
  const html = shell({
    preheader: `${name} opened ${t}, ${detail}.`,
    body: `${h1(opened ? `The link “${esc(ln)}” was opened` : `${esc(name)} just opened your deck`)}
      ${entered && w ? `${sp(12)}<p class="c-body" style="margin:0;font-family:${FONT};font-size:15px;line-height:24px;color:${BODY}">Someone who entered <span style="font-weight:600;color:${INK}">${esc(w)}</span> (not verified) at the email gate.</p>` : ''}
      ${whoEmail && !entered && whoEmail !== w ? `${sp(8)}${small(esc(whoEmail))}` : ''}
      ${sp(12)}${p(`${esc(t)}<br>${esc(detail)}`)}
      ${sp(24)}${button(url, 'See the analytics')}`,
    footer: small(`${esc(why)} ${a(unsubUrl, 'Turn these emails off')} with one click, no sign-in needed.`),
  });
  return { subject, text, html };
}

export function inviteEmail({ owner, ownerName = '', title, slides, url, cover = '', note = '', role = 'view' }) {
  const edit = role === 'edit';
  const t = String(title || 'Untitled deck'), o = String(owner || '');
  const n = Math.max(0, slides | 0), count = n + ' slide' + (n === 1 ? '' : 's');
  const nt = cleanNote(note), name = nameOrEmpty(ownerName) || displayName(o), first = name.split(' ')[0];
  const subject = `${nameOrEmpty(ownerName) || o} invited you to ${edit ? 'edit' : 'view'} ${t}`.slice(0, 120);
  const text = [
    'Decks by Bright Kumedzro', '',
    `${name} (${o}) ${edit ? 'invited you to edit a deck' : 'shared a deck with you'}: ${t} (${count})`, '',
    ...(nt ? [`Note from ${first}:`, `“${nt}”`, ''] : []),
    `${edit ? 'Open the deck (sign in with this email address to edit)' : 'Open the deck'}: ${url}`, '',
    `You got this because ${o} shared it with you. Reply to this email to answer them.`,
    'Decks by Bright Kumedzro: ' + BRAND,
  ].join('\n') + '\n';
  const initial = initialsOf(name) || [...name][0]?.toUpperCase() || '?';
  const sender = `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td valign="middle" width="44" style="width:44px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" bgcolor="${avatarColor(o)}" style="width:44px;height:44px;background:${avatarColor(o)};border-radius:999px;font-family:${FONT};font-size:18px;line-height:44px;font-weight:700;color:#ffffff">${esc(initial)}</td></tr></table></td>
      <td valign="middle" style="padding-left:12px;font-family:${FONT}">
        <span class="c-ink" style="display:block;font-size:15px;line-height:20px;font-weight:600;color:${INK}">${esc(name)}</span>
        <span class="c-muted" style="display:block;font-size:13px;line-height:18px;color:${MUTED}">${esc(o)}</span>
      </td></tr></table>`;
  const quote = nt ? `${sp(20)}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="surface" bgcolor="${SURFACE}" style="background:${SURFACE};border-radius:4px 16px 16px 16px;padding:16px 18px">
      <p class="c-muted" style="margin:0 0 6px;font-family:${FONT};font-size:12px;line-height:16px;font-weight:600;letter-spacing:0.02em;color:${MUTED}">Note from ${esc(first)}</p>
      <p class="c-ink" style="margin:0;font-family:${FONT};font-size:16px;line-height:25px;color:${INK};white-space:pre-wrap;word-break:break-word">${esc(nt)}</p>
    </td></tr></table>` : '';
  const html = shell({
    preheader: nt ? `“${nt.slice(0, 80)}” · ${t}, ${count}` : `${name} ${edit ? 'invited you to edit' : 'shared'} “${t}”${edit ? '' : ' with you'} (${count}).`,
    body: `${sender}
      ${sp(22)}${h1(edit ? `${esc(first)} invited you to edit a deck` : `${esc(first)} shared a deck with you`)}
      ${quote}
      ${sp(28)}${deckCard({ title: t, meta: `${esc(count)} &nbsp;·&nbsp; ${edit ? 'You can edit' : 'You can view'}`, url, cover, action: button(url, edit ? 'Open and edit' : 'Open the deck') })}
      ${sp(16)}${small(`Or paste this link into your browser: ${a(url, esc(url), 'word-break:break-all;color:' + MUTED)}`)}`,
    footer: small(`You got this because ${esc(o)} shared it with you. Reply to this email to answer them directly.`),
  });
  return { subject, text, html };
}

/* ---------- 1c. Sent to the address when an account was deleted (the alarm for a deletion that was not the owner's). ---------- */
export function accountDeletedEmail({ person = '' }) {
  const hi = nameOrEmpty(person).split(' ')[0];
  const subject = 'Your Decks account was deleted';
  const text = [
    'Decks by Bright Kumedzro', '',
    ...(hi ? [`Hi ${hi},`, ''] : []),
    'Your Decks account, your decks and their files were deleted, and every device was signed out.', '',
    'Decks other people shared with you stay with their owners.', '',
    'Wasn’t you? Write to contact@brightkumedzro.com. If it was you, there is nothing more to do.',
  ].join('\n') + '\n';
  const html = shell({
    preheader: 'Your Decks account was deleted.',
    body: `${h1('Your account was deleted')}
      ${sp(14)}${p(`${hi ? `Hi ${esc(hi)}, y` : 'Y'}our Decks account, your decks and their files were deleted, and every device was signed out. Decks other people shared with you stay with their owners.`)}
      ${sp(16)}${p('Wasn’t you? Write to <a href="mailto:contact@brightkumedzro.com" style="color:' + LINK + '">contact@brightkumedzro.com</a>.', 'margin-bottom:0')}`,
    footer: `${small('If this was you, there is nothing more to do.')}`,
  });
  return { subject, text, html };
}

/* ---------- 1d. The daily summary of views, to the owner of the decks (lib/digest.js). Counts only, no viewer detail, no tracking pixel. ---------- */
const mins = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
export function digestEmail({ person = '', day, decks, profileUrl }) {
  const hi = nameOrEmpty(person).split(' ')[0];
  const when = new Date(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const opens = decks.reduce((n, d) => n + d.opens, 0);
  const subject = `${opens} view${opens === 1 ? '' : 's'} of your decks yesterday`;
  const line = (d) => [`${d.opens} open${d.opens === 1 ? '' : 's'}`, `${d.viewers} viewer${d.viewers === 1 ? '' : 's'}`, `median time ${mins(d.medianMs)}`, `${d.completed} of ${d.opens} reached the end`];
  const extra = (d) => [d.topSlide ? `Most time on slide ${d.topSlide.n}${d.topSlide.title ? ` (${cleanDeckTitle(d.topSlide.title)})` : ''}` : '', d.links.length ? `Named links opened: ${d.links.map((l) => cleanDeckTitle(l)).join(', ')}` : ''].filter(Boolean);
  const text = [
    'Decks by Bright Kumedzro', '',
    ...(hi ? [`Hi ${hi},`, ''] : []),
    `Your decks on ${when} (UTC):`, '',
    ...decks.flatMap((d) => [`${cleanDeckTitle(d.title) || 'Untitled deck'}`, `  ${line(d).join(' · ')}`, ...extra(d).map((x) => `  ${x}`), `  View analytics: ${d.url}`, `  Stop emails for this deck: ${d.unsubUrl}`, '']),
    `Change how you hear about views (default for new decks): ${profileUrl}`, 'Decks by Bright Kumedzro: ' + BRAND,
  ].join('\n') + '\n';
  const card = (d) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="c-card" style="border:1px solid ${LINE};border-radius:14px;margin-bottom:12px"><tr><td style="padding:16px 18px">
      <p class="c-ink" style="margin:0 0 6px;font-family:${FONT};font-size:17px;line-height:24px;font-weight:700;color:${INK}">${esc(cleanDeckTitle(d.title) || 'Untitled deck')}</p>
      <p class="c-body" style="margin:0;font-family:${FONT};font-size:14px;line-height:22px;color:${BODY}">${line(d).map(esc).join(' &middot; ')}</p>
      ${extra(d).map((x) => `<p class="c-muted" style="margin:4px 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:${MUTED}">${esc(x)}</p>`).join('')}
      <p style="margin:10px 0 0;font-family:${FONT};font-size:14px;line-height:22px">${a(d.url, 'View analytics')} &nbsp;&middot;&nbsp; ${a(d.unsubUrl, 'Stop emails for this deck', `color:${MUTED}`)}</p>
    </td></tr></table>`;
  const html = shell({
    preheader: `${opens} view${opens === 1 ? '' : 's'} across ${decks.length} deck${decks.length === 1 ? '' : 's'}.`,
    body: `${h1(`${opens} view${opens === 1 ? '' : 's'} yesterday`)}
      ${sp(8)}${small(esc(when) + ' (UTC)')}
      ${sp(16)}${decks.map(card).join('')}`,
    footer: small(`You get one summary a day, only when there were views. ${a(profileUrl, 'Change how you hear about views')} (default for new decks), or stop emails for a single deck with the link in its card. No sign-in needed for those.`),
  });
  return { subject, text, html };
}

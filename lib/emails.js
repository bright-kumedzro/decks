/* Decks transactional emails: sign-in, "your deck is live", and the share invite.

   Design system (Bright Kumedzro's: the portfolio's black pill buttons, near-black ink, one brand blue for links):
   - A white page, 560 px column, left aligned, generous rhythm (8 px grid). No grey ground, no coloured panels, no emoji:
     hierarchy comes from type size, weight and space.
   - One primary action per email, a black pill. Links in an accessible blue.
   - The deck is shown as an object: a bordered card with the cover full-bleed on top, then title, meta and the action.
   - Invites lead with who sent it (initial avatar, name, address): that is what a recipient uses to decide to trust it.
   - Light by default; Apple Mail / Outlook apps get a real dark version via prefers-color-scheme (Gmail keeps light).
   - Table layout + inline styles for every client; classes only carry the dark and phone overrides.
   Safety: every dynamic value goes through esc(). Images: the logo, and the deck's own cover card on live/invite emails
   (an https URL on our Blob store). The sign-in email never carries anything user-made except the escaped deck title. */
import { esc } from './mail.js';
import { APP_URL } from './http.js';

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

/* The name shown next to the no-reply address: the owner's mailbox name, letters, digits and . _ - only, so no quote, angle
   bracket or line break can end up in the From header. */
export function viaName(ownerEmail) {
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

/* ---------- 1. Sign-in. `deck` (optional, cleaned again here) names what the person is publishing. ---------- */
export function signInEmail({ link, minutes = 15, deck = '' }) {
  const title = cleanDeckTitle(deck);
  const subject = 'Your sign-in link';
  const lead = title ? `Sign in to publish “${title}”` : 'Sign in to Decks';
  const text = [
    'Decks by Bright Kumedzro', '',
    `${lead}:`, link, '',
    `Expires in ${minutes} minutes. Works once.`, '',
    ...(title ? ['What happens next:', '1. Open this link and press Sign in.', '2. Go back to your Decks tab. Publishing continues by itself.', '3. We email you the link to your live deck.', ''] : []),
    'Didn’t ask for this? Ignore this email and nothing happens. Nobody can sign in without this link.',
  ].join('\n') + '\n';
  const html = shell({
    preheader: title ? `One tap to publish “${title}”. The link expires in ${minutes} minutes.` : `One tap to sign in. The link expires in ${minutes} minutes.`,
    body: `${h1(title ? `Sign in to publish <span style="white-space:nowrap">“${esc(title)}”</span>` : 'Here’s your sign-in link')}
      ${sp(14)}${p(title ? 'Confirm it’s you, and your deck finishes publishing in the tab where you pressed Publish.' : 'Press the button to sign in to Decks. No password needed.')}
      ${sp(28)}${button(link, 'Sign in to Decks')}
      ${sp(14)}${small(`Expires in ${minutes} minutes &nbsp;·&nbsp; Works once`)}
      ${title ? `${rule(36)}<p class="c-ink" style="margin:0 0 16px;font-family:${FONT};font-size:15px;line-height:22px;font-weight:700;color:${INK}">What happens next</p>
      ${steps([
        ['Open this link and press Sign in', 'Check the address it shows is yours.'],
        ['Go back to your Decks tab', 'Publishing continues by itself. Keep that tab open.'],
        ['We email you the link', 'Your live deck, ready to share.'],
      ])}` : ''}`,
    footer: `${small('<strong style="font-weight:600">Didn’t ask for this?</strong> You can safely ignore this email. Nobody can sign in without this link.')}
      ${small(`Button not working? Paste this into your browser: ${a(link, esc(link), 'word-break:break-all;color:' + MUTED)}`, 'margin-top:10px')}`,
  });
  return { subject, text, html };
}

/* ---------- 2. Sent once, after a deck's first publish. The cover is the deck's own card image. ---------- */
export function liveEmail({ title, slides, url, cover = '' }) {
  const t = String(title || 'Untitled deck');
  const n = Math.max(0, slides | 0), count = `${n} slide${n === 1 ? '' : 's'}`;
  const subject = `Your deck is live: ${t}`.slice(0, 100);
  const text = [
    'Decks by Bright Kumedzro', '',
    `Your deck is live: ${t}`, `${count}. Anyone with the link can view it.`, '',
    `Open your deck: ${url}`, '',
    'Share it: open the deck in Decks and press Share, or paste the link anywhere. It is not listed anywhere.',
    'Present full screen: press F in the viewer.',
    'Update it: publish again from the editor. The link stays the same.',
    'Take it down: Decks, then Your decks, then Published, then Unpublish.',
    '', 'Decks by Bright Kumedzro: ' + BRAND,
  ].join('\n') + '\n';
  const html = shell({
    preheader: `“${t}” is published. Anyone with the link can view it.`,
    body: `${h1('Your deck is live')}
      ${sp(14)}${p(`<span class="c-ink" style="color:${INK};font-weight:600">${esc(t)}</span> is published. Anyone with the link can view it, and it isn’t listed anywhere.`)}
      ${sp(28)}${deckCard({ title: t, meta: `${esc(count)} &nbsp;·&nbsp; Unlisted link`, url, cover, action: button(url, 'Open your deck', { block: false }) })}
      ${sp(24)}<p class="c-muted" style="margin:0 0 8px;font-family:${FONT};font-size:13px;line-height:18px;font-weight:600;color:${MUTED}">Your link</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="surface c-line" bgcolor="${SURFACE}" style="background:${SURFACE};border:1px solid ${LINE};border-radius:12px;padding:12px 14px;font-family:${MONO};font-size:13px;line-height:20px;word-break:break-all">${a(url, esc(url), `color:${INK};text-decoration:none`)}</td></tr></table>
      ${rule(36)}<p class="c-ink" style="margin:0 0 16px;font-family:${FONT};font-size:15px;line-height:22px;font-weight:700;color:${INK}">Good to know</p>
      ${steps([
        ['Share it', 'Press Share in Decks to copy the link or email it to people.'],
        ['Present full screen', 'Press F in the viewer; arrows or a click to advance.'],
        ['Update it any time', 'Publish again from the editor. The link stays the same.'],
        ['Take it down', 'Your decks → Published → Unpublish. The link stops working at once.'],
      ])}`,
    footer: small('You get this once, the first time a deck is published. Updates don’t send another.'),
  });
  return { subject, text, html };
}

/* ---------- 3. Sent to each person the owner shares a deck with (one email each; nobody sees the other recipients). ---------- */
export function inviteEmail({ owner, title, slides, url, cover = '', note = '' }) {
  const t = String(title || 'Untitled deck'), o = String(owner || '');
  const n = Math.max(0, slides | 0), count = n + ' slide' + (n === 1 ? '' : 's');
  const nt = cleanNote(note), name = displayName(o), first = name.split(' ')[0];
  const subject = `${o} shared a deck with you: ${t}`.slice(0, 120);
  const text = [
    'Decks by Bright Kumedzro', '',
    `${o} shared a deck with you: ${t} (${count})`, '',
    ...(nt ? [`Note from ${first}:`, `“${nt}”`, ''] : []),
    `Open the deck: ${url}`, '',
    `You got this because ${o} shared it with you. Reply to this email to answer them.`,
    'Decks by Bright Kumedzro: ' + BRAND,
  ].join('\n') + '\n';
  const initial = [...name][0]?.toUpperCase() || '?';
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
    preheader: nt ? `“${nt.slice(0, 80)}” · ${t}, ${count}` : `${name} shared “${t}” with you (${count}).`,
    body: `${sender}
      ${sp(22)}${h1(`${esc(first)} shared a deck with you`)}
      ${quote}
      ${sp(28)}${deckCard({ title: t, meta: `${esc(count)} &nbsp;·&nbsp; Opens in your browser, nothing to install`, url, cover, action: button(url, 'Open the deck') })}
      ${sp(16)}${small(`Or paste this link into your browser: ${a(url, esc(url), 'word-break:break-all;color:' + MUTED)}`)}`,
    footer: small(`You got this because ${esc(o)} shared it with you. Reply to this email to answer them directly.`),
  });
  return { subject, text, html };
}

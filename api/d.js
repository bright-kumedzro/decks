/* The viewer: GET /d/:id (rewritten to /api/d?id=). Returns a small HTML page with the deck embedded, so link previews
   (WhatsApp, LinkedIn, Slack) get a title and the first slide's image, and the viewer needs no second request.
   Who sees what is decided by lib/decks.js access(): anyone for "Anyone with the link" decks; the owner and invited people for
   "Restricted" ones. Everyone else, and every id that does not exist, gets the same "You need access" page (status 404, no
   title, no cover), so nothing leaks about which decks exist. Decks published before accounts and not yet moved into their
   owner's account are still served from the old public store (lib/legacy.js moves them on the owner's first sign-in).
   Cost control: the id is validated before anything is touched; the query string is ignored (any /d/<id>?x=y is redirected);
   a per-IP limit in the database backstops all of it (add a WAF rate-limit rule on /d/* at launch, see the README). */
import { getStore, blobConfigured } from '../lib/blob.js';
import { esc } from '../lib/mail.js';
import { APP_URL, clientIp } from '../lib/http.js';
import { limit } from '../lib/limits.js';
import { currentUser } from '../lib/auth.js';
import { getDeck, deckJson, markSeen } from '../lib/decks.js';
import { viewGrant, grantCookie } from '../lib/links.js';
import { viewerDeck } from '../lib/deckfmt.js';
import { cacheTag } from '../lib/cdn.js';
import { logError } from '../lib/errlog.js';

const ID = /^[A-Za-z0-9_-]{16}$/, LINK = /^[A-Za-z0-9_-]{28}$/;
const mask = (e) => { const [l, d] = String(e).split('@'); return `${[...l][0] || ''}•••@${d}`; };
const page = (res, code, title, msg, extra = '', art = 'not-found') => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'");
  res.setHeader('Cache-Control', 'private, no-store');   // never cached: who sees this depends on who asks
  res.status(code).end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" data-t="light"><meta name="theme-color" content="#0c0c0c" media="(prefers-color-scheme: dark)" data-t="dark"><title>${esc(title)}</title><meta property="og:type" content="website"><meta property="og:site_name" content="Decks by Bright Kumedzro"><meta property="og:title" content="Decks"><meta property="og:description" content="Present your slides like a launch film."><meta property="og:image" content="${APP_URL()}/og.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${APP_URL()}/og.png"><script src="/theme.js"></script><link rel="stylesheet" href="/css/theme.css"><link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet"><link rel="stylesheet" href="/css/ui.css"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:500 17px/1.5 'Plus Jakarta Sans',system-ui,sans-serif;text-align:center;padding:24px}h1{font-size:28px;margin:0 0 8px}p{margin:0}.m{color:var(--soft);margin-bottom:20px}a{color:var(--accent-text)}.c{font-size:12px;margin-top:24px}.c a{color:var(--soft)}.illo{display:block;margin:0 auto 14px;max-width:100%;height:auto}.theme-toggle{position:fixed;top:14px;right:14px}</style><body><div><img class="illo illo-dark" src="/img/illustrations/${art}.svg" alt="" loading="lazy" width="240" height="156"><img class="illo illo-light" src="/img/illustrations/light/${art}.svg" alt="" loading="lazy" width="240" height="156"><h1>${esc(title)}</h1><p class="m">${esc(msg)}</p>${extra}<p><a href="/">Make your own with Decks</a></p><p class="c">Illustration by <a href="https://storyset.com" target="_blank" rel="noopener">Storyset</a></p></div><button class="theme-toggle" type="button" data-theme-toggle aria-label="Switch theme"><svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg><svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg></button></body></html>`);
};

/* the same page for "no such deck" and "not yours": nothing here depends on whether the deck exists */
function needAccess(res, id, user) {
  const next = encodeURIComponent('/d/' + id);
  if (user) {   // signed in: the same words whether the deck was never shared, was unshared, or does not exist; never a sign-in prompt
    const extra = `<p class="m">You are signed in as ${esc(mask(user.email))}.</p><p><a class="btn primary" href="/" id="go-decks">Go to your decks</a> <button class="btn" type="button" id="switch" data-next="${esc('/d/' + id)}">Use a different email</button></p><script src="/js/needaccess.js"></script>`;
    return page(res, 404, "You don't have access to this deck", 'Ask the owner to share it with you.', extra);
  }
  const extra = `<p><a class="btn primary" href="/?signin=1&amp;next=${next}">Sign in</a></p>`;
  return page(res, 404, 'You need access', 'Ask the owner to share this deck with you, or sign in with the email address they used. If the link is wrong or the deck was deleted, this page looks the same.', extra);
}

/* An expired or switched-off named link: the same words whatever the deck is, no title, no cover, nothing about the deck. */
const linkGone = (res, why) => page(res, 410, why === 'expired' ? 'This link has expired' : 'This link is turned off', 'Ask the person who sent it for a new link.', '', 'import-failed');

/* The email gate: one field. No deck data is in this page; the address is typed, not verified (the label says so). */
function gatePage(res, id, lt) {
  const extra = `<form id="gate" class="gate" data-d="${esc(id)}" data-l="${esc(lt)}" novalidate><label class="gate-l" for="gate-email">Your email address</label><input type="email" id="gate-email" name="email" autocomplete="email" placeholder="you@example.com" required><p class="gate-err" id="gate-err" role="alert" hidden></p><button class="btn primary lg" type="submit" id="gate-go">View deck</button><p class="gate-n">The owner sees the address you enter. It is not verified. <a href="/privacy" target="_blank" rel="noopener">Privacy</a></p></form><script src="/js/gate.js"></script>`;
  return page(res, 200, 'Enter your email to view this deck', 'The person who shared it asks who is viewing.', extra, 'empty-decks');
}

export default async function handler(req, res) {
  const id = req.query?.id, lt = typeof req.query?.l === 'string' ? req.query.l : '';
  if (lt && !LINK.test(lt)) return page(res, 404, 'You need access', 'This link does not point to a deck you can open.');
  if (typeof id !== 'string' || !ID.test(id)) return page(res, 404, 'You need access', 'This link does not point to a deck you can open.');
  if (Object.keys(req.query).some((k) => k !== 'id' && k !== 'l')) {   // ignore query strings: one URL, one cache entry
    res.setHeader('Location', `/d/${id}${lt ? '/' + lt : ''}`); res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600');
    return res.status(301).end();
  }
  let deck, legacy = false, role = null, user = null, grant = null, askMain = false;
  try {
    if (!(await limit('v:' + clientIp(req), 120, 60_000))) { res.setHeader('Retry-After', '60'); return page(res, 429, 'Slow down', 'Too many requests. Please try again in a minute.'); }
    user = await currentUser(req);
    const row = await getDeck(id, user);
    if (row?.taken_down_at) {   // taken down by the operator: viewers, invited people and link holders all see the same neutral page; only the owner is told why
      if (user && row.owner_id === user.id) return page(res, 404, 'This deck was taken down', 'Decks took this deck down, so nobody else can open it. It is still yours: you can delete it. To ask why, or to ask for it to be restored, write to us.', '<p><a class="btn primary" href="mailto:contact@brightkumedzro.com">contact@brightkumedzro.com</a></p>');
      return page(res, 404, "This deck isn't available", 'It may have been removed. If you think this is a mistake, ask the person who sent you the link.');
    }
    if (row) {
      askMain = !!row.ask_email_main;   // a gate on the general link makes the page per visitor for everyone, members included (an edge copy is shared)
      grant = await viewGrant(row, user, lt, req);
      role = grant.role;
      if (grant.dead) return linkGone(res, grant.dead);
      if (!role) return needAccess(res, id, user);
      if (grant.needGate) return gatePage(res, id, lt);
      await markSeen(row, user);   // a signed-in invited person opened the page: their name may now be shown to the people who share it
      deck = viewerDeck(await deckJson(id), id);
      var general = row.general_access;
    } else {
      // not an account deck: maybe one published before accounts and not moved yet (public store)
      let raw = blobConfigured() ? await getStore().read(`decks/${id}/deck.json`) : null;
      if (!raw) return needAccess(res, id, user);
      try { deck = JSON.parse(raw.toString('utf8')); } catch { return page(res, 500, 'Deck unreadable', 'Something is wrong with this deck.'); }
      if (lt) return needAccess(res, id, user);
      legacy = true; general = 'link_view'; role = 'view';
    }
  } catch (e) { console.error('viewer error', e?.code || e?.message); logError('viewer', 503, e); return page(res, 503, 'Temporarily unavailable', 'Please try again in a moment.'); }

  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  // identical for everyone when the link is open, so the edge may keep it for a few seconds; anything else is per person
  const open = general === 'link_view' && role === 'view' && !lt && !grant?.ask && !askMain;   // a named link or an email gate makes the page per visitor
  res.setHeader('Cache-Control', open ? 'public, max-age=0, s-maxage=15' : 'private, no-store');
  if (lt) { res.setHeader('Referrer-Policy', 'no-referrer'); if (grant?.via === 'link') res.setHeader('Set-Cookie', grantCookie(id, grant.link.id)); }   // images of a Restricted deck load through this short cookie (api/a)
  if (open) res.setHeader('Vercel-Cache-Tag', cacheTag(id));   // lib/cdn.js drops these CDN copies the moment the deck is restricted or deleted
  const canEdit = role === 'owner' || role === 'edit';

  const url = `${APP_URL()}/d/${id}`;
  const ogId = deck.og || deck.slides.find((x) => x.type === 'image')?.asset;
  const rel = ogId && deck.assets?.[ogId]?.url;
  const img = rel && open ? (legacy ? rel : APP_URL() + rel) : '';   // a private image cannot be a link preview
  const desc = `${deck.slides.length} slides, presented with Decks by Bright Kumedzro.`;
  const data = JSON.stringify(deck).split('<').join(String.fromCharCode(92) + 'u003c').split(String.fromCharCode(0x2028)).join(String.fromCharCode(92) + 'u2028').split(String.fromCharCode(0x2029)).join(String.fromCharCode(92) + 'u2029');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:${legacy ? ' ' + new URL(getStore().base).origin : ''}; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'`);
  res.status(200).end(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#0c0c0c" data-keep>
<title>${esc(deck.title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Decks by Bright Kumedzro">
<meta property="og:title" content="${esc(deck.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(img || APP_URL() + '/og.png')}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="${img ? 675 : 630}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${esc(img || APP_URL() + '/og.png')}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/css/theme.css">
<link rel="stylesheet" href="/css/viewer.css">
</head>
<body class="dk-page">
<noscript><p style="padding:24px;color:#f4f4f5">This presentation needs JavaScript.</p></noscript>
${canEdit ? `<a class="dk-edit btn sm" href="/e/${esc(id)}">Edit</a>` : ''}
<main id="app" aria-label="${esc(deck.title)}"><p class="dk-loading">Loading…</p></main>
<script type="application/json" id="deck">${data}</script>
<script type="module" src="/js/viewer.js"></script>
</body>
</html>`);
}

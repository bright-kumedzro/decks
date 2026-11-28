/* The public viewer: GET /d/:id (rewritten to /api/d?id=). Returns a small HTML page with the deck embedded, so link
   previews (WhatsApp, LinkedIn, Slack) get a title and the first slide's image, and the viewer needs no second request.
   Unlisted: noindex, and ids are 16 random characters.
   Cost control: the id is validated before Blob is touched; the query string is ignored (any /d/<id>?x=y is redirected to
   /d/<id>, so it cannot be used to bypass the cache; there is no allow-list); deck.json is read through the Blob CDN, which
   caches it for 60 s; misses are cached for 60 s at the edge; and a per-IP limit backstops all of it (add a WAF rate-limit
   rule on /d/* at launch, see the README). */
import { getStore } from '../lib/blob.js';
import { esc } from '../lib/mail.js';
import { APP_URL, rate, clientIp } from '../lib/http.js';

const ID = /^[A-Za-z0-9_-]{16}$/;
const page = (res, code, title, msg) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', code === 404 ? 'public, max-age=0, s-maxage=60' : 'no-store');   // a miss is cached for 60 s; errors never
  res.status(code).end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" data-t="light"><meta name="theme-color" content="#0c0c0c" media="(prefers-color-scheme: dark)" data-t="dark"><title>${esc(title)}</title><script src="/theme.js"></script><link rel="stylesheet" href="/css/theme.css"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:500 17px/1.5 system-ui,sans-serif;text-align:center;padding:24px}h1{font-size:28px;margin:0 0 8px}p{margin:0}.m{color:var(--soft);margin-bottom:20px}a{color:var(--accent-text)}.c{font-size:12px;margin-top:24px}.c a{color:var(--soft)}.illo{display:block;margin:0 auto 14px;max-width:100%;height:auto}.theme-toggle{position:fixed;top:14px;right:14px}</style><body><div><img class="illo illo-dark" src="/img/illustrations/not-found.svg" alt="" loading="lazy" width="240" height="156"><img class="illo illo-light" src="/img/illustrations/light/not-found.svg" alt="" loading="lazy" width="240" height="156"><h1>${esc(title)}</h1><p class="m">${esc(msg)}</p><a href="/">Make your own with Decks</a><p class="c">Illustration by <a href="https://storyset.com" target="_blank" rel="noopener">Storyset</a></p></div><button class="theme-toggle" type="button" data-theme-toggle aria-label="Switch theme"><svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg><svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg></button></body></html>`);
};

export default async function handler(req, res) {
  const id = req.query?.id;
  if (typeof id !== 'string' || !ID.test(id)) return page(res, 404, 'Deck not found', 'This link does not point to a deck.');
  if (Object.keys(req.query).some((k) => k !== 'id')) {   // ignore query strings: one URL, one cache entry
    res.setHeader('Location', `/d/${id}`); res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600');
    return res.status(301).end();
  }
  if (!rate('v:' + clientIp(req), 120, 60_000)) { res.setHeader('Retry-After', '60'); return page(res, 429, 'Slow down', 'Too many requests. Please try again in a minute.'); }
  let raw;
  try { raw = await getStore().read(`decks/${id}/deck.json`); } catch (e) { console.error('viewer error', e?.message); return page(res, 503, 'Temporarily unavailable', 'Please try again in a moment.'); }
  if (!raw) return page(res, 404, 'Deck not found', 'It may have been removed by its owner.');
  let deck; try { deck = JSON.parse(raw.toString('utf8')); } catch { return page(res, 500, 'Deck unreadable', 'Something is wrong with this deck.'); }

  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=30');

  const url = `${APP_URL()}/d/${id}`;
  const img = deck.og && deck.assets?.[deck.og]?.url;
  const desc = `${deck.slides.length} slides, presented with Decks by Bright Kumedzro.`;
  const data = JSON.stringify(deck).split('<').join(String.fromCharCode(92) + 'u003c').split(String.fromCharCode(0x2028)).join(String.fromCharCode(92) + 'u2028').split(String.fromCharCode(0x2029)).join(String.fromCharCode(92) + 'u2029');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: ${new URL(getStore().base).origin}; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'`);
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
${img ? `<meta property="og:image" content="${esc(img)}">\n<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="675">\n<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:image" content="${esc(img)}">` : '<meta name="twitter:card" content="summary">'}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/css/theme.css">
<link rel="stylesheet" href="/css/viewer.css">
</head>
<body class="dk-page">
<noscript><p style="padding:24px;color:#f4f4f5">This presentation needs JavaScript.</p></noscript>
<main id="app" aria-label="${esc(deck.title)}"><p class="dk-loading">Loading…</p></main>
<script type="application/json" id="deck">${data}</script>
<script type="module" src="/js/viewer.js"></script>
</body>
</html>`);
}

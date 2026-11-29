/* Small server-rendered pages for the sign-in routes that end in a browser navigation (the Google return). Same look as /signin:
   theme tokens, light and dark, the theme switch, Storyset art. No inline scripts (CSP script-src 'self'); text is escaped. */
import { esc } from './mail.js';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'";

/* actions: [{ href, label, primary? }]. The status is the HTTP status (a failed sign-in is not a 200). */
export function authPage(res, status, { title, message, actions = [], art = 'import-failed' }) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const btns = actions.map((a) => `<a class="btn${a.primary ? ' primary' : ''} lg" href="${esc(a.href)}">${esc(a.label)}</a>`).join('');
  res.status(status).end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title><meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" data-t="light"><meta name="theme-color" content="#0c0c0c" media="(prefers-color-scheme: dark)" data-t="dark"><script src="/theme.js"></script><link rel="stylesheet" href="/css/theme.css"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet"><link rel="stylesheet" href="/css/ui.css"><style>.card .illo{display:block;margin:0 auto 12px;max-width:100%;height:auto}.card p{margin:0 0 20px}.card .done-acts{margin-top:4px}.card .c{font-size:12px;margin:22px 0 0}.card .c a{color:var(--soft)}</style></head><body class="center-page"><button class="theme-toggle" type="button" data-theme-toggle aria-label="Switch theme"><svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg><svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg></button><main class="card" id="auth-card"><img class="illo illo-dark" src="/img/illustrations/${art}.svg" alt="" width="240" height="156"><img class="illo illo-light" src="/img/illustrations/light/${art}.svg" alt="" width="240" height="156"><h1>${esc(title)}</h1><p class="muted">${esc(message)}</p><div class="done-acts">${btns}</div><p class="c muted">Illustration by <a href="https://storyset.com" target="_blank" rel="noopener">Storyset</a></p></main></body></html>`);
}

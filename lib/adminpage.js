/* The two pages the admin dashboard serves itself (api/admin.js): the shell of the dashboard (admins only) and the plain "not found" page, which everybody else gets for
   /admin and /api/admin/*, byte for byte the same as public/404.html (the page any unknown address gets): nothing reveals that the dashboard exists. A test checks they match.
   The dashboard's script and style files are ordinary static files (/js/admin/*, /css/admin.css) with no data in them; what protects the dashboard is the check in
   lib/adminroutes.js on every request, not the secrecy of those files. */
export const NOT_FOUND_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Page not found · Decks</title>
<script src="/theme.js"></script>
<link rel="stylesheet" href="/css/theme.css">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:500 17px/1.5 system-ui,sans-serif;text-align:center;padding:24px}h1{font-size:28px;margin:0 0 8px}p{margin:0 0 12px;color:var(--soft)}a{color:var(--accent-text)}</style>
</head>
<body>
<main><h1>Page not found</h1><p>There is nothing at this address.</p><p><a href="/">Back to Decks</a></p></main>
</body>
</html>
`;

export const SHELL_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" data-t="light">
<meta name="theme-color" content="#0c0c0c" media="(prefers-color-scheme: dark)" data-t="dark">
<title>Admin · Decks</title>
<script src="/theme.js"></script>
<link rel="stylesheet" href="/css/theme.css">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/ui.css">
<link rel="stylesheet" href="/css/admin.css">
</head>
<body class="adm">
<a class="skip" href="#adm-main">Skip to the page</a>
<header class="top adm-top">
  <a class="brand" href="/" aria-label="Decks home"><i aria-hidden="true"></i>Decks</a>
  <span class="adm-badge">Admin</span>
  <nav class="actions" aria-label="Account">
    <button class="theme-toggle" type="button" data-theme-toggle aria-label="Switch theme"><svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg><svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg></button>
    <span id="adm-who" class="adm-who muted small"></span>
  </nav>
</header>
<nav class="adm-nav" id="adm-nav" aria-label="Admin sections"></nav>
<main id="adm-main" class="adm-main" tabindex="-1"><p class="muted">Loading…</p></main>
<div id="adm-toast" class="toast" role="status" aria-live="polite"></div>
<script type="module" src="/js/admin/app.js"></script>
</body>
</html>
`;

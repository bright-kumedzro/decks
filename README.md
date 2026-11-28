# Decks (working name)

Upload the slides you already have (a PDF from PowerPoint, Keynote, Google Slides or Canva) and present them like a product-launch film: cinematic transitions (Reveal), zoom and spotlight focus steps, line-by-line statement slides, a presenter view, and an unlisted share link.

Plain static HTML/CSS/ES modules plus four Vercel functions (publish API, viewer, sign-in, daily cleanup). No framework, no build step.

```
npm install
npm run make:pdfs     # test PDFs in out/ (needs Chrome + ../holeshot puppeteer-core)
npm run dev           # http://localhost:3100, mimics Vercel routing, in-memory Blob + logged mailer
npm test              # API and security tests (no browser)
npm run e2e           # Chrome end-to-end, screenshots in out/shots (no network needed: PDF.js and Reveal are self-hosted)
npm run vendor        # re-copy pdfjs-dist and @brightkumedzro/reveal from node_modules into public/vendor (commit the result)
```

## Layout

| Path | What |
| --- | --- |
| `public/index.html`, `js/editor/*` | The editor (PDF.js import, IndexedDB autosave, steps, statements, present, publish) |
| `public/js/player/*`, `css/viewer.css` | The player, shared by the public viewer and present mode (about 16 KB gzipped, JS and CSS together; `focus.js` and `fx2.js` are loaded only by decks that use them) |
| `public/js/editor/{menu,kinds,fxpicker}.js` | Menus and bottom sheets, the focus-step kinds, the transition picker |
| `public/js/player/schema.js` | The deck format and validator, shared by browser and server |
| `public/presenter.html`, `js/presenter.js` | Presenter view (BroadcastChannel remote) |
| `api/decks.js`, `api/d.js`, `api/auth/[action].js` | Publish API, public viewer page (og tags), sign-in |
| `api/cleanup.js`, `lib/cleanup.js` | Daily housekeeping (see Schedules below) |
| `lib/*` | Blob store, stateless auth (signed tokens), mail, validation |
| `public/vendor/*` | Third-party browser code, served from our own origin (see Self-hosted code) |

Rewrites in `vercel.json`: `/api/decks/:path*` to `/api/decks?__path=`, `/d/:id` to `/api/d?id=`. 4 functions, region `lhr1`.

## Environment variables

| Name | Needed for |
| --- | --- |
| `BLOB_STORE_ID` or `BLOB_READ_WRITE_TOKEN` | Vercel Blob (public store). Connecting the store in the dashboard sets `BLOB_STORE_ID` (OIDC auth, no secret to copy); a classic read-write token also works. Server only. |
| `SESSION_SECRET` | **32+ random characters**; signs sign-in links and sessions. Shorter values are refused. |
| `OWNER_KEY` | **32+ random characters. Set it before the first publish and never rotate it.** Owner ids (stored with every deck) are derived from it, so rotating `SESSION_SECRET` does not orphan published decks. If unset it falls back to `SESSION_SECRET`, which then must never change either (a warning, not a migration: the product is pre-launch). |
| `SESSION_SECRET_PREVIOUS` | Optional, 32+ characters. During a rotation of `SESSION_SECRET`, set it to the old value so existing sessions and sign-in links keep verifying; remove it after 30 days (the session lifetime). |
| `ALLOWED_OWNERS` | Comma-separated emails allowed to sign in and publish. **Sign-up fails closed**: empty or unset means nobody can sign in. |
| `SIGNUP` | `open` lets any address that can receive email sign in. Off unless you set exactly that. |
| `RESEND_API_KEY` | Emails the sign-in link |
| `APP_URL` | e.g. `https://decks.brightkumedzro.com`. **Set it per environment** (production, preview, local): it is used in sign-in links and viewer URLs, and a wrong value on a preview sends links to the wrong site. |
| `CRON_SECRET` | 16+ random characters. Vercel sends it to the daily cleanup schedule; without it `/api/cleanup` refuses every request. |
| `FROM_NOREPLY`, `BLOB_BASE_URL` | Optional overrides |

If Blob or the auth variables are missing, Publish says only that publishing is not set up (the server log names what is missing, never the values), and everything else works locally.

### Sessions and logout

Sessions are signed cookies (`__Host-decks_session`: Secure, Path=/, no Domain) carrying an issue time. Logout writes `auth/revoked/<ownerId>` to Blob, and every session issued before that moment is refused on the next request, on every device. Removing an address from `ALLOWED_OWNERS` ends its access at once.

### Storage layout (Blob)

`decks/<id>/{meta.json,deck.json,a/<assetId>.<ext>}` (one file per asset id; the preview card is named after its content, `og<hash>`, so a changed first slide never shows a stale image), `owners/<ownerId>/<deckId>` (index of an owner's decks: powers the Published list in the Decks dialog and unpublishing without a local copy), `auth/used/<nonce>`, `auth/revoked/<ownerId>`.

### Schedules

`vercel.json` declares a daily `cleanup` schedule (03:00 UTC, path `/api/cleanup`, GET). It deletes deck folders that never got a `deck.json` and are older than 24 h (a publish whose upload failed and was never resumed), their index entries, and old single-use sign-in markers. It is a path schedule, so it relies on `CRON_SECRET`; to switch to a private function target, wrap the handler with `@vercel/schedules` and add the `schedule/v1beta` trigger.

### Abuse limits (do this at launch)

In-function limits are per serverless instance and only blunt bursts. **At launch add a Vercel WAF rate-limit rule on `/d/*` and `/api/*`** (for example 60 requests per minute per IP on `/d/*`, 30 on `/api/*`). The viewer already ignores query strings (`/d/<id>?x=y` is redirected with a 301 to `/d/<id>`; there is no allow-list), validates the id before touching Blob, reads `deck.json` through the Blob CDN (cached 60 s; edits can take up to about 90 s to show), caches misses for 60 s, and has a per-IP backstop of 120 requests a minute.

## Deck format

See the header of `public/js/player/schema.js`. Slide types today: `image`, `statement`. Unknown types are kept and skipped by the player, so `poll`, `qa`, `quiz`, `reactions`, `layout:*` can be added later.

- **Transitions** (`slide.transition = { effect, duration, direction? }`): `none`, `fade`, the light ones (`push`, `slideover`, `wipe`, `zoomin`, `zoomout`, `flip`, `cube`, `iris`, `blinds`, `pixel`: CSS and one 2D canvas, no WebGL, in `fx2.js`) and the 18 Reveal effects (WebGL, with a crossfade fallback). `duration` is 200 to 10000 ms. `direction` is `l|r|u|d` (push, slideover, wipe), `h|v` (flip, blinds) or `l|r` (cube); a wrong value becomes the effect's default. An unknown effect is a fade.
- **Focus steps** (`slide.steps = [{ kind, rect, label? }]`, on image and statement slides): `zoom`, `spotlight`, and in `focus.js` `highlight`, `circle`, `arrow`, `blur`, `reveal` (the box is covered until its step plays), `magnify`. A kind from a newer version is kept in the deck and skipped by the player. On a statement slide the steps play after the last line.
- Reduced motion: every transition is a short crossfade; zoom shows a ring; highlight, circle, arrow, blur, reveal and magnify are shown at once with a short opacity change.

## Editor shortcuts

Arrow keys or PageUp/PageDown change slide (when focus is not in a field). Alt+Up/Down (Alt+Left/Right on the sideways filmstrip, small screens) moves the selected slide; Delete removes it (Undo in the toast). The filmstrip has a "+" between slides and at the end (statement slide, import PDF pages there, duplicate), thumbnails can be dragged, and on phones each thumbnail has a "..." sheet and a press-and-hold drag. The settings pane (desktop, 1024 px and up) resizes by dragging its left edge, or with the arrow keys (16 px), Home and End; double-click resets it; the width is remembered in this browser.

## Illustrations (Storyset): slots to fill

Files in `public/img/illustrations/` are **placeholders** (simple accent-blue shapes). Replace each with the Storyset illustration, recoloured to `#33adff`, optimised SVG (SVGO) or WebP, about 400x260, same file name (use `.svg`, or change the extension in `app.js`, `publish.js`, `api/d.js`). Download from storyset.com in the style named; the free licence requires the attribution already in the editor footer and the viewer.

| Slot (file) | Where it shows | Suggested search on storyset.com | Style |
| --- | --- | --- | --- |
| `empty-decks.svg` | Empty editor, empty Decks list | "presentation" or "empty" | Rafiki |
| `import-failed.svg` | Not a PDF, unreadable PDF, import stopped | "file error" / "error 404" | Amico |
| `too-many-pages.svg` | Over 80 pages, PDF too big | "documents" / "files" | Pana |
| `not-found.svg` | Published link not found | "page not found" | Rafiki |
| `offline.svg` | Server unreachable when publishing | "no connection" / "offline" | Cuate |
| `publish-not-configured.svg` | Publish not set up on the server | "settings" / "configuration" | Bro |

## Security notes

- PDFs are untrusted: PDF.js 6.5.438 (CVE-2024-4367 was fixed in 4.2.67), `isEvalSupported: false`, worker only, file size, page count and page size limits, and a time limit on opening, getPage, text, links and render; on timeout or cancel the loading task is destroyed so the worker dies.
- Link hotspots allow only http, https, mailto; opened with `rel="noopener noreferrer"`, destination shown on hover and focus.
- Deck JSON (IndexedDB, server, viewer) is validated by `schema.js`; text is only rendered with `textContent`; og tags are HTML-escaped.
- Publish API: signed session, owner check on every deck route (other owners get 404), random 16-char ids, real-structure image checks (PNG chunks to IEND, JPEG markers to EOI, WebP RIFF size and VP8/VP8L/VP8X chunk; at most 4096 x 4096; any trailing data refused, so polyglots fail), 4 MB per image, 40 MB and 80 slides per deck, server-made blob names, rate limits (best effort per instance), speaker notes never published.
- Strict CSP (no inline scripts); presenter messages validated by shape and deck id.
- Headers on every route, the viewer included: nosniff, Referrer-Policy, Permissions-Policy (everything off except `fullscreen`, `autoplay` and `clipboard-write` for this origin, which Present mode and Copy link need), HSTS 2 years, COOP same-origin, X-Frame-Options. The editor CSP allows only this origin (`script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, no blob store at all, because the editor never loads published images). The viewer page sets its own CSP in `api/d.js` and allows images only from this project's Blob store origin, derived from `BLOB_BASE_URL` or the token (`https://<storeid>.public.blob.vercel-storage.com`); the tests use the stand-in's origin.
- Login CSRF: the sign-in page shows who the link signs in as (`a•••@domain`) before the button works.
- Sign-in timing: the mail is sent after the response (`waitUntil`), so allowed and unknown addresses answer in the same time.
- Known gaps: rate limits are per serverless instance; magic-link single use relies on a Blob marker (tiny race); the viewer allows only `frame-ancestors 'none'` for now.

## Self-hosted code

No third-party script runs on the app origin. `public/vendor/pdfjs` (pdfjs-dist 6.5.438: module, worker, wasm, cmaps, standard fonts, ICC profiles) and `public/vendor/reveal` (@brightkumedzro/reveal 1.5.0: only the effect entry modules in `PACKS` and what they import) are copied from the pinned devDependencies by `npm run vendor` and committed, because there is no bundler. The editor's import and every transition work without network. After changing either version, run `npm run vendor` and commit.

## Privacy

Slides stay on the device until you publish. The only third party the pages talk to is Google Fonts (editor, sign-in page and the **viewer page**, which loads the deck's chosen font from fonts.googleapis.com and fonts.gstatic.com; that request exposes the viewer's IP address to Google). Self-host the four fonts if that matters for your audience. Published decks are unlisted (noindex, random 16-character ids), not private: anyone with the link can view them.

## Light and dark theme

`public/css/theme.css` holds the tokens (light default; the dark values are Decks' original look). `public/theme.js` is loaded synchronously in the `<head>` of every page (external, so the CSP stays free of inline script): it sets `data-theme` on `<html>` from `localStorage["theme"]` or, with no saved choice, from the system setting, and follows the system live until the sun/moon switch is clicked. Slides, the editor stage and the present/viewer letterbox are never themed (cinema stays dark); the viewer's controls and badge are. Each illustration has a dark recolour (`public/img/illustrations/*.svg`) and a light original (`light/*.svg`); both `<img>` are lazy and CSS shows the right one. `npm run contrast` checks WCAG AA for every token pair in both themes (also part of `npm test`).

## Publish, sign-in and sharing flow

- Publish asks for an email, then the dialog waits: the sign-in link, opened in any tab of the same browser, tells the waiting tab (BroadcastChannel `decks-auth`, `storage` event as fallback, a 3 s poll as last resort) and publishing continues by itself. The sign-in page says "your deck is publishing in your other Decks tab", or, if no tab answers (phone, other browser), where to go instead.
- `POST /api/auth/request` accepts an optional `deck` title (80 characters, control characters stripped, escaped in the email). No user image is ever put in the sign-in email.
- The first successful publish of a deck emails the owner a "Your deck is live" message with the cover card (max 10 per owner per hour). Updates send nothing.
- Share dialog: copy link, Open, native Share, and "Share by email" (`POST /api/decks/:id/share`, up to 10 addresses per send, 30 recipients/hour and 100/day per owner, 100/hour across everyone, one email per recipient, Reply-To is the owner). Recipients are never stored on the server or in Blob; the editor keeps a local "Shared with" list in IndexedDB with the deck.

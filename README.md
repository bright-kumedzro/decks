# Decks (working name)

Upload the slides you already have (a PDF from PowerPoint, Keynote, Google Slides or Canva) and present them like a product-launch film: cinematic transitions (Reveal), zoom and spotlight focus steps, line-by-line statement slides, a presenter view, and Google-style sharing.

**Try first, sign in to save.** Anyone can import and edit on their own device with no account. Signing in (an emailed 6-digit code or link, no password) moves those decks into the account: private by default, on every device you sign in on, shared by email as *Can view* or *Can edit*, or by *Anyone with the link can view*. Decks are stored as Yjs documents (so live co-editing is a transport and presence on top of them). See `SECURITY.md` for the access model.

Plain static HTML/CSS/ES modules plus seven Vercel functions (deck API, viewer, image route, sign-in, the live-editing socket, daily cleanup) on Neon Postgres and Vercel Blob. The only build step is `npm run build:yjs`, which bundles Yjs into `public/vendor/yjs/doc.js` (committed).

```
npm install
npm run make:pdfs     # test PDFs in out/ (needs Chrome + ../holeshot puppeteer-core)
npm run dev           # http://localhost:3100, mimics Vercel routing; PGlite (Postgres), in-memory Blob stores and a logged mailer
npm test              # unit + API + authorisation matrix + live co-editing (WebSocket) tests on PGlite (no browser)
npm run e2e           # Chrome end-to-end, screenshots in out/shots (no network needed: PDF.js and Reveal are self-hosted)
npm run build:yjs         # bundle Yjs + y-indexeddb + the deck mapping into public/vendor/yjs/doc.js (commit the result)
npm run vendor        # re-copy pdfjs-dist and @brightkumedzro/reveal from node_modules into public/vendor (commit the result)
```

## Layout

| Path | What |
| --- | --- |
| `public/index.html`, `js/editor/app.js` | The editor and the Decks home (one page; `/` and `/e/<id>`): PDF.js import, steps, statements, present |
| `js/editor/{account,share,home,sync}.js` | Sign-in dialog and account state, the Share dialog, the home grid, cloud sync (Yjs over HTTP) |
| `js/ui/select.js` | The one dropdown component (there is no native select anywhere) |
| `js/doc/ydeck.js` | The deck as a Yjs document: JSON to Y and back, strict shape check (shared by the browser bundle and the server) |
| `js/player/*`, `css/viewer.css` | The player, shared by the viewer and present mode (about 16 KB gzipped) |
| `js/player/schema.js` | The deck format and validator, shared by browser and server |
| `api/decks.js` (`lib/deckroutes.js`) | The deck API: list, create, meta, members, general access, updates, images |
| `api/d.js`, `api/a/[id]/[file].js` | The viewer page (and "You need access"), the authenticated image route |
| `api/auth/[action].js` | me, request (email a code and a link), code, verify, logout |
| `api/cleanup.js`, `lib/cleanup.js` | Daily housekeeping |
| `lib/{db,auth,decks,limits,legacy,blob}.js` | Postgres schema, sessions and codes, access and the update log, DB rate limits, migration of pre-account decks, Blob stores |

Rewrites in `vercel.json`: `/api/decks/:path*` to `/api/decks?__path=`, `/d/:id` to `/api/d?id=`, `/e/:id` to the editor page. Six functions, region `lhr1`.

## Environment variables

| Name | Needed for |
| --- | --- |
| `DATABASE_URL` | Neon Postgres (pooled): accounts, decks, the update log, rate limits. Tables are created on first use. |
| `DATABASE_URL_UNPOOLED` | The direct (not pooled) Neon connection, used **only** by the live-editing listener (`LISTEN`/`NOTIFY` cannot run through the pooler). Optional: without it `/api/ws` answers 503 and the editor keeps polling. |
| `PRIVATE_BLOB_STORE_ID` | The private Vercel Blob store for deck images (OIDC auth, no secret to copy; `@vercel/blob` resolves the token). |
| `BLOB_STORE_ID` or `BLOB_READ_WRITE_TOKEN` | The old public store: only to keep decks published before accounts working until their owner signs in (then they move). |
| `SESSION_SECRET` | **32+ random characters**; signs sign-in links, keys the code HMAC and the rate-limit keys. |
| `OWNER_KEY` | 32+ characters. Only used to find decks published before accounts (owner ids were derived from it). Keep it unchanged until every old owner has signed in once. |
| `SESSION_SECRET_PREVIOUS` | Optional rotation aid for signed sign-in links. |
| `ALLOWED_OWNERS` | Comma-separated emails allowed to sign in and create decks. **Fails closed**: empty or unset means nobody (invitees can still sign in, see below). |
| `ADMIN_EMAILS` | Comma-separated emails of the people who run the service (lowercased, trimmed). Today it only hides the Pro list's Join button for them (`isAdmin(user)` in `lib/admin.js`); the admin dashboard will reuse it. There is **no fallback**: unset or empty means nobody is an admin. |
| `INVITEES_MAY_SIGN_IN` | On unless set to `0`: an address with a deck invite may sign in even if not on `ALLOWED_OWNERS`; it can open what was shared with it, and cannot create decks. |
| `SIGNUP` | `open` lets any address that can receive email sign in and own decks. Off unless you set exactly that. |
| `RESEND_API_KEY` | Emails the sign-in code and link, and invites |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional: "Continue with Google". Until **both** are set the button is hidden and the routes answer 404. See *Google Cloud setup* below. |
| `APP_URL` | e.g. `https://decks.brightkumedzro.com`. **Set it per environment**: used in emails and links. |
| `CRON_SECRET` | 16+ characters; the daily cleanup refuses without it. |
| `FROM_NOREPLY`, `BLOB_BASE_URL` | Optional overrides |

If the database, the private store or the mailer is missing, sign-in says only that it is not set up (the server log names what is missing, never the values), and everything on the device still works.

### Google Cloud setup ("Continue with Google")

1. Google Cloud console > APIs & Services > OAuth consent screen: app name Decks, scopes `openid`, `email`, `profile` (nothing sensitive).
2. Credentials > Create credentials > OAuth client ID > **Web application**.
3. **Authorized JavaScript origins**: `https://decks.brightkumedzro.com`
4. **Authorized redirect URIs** (exactly): `https://decks.brightkumedzro.com/api/auth/google/callback` (it is `${APP_URL}/api/auth/google/callback`; add the preview or localhost URL for other environments).
5. Put the client id and secret in `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and redeploy. Passkeys need no setup: the relying party is the host of `APP_URL`.

### Data model (Postgres)

`users`; `sessions` (SHA-256 of the cookie token, revocable); `login_tokens` (one row per sign-in email: HMAC of the code, attempts, expiry); `decks` (id = 96 random bits, owner, title/cover/slide count/referenced images/list preview mirrored from the document, `head_seq` = the log position the compare-and-append moves, `general_access` restricted | link_view, soft delete); `deck_members` (deck, email, nullable user_id until they sign in, role view | edit); `deck_updates` (n = position in the deck's log, handed out under the deck row's lock; Yjs update, user) and `deck_snapshots` (compaction: every 200 updates or 1 MB the log is folded into a snapshot and the folded updates are deleted); `passkeys` (one row per WebAuthn credential: public key, counter, name; deleted with the account); `auth_challenges` (single-use WebAuthn challenges and used Google states, hashed, minutes-long); `rate_limits` (fixed-window counters shared by all instances, hashed keys). Changes from the first sketch: `decks.cover`, `title` and `slide_count` are mirrored for the home grid; one `login_tokens` table covers both the link and the code (the link names the row, the code is checked against it); sessions use a random token rather than a signed cookie so they can be revoked one by one.

### Images

Private Blob store, `decks/<deckId>/a/<sha256[:32]>.<ext>`, uploaded once per hash (same picture, same name, no second upload), sniffed and validated by `lib/deckfmt.js` (PNG/JPEG/WebP structure, 4096 px, 4 MB). Delivery is an authenticated proxy, `/api/a/<deckId>/<hash>.<ext>`, not presigned URLs: a presigned URL is a bearer link that keeps working for a removed member until it expires, is unique per request (no shared cache), leaks through logs and referrers, and would put the storage origin in the CSP. The proxy checks access in the database on every request; restricted decks answer `private, no-cache` with an ETag (revalidated, access re-checked), "Anyone with the link" decks `public, s-maxage=15`.

### Schedules

`vercel.json` declares a daily `cleanup` schedule (03:00 UTC, path `/api/cleanup`, GET; needs `CRON_SECRET`). It purges decks deleted more than a week ago (rows and images), spent sign-in rows, old sessions and stale rate-limit counters, and deletes images no deck names after 24 hours, and sweeps unfinished uploads and migrated leftovers in the old public store.

### Abuse limits

Rate limits live in Postgres and are shared by every instance (see `SECURITY.md`). Image reads are limited per deck and address there too, but each costs a write: still add a Vercel WAF rate-limit rule on `/d/*`, `/api/a/*` and `/api/*` at launch.

### Sync and live co-editing

The editor keeps the deck as a Yjs document in this browser (y-indexeddb) and pushes new local updates debounced about 300 ms (`POST /api/decks/:id/updates`: validated against the merged document, then compare-and-appended, see `SECURITY.md`). Offline edits stay in the browser and sync when the connection returns.

**Live (owners and editors).** The editor also opens a WebSocket (`api/ws.js`, a Vercel Function that serves WebSockets on Fluid compute, using `ws`). It carries *committed* updates from other editors to this tab (an edit shows up in a fraction of a second) and presence: avatars in the top bar, an outline and tiny avatar on the slides people are on, live cursors, and a ring plus name chip on the field someone is typing in. Text is merged per character (every field is a Y.Text); the caret stays with its letters when someone types before it. The indicator says **Live**, **Reconnecting…** or **Offline — changes will sync**. Viewers and link visitors get no stream: they see changes on their next load.

How it fits together:

- *Between instances:* Postgres `LISTEN`/`NOTIFY` (`lib/pubsub.js`), one channel per deck, one listener connection per instance on `DATABASE_URL_UNPOOLED` (opened with the first stream, closed after the last, so Neon's free compute can sleep). After `commitUpdate()` the route NOTIFYs `{ t: 'u', n }`; each instance reads the new rows from `deck_updates` and pushes them. Presence rides the same channel as ids and positions only (no names or addresses: the receiving instance composes them), and only while another instance is listening, at most about 3 messages a second per deck. Nothing of the document, no notes, no names a client typed.
- *Resume:* every frame is a position `n` in the deck's log. A reconnect says `since=n` and gets exactly the rest (a merged catch-up if compaction folded rows away). The function's time limit (300 s) is handled by a planned close (4001) and an immediate resume.
- *Idle tabs:* a tab with no key, pointer or edit for about 12 minutes lets go of its socket (polling continues) and reconnects on the next input, so an open but untouched editor does not keep a server instance and a database listener awake. Signing out closes your streams at once.
- *Fallback:* where the socket cannot open (a blocking proxy, no `DATABASE_URL_UNPOOLED`, a platform without WebSockets) nothing changes: the editor polls (`GET .../updates?since=N`: every 2 s after a change, backing off to every 15 s, not while the tab is hidden). While the stream is up the poll slows to a 45 s safety net.
- *Local development and tests:* `npm run dev` runs the socket in the dev server with an in-memory pub/sub (PGlite cannot LISTEN across callers); `scripts/test-live.mjs` also drives the real `LISTEN`/`NOTIFY` code with a PGlite-backed client. The Neon WebSocket client itself needs a real direct Neon URL to exercise.

## Profile (`/account`, shown as "Profile")

A page linked from the avatar menu ("Profile"): **Profile** (name, edited inline with the same rules and limits as everywhere; the email is read only, "contact us" to change it), **Signing in** (whether Google was used; passkeys: add, rename, remove, `/account#passkeys`), **Devices** (every active session with a coarse device label like "Chrome on Windows", the country, when it signed in and was last active; sign one or all the other devices out), **Notifications** (the default mode of the emails about views for decks created from now on), **Pro** (join the Pro list; nothing is emailed yet, joining only stores the place on the list), **Your data** ("Download my data": one JSON file, 3 a day; "Delete my account": type the email, needs a sign-in from the last 10 minutes; removes the account's decks, their files in Blob, analytics, passkeys and sessions). Routes in `lib/accountroutes.js` (served by `api/auth/[action].js`), the export in `lib/export.js`, the deletion in `lib/accountdelete.js`. Tests: `node scripts/test-settings.mjs` (in `npm test`); e2e `E2E_PORT=3177 node scripts/e2e.mjs settings` (screenshots `out/shots/U-*.png`).

The viewer page's notice is never silent for a person who should hear something: a browser sending Do Not Track / Global Privacy Control sees "Your browser asked not to be tracked, so nothing is recorded" (nothing is sent), and the owner or an editor opening their own deck sees a preview ("Preview: viewers see a notice here. Your own views aren't counted"). Bots and every other reason not to record stay silent.

## Admin dashboard (`/admin`)

For the platform owner only (`ADMIN_EMAILS`; everyone else sees the plain 404; a sign-in from the last 10 minutes is required for every page and action). Sections: **Overview** (range 7/30/90/365 days: sign-ups, how people sign in, active creators, decks made and shared, viewer visits, "Coming back", "Where people drop off" (the anonymous "tried the editor" step is shown as not countable), Pro list, effects used with Pro marked), **Money** (empty state: billing is not live), **Users** (search, filters, sort, pages, CSV; a person's page with History and actions), **Decks** (details only; "Open for support" asks for a reason and shows the title and slides for 15 minutes), **Audit**, **System** (emails, scheduled jobs, database, rate limits, errors, product events), **Access** (early-access list in the database, Pro list). Code: `lib/adminroutes.js` (gate and routes), `lib/adminstats.js`, `lib/adminlists.js`, `lib/adminactions.js`, `lib/adminsystem.js`, UI in `public/js/admin/`, `public/css/admin.css`. Effects counts are stored per deck on every edit (`lib/effects.js`); "Active" and "Coming back" use `activity_days`. Tests: `node scripts/test-admin.mjs` (in `npm test`); e2e `E2E_PORT=3611 node scripts/e2e.mjs admin` (screenshots `out/shots/AD-*.png`). Details: SECURITY.md.

## Viewer analytics, named links, email gate (beta, free)

- **Analytics** per deck at `/e/<id>/analytics` (top bar button, and the deck card menu on the home grid): opens, unique viewers, median time, completion, a
  "who stayed" drop-off chart and an average-time-per-slide chart (hand-written SVG with a text table each), the list of visits, and each visit's slide-by-slide
  timeline. Owner and editors can read; only the owner deletes viewer data. "Pro soon" badge and "Join the Pro list" (`pro_waitlist`).
- **Viewers are anonymous** ("Viewer 1", "Viewer 2"...), unless they type an email at a gate ("entered email") or were invited. The viewer page shows a small notice
  with Privacy and "Don't track me" (all decks, reversible, also deletes what that browser left). Do Not Track and Global Privacy Control: nothing is sent.
  The owner's and editors' views, bots and link-preview fetchers, prefetch are not counted; a visit exists only once the deck rendered.
- **Links** (Share dialog): the general link plus named links per recipient (`/d/<id>/<token>`): on/off, expiry (1, 7, 30 days or a typed date), optional email gate.
  A named link opens the deck even when General access is Restricted. Expired or off links show a friendly page. "Emails about views", a mode per deck in Share and a default for new decks in Profile: **Named links + daily summary** (default: an instant email only for the first open of each named link and when a viewer enters an email at the gate), **Every new viewer** (once per viewer per deck per day, plus the summary), **Daily summary only**, **Off**. The **daily summary** (`lib/digest.js`, `api/digest.js`, scheduled at 07:00 and 07:30 UTC in `vercel.json`, guarded by `CRON_SECRET`) is one email per owner per day for every deck in the first three modes that had views the day before: opens, viewers, median time, how many reached the end, the slide with most time, the named links opened, a "View analytics" link, and a one-click "stop emails for this deck" per deck. It is idempotent (`digests_sent`), capped at 200 owners per run (the 07:30 run resumes), and has no tracking pixel. Unsubscribe links set the deck to Off.
- **Retention:** viewer analytics 12 months, platform usage events (`product_events`, server side counts only) 24 months; both by the daily cleanup. Deleting a deck deletes its analytics.
- **Security log:** `audit_log` (lib/audit.js), append only (database trigger), 24 months, no IP / user agent / email; admin.* and billing.* action names are reserved for later.
- **Launch step:** add a WAF rate-limit rule on `POST /api/v` (viewer analytics ingest) next to `/api/*` and `/d/*`; the database counters are only the backstop.
- **Pages:** `/privacy` and `/terms` (draft text, not legal advice; contact `contact@brightkumedzro.com`).
- **Environment:** nothing new. `OWNER_KEY` now also signs named-link tokens and hashes visitor ids: set it and never rotate it.
- Data model additions (`lib/db.js`): `deck_links`, `deck_settings`, `visits`, `visit_slides`, `view_notices`, `pro_waitlist`, `product_events`.
  Aggregation runs at read time (`lib/stats.js`); if a deck ever gets very large, add a daily rollup per (deck, day, slide).
- Tests: `node scripts/test-analytics.mjs` (in `npm test`); e2e `E2E_PORT=3177 node scripts/e2e.mjs analytics` (screenshots `out/shots/A-*.png`).
- Platform events recorded server side (`lib/events.js`, allow-listed enum/number props only): signed_up, signed_in, deck_created, share_changed, invite_sent,
  link_created, pro_list_joined, passkey_added, analytics_viewed. Not recorded (no server request happens): pdf_imported, present_started.

## PDF import, bulk edits (batch 3)

- **Import** (`js/editor/pdf.js`, `app.js`): choose *All pages* or a range (`32-70`, `1-5, 9`; validated, `js/player/pages.js`). Pages render at 2560x1440 (1920 on small devices), WebP q0.8 or JPEG q0.82, whichever the browser encodes faster. The import is *progressive*: every page is first drawn at 960 px so the deck is usable in seconds (slides carry `lo`, `src`, `page`), then each page is upgraded to full size in the background (one Yjs transaction per slide, the preview asset leaves the deck so it never counts twice against the quota; the daily cleanup deletes the orphaned preview blobs). Up to two PDF.js workers render in parallel (one on phones, low memory or very large files); uploads start as each slide is ready (4 at a time, previews first). A slow page is retried once at 1920 with a longer budget (budgets adapt to the median of the pages so far), and a page that still fails becomes a placeholder slide (`type: pending`) that can be retried from the slide. A PDF's SHA-256, page count and imported pages are recorded in the deck (`imports`), so importing the same file again offers *Continue from page N*, *Import all again* or *Choose pages*.
- **Apply to all** (transition panel) and **multi-select** (Shift/Ctrl-click, Ctrl+A, Esc, Shift+arrows, long-press on phones) are single Yjs transactions with a prominent Undo that reverts only your own change (`js/editor/bulk.js`, `undoable()` in `app.js`).
- **Confirmations** use one styled dialog (`js/ui/confirm.js`); there is no native `alert`, `confirm` or `prompt` anywhere (a test checks).
- **Sync states**: network failure = "Offline"; a 5xx = "Couldn't save to your account, retrying" with Details and exponential backoff; a 4xx = the server's own message.
- **Same account in two windows** shows as "You · other window" (dashed, not counted as a person).
- **Names**: accounts have a display name (`users.name`, rules in `public/js/doc/name.js`, server and browser share them). It comes from Continue with Google, the one-step "What should we call you?" after a new account is made, a one-time card for older accounts, or the account menu ("Your name…", 10 changes a day). Presence, Share, Analytics (invited viewers) and the emails use it, falling back to a guess from the address; it is never shown on public deck pages. Details in SECURITY.md ("Names").
- Tests: `node scripts/test-batch.mjs` (unit), `node scripts/e2e.mjs batch` (Chrome), `node scripts/e2e-owner-pdf.mjs` (local only, a real 75-page PDF; skipped when the file is missing).

## Deck format

See the header of `public/js/player/schema.js`. Slide types today: `image`, `statement`. Unknown types are kept and skipped by the player, so `poll`, `qa`, `quiz`, `reactions`, `layout:*` can be added later.

- **Transitions** (`slide.transition = { effect, duration, direction? }`): `none`, `fade`, the light ones (`push`, `slideover`, `wipe`, `zoomin`, `zoomout`, `flip`, `cube`, `iris`, `blinds`, `pixel`: CSS and one 2D canvas, no WebGL, in `fx2.js`) and the 18 Reveal effects (WebGL, with a crossfade fallback). `duration` is 200 to 10000 ms. `direction` is `l|r|u|d` (push, slideover, wipe), `h|v` (flip, blinds) or `l|r` (cube); a wrong value becomes the effect's default. An unknown effect is a fade.
- **Focus steps** (`slide.steps = [{ kind, rect, label?, count? }]`, on image and statement slides): `zoom`, `spotlight`, in `focus.js` `highlight`, `circle`, `arrow`, `blur`, `reveal` (the box is covered until its step plays), `magnify`, and in `marks.js` (styled by `css/marks.css`, which it loads itself) `click` (a cursor glides in, presses, a ripple spreads), `pulse` (a radar ping that settles to a soft outline), `underline`, `strike`, `box` (hand-drawn SVG strokes, like Circle), `note` (a sticky note on whichever side of the box has room, tied to it by a leader line; its text is the step's `label`, up to 80 characters), `stamp` (a rubber stamp slams on, the `label` up to 24 characters) and `countup` (a number counts up over the box: `count: { from, to, decimals 0..3, prefix, suffix }`, numbers within +-1e12, prefix and suffix up to 8 characters; invalid numbers fall back to 0 to 100, and the server refuses a count it would have had to change). A note, a stamp and a count-up are announced once, with their final text or value, in the player's live region (the animated copy is `aria-hidden`). A kind from a newer version is kept in the deck and skipped by the player. On a statement slide the steps play after the last line.
- Reduced motion: every transition is a short crossfade; zoom shows a ring; every other focus kind is shown at once in its finished state with a short opacity change (a count-up shows its final number).

## Editor shortcuts

Arrow keys or PageUp/PageDown change slide (when focus is not in a field). Alt+Up/Down (Alt+Left/Right on the sideways filmstrip, small screens) moves the selected slide; Delete removes it (Undo in the toast). The filmstrip has a "+" between slides and at the end (statement slide, import PDF pages there, duplicate), thumbnails can be dragged, and on phones each thumbnail has a "..." sheet and a press-and-hold drag. The settings pane (desktop, 1024 px and up) resizes by dragging its left edge, or with the arrow keys (16 px), Home and End; double-click resets it; the width is remembered in this browser.

## Illustrations (Storyset): slots to fill

Files in `public/img/illustrations/` are **placeholders** (simple accent-blue shapes). Replace each with the Storyset illustration, recoloured to `#33adff`, optimised SVG (SVGO) or WebP, about 400x260, same file name (use `.svg`, or change the extension in `app.js`, `home.js`, `api/d.js`). Download from storyset.com in the style named; the free licence requires the attribution already in the editor footer and the viewer.

| Slot (file) | Where it shows | Suggested search on storyset.com | Style |
| --- | --- | --- | --- |
| `empty-decks.svg` | Empty editor, empty Decks list | "presentation" or "empty" | Rafiki |
| `import-failed.svg` | Not a PDF, unreadable PDF, import stopped | "file error" / "error 404" | Amico |
| `too-many-pages.svg` | Over 80 pages, PDF too big | "documents" / "files" | Pana |
| `not-found.svg` | You need access / link not found | "page not found" | Rafiki |
| `offline.svg` | Server unreachable | "no connection" / "offline" | Cuate |
| `publish-not-configured.svg` | Sign-in not set up on the server | "settings" / "configuration" | Bro |

## Security notes

- PDFs are untrusted: PDF.js 6.5.438 (CVE-2024-4367 was fixed in 4.2.67), `isEvalSupported: false`, worker only, file size, page count and page size limits, and a time limit on opening, getPage, text, links and render; on timeout or cancel the loading task is destroyed so the worker dies.
- Link hotspots allow only http, https, mailto; opened with `rel="noopener noreferrer"`, destination shown on hover and focus.
- Deck JSON (IndexedDB, server, viewer) is validated by `schema.js`; text is only rendered with `textContent`; og tags are HTML-escaped.
- Deck API: session on every route, role checked per request in the database (other people get 404), random 96-bit ids, every Yjs update validated server side, real-structure image checks (PNG chunks to IEND, JPEG markers to EOI, WebP RIFF size and VP8/VP8L/VP8X chunk; at most 4096 x 4096; any trailing data refused), 4 MB per image, 40 MB and 80 slides per deck, content-hash image names, database rate limits. See SECURITY.md.
- Strict CSP (no inline scripts); presenter messages validated by shape and deck id.
- Headers on every route, the viewer included: nosniff, Referrer-Policy, Permissions-Policy (everything off except `fullscreen`, `autoplay` and `clipboard-write` for this origin, which Present mode and Copy link need), HSTS 2 years, COOP same-origin, X-Frame-Options. The editor CSP allows only this origin (`script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, no storage origin at all: images are blob: URLs or this origin's `/api/a`). The viewer page sets its own CSP in `api/d.js` (scripts and images from this origin only; images come through `/api/a`).
- Login CSRF: the sign-in page shows who the link signs in as (`a•••@domain`) before the button works.
- Sign-in timing: the mail is sent after the response (`waitUntil`), so allowed and unknown addresses answer in the same time.
- Known gaps: see the end of SECURITY.md.

## Self-hosted code

No third-party script runs on the app origin. `public/vendor/pdfjs` (pdfjs-dist 6.5.438: module, worker, wasm, cmaps, standard fonts, ICC profiles) and `public/vendor/reveal` (@brightkumedzro/reveal 1.5.0: only the effect entry modules in `PACKS` and what they import) are copied from the pinned devDependencies by `npm run vendor` and committed, because there is no bundler. The editor's import and every transition work without network. After changing either version, run `npm run vendor` and commit.

## Privacy

Slides stay on the device until you sign in; after that they are stored in your account (private Blob store and Postgres) and only the people you share with, or anyone with the link when you choose that, can see them. The only third party the pages talk to is Google Fonts (editor, sign-in page and the viewer page, which loads the deck's chosen font from fonts.googleapis.com and fonts.gstatic.com; that request exposes the viewer's IP address to Google). Self-host the four fonts if that matters for your audience.

## Light and dark theme

`public/css/theme.css` holds the tokens (light default; the dark values are Decks' original look). `public/theme.js` is loaded synchronously in the `<head>` of every page (external, so the CSP stays free of inline script): it sets `data-theme` on `<html>` from `localStorage["theme"]` or, with no saved choice, from the system setting, and follows the system live until the sun/moon switch is clicked. Slides, the editor stage and the present/viewer letterbox are never themed (cinema stays dark); the viewer's controls and badge are. Each illustration has a dark recolour (`public/img/illustrations/*.svg`) and a light original (`light/*.svg`); both `<img>` are lazy and CSS shows the right one. `npm run contrast` checks WCAG AA for every token pair in both themes (also part of `npm test`).

## Sign-in and sharing flow

- **Sign-in**: the dialog emails a 6-digit code and a link. Type the code in the dialog (only in the browser that asked for it: a short-lived cookie binds it; 5 wrong attempts, 10 minutes), or open the link anywhere: the sign-in page shows who it signs in as (`a•••@domain`) before the button works, then tells the waiting tab by BroadcastChannel (`storage` event and a 3 s poll as fallbacks). Local decks move into the account at sign-in; a deck that was published before keeps its `/d/<id>` link.
- **Other ways in**: "Continue with Google" (when configured) and "Sign in with a passkey" sit above the email form; both go through the same allow-list and invite rule as the code. After any sign-in a one-time, non-blocking offer suggests adding a passkey ("Not now" is remembered on that device); the account menu's *Passkeys* dialog adds, renames and removes them. Details in SECURITY.md.
- **Share** (one button, no publish step): people (chips, paste lists, *Can view* / *Can edit*, optional note, "Notify people"), a member list with role change and "Remove access", and General access (*Restricted* or *Anyone with the link can view*). Copy link always works; with Restricted it works only for people who have access. Editors see the dialog read-only. Invitees sign in with the invited address (the "Shared with me" tab lists their decks). Viewers see changes on their next load.
- **Emails** (`lib/emails.js`): the sign-in email leads with the code; the invite says "shared" or "invited you to edit" with the sender, optional note and a deck card (the cover only for open-link decks, since a private image cannot go in an email). There is no "your deck is live" email: sharing is not a publish step any more, so nothing happens that deserves one.

## Dropdowns

There is no native select element anywhere in the app (a test fails if one appears). `public/js/ui/select.js` is the one dropdown: a button with a popover listbox in the menus' look, full keyboard (Enter/Space/Arrows open, Up/Down/Home/End/PageUp/PageDown, typeahead, Enter selects, Esc closes and returns focus, Tab closes), click outside closes, flips above near the bottom of the window, bottom sheet at 640 px and narrower, optional one-line descriptions and icons, both themes, reduced motion.

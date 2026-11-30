# Decks: access model and trust boundaries (Phase A and B)

Short, for the independent security review. Code references are to the files that decide each rule.

## What is protected

Account decks (slides, speaker notes, images), the member list of each deck, and accounts themselves. Decks are private by
default and belong to one owner.

## Roles

| Caller | Content (read) | Content (write: updates, images) | Members, general access, delete |
| --- | --- | --- | --- |
| Owner | yes | yes | yes |
| Editor (invited, "Can edit") | yes, notes included | yes | no (403) |
| Viewer (invited, "Can view") | only through the viewer page `/d/<id>`, no notes | no (403) | no (403) |
| Anyone, when general access is "Anyone with the link" | viewer page only | no | no |
| Everyone else (signed in or not) | nothing: 404, indistinguishable from "no such deck" | no | no |

Editing is never granted by a bare link. The single decision point is `access()` in `lib/decks.js`; every route in
`lib/deckroutes.js`, `api/d.js` and `api/a/[id]/[file].js` calls it and answers 404 when it returns null.
Owner powers (sharing, members, general access, delete, invites, creating decks) additionally need `user.owner` (the address is
on `ALLOWED_OWNERS`, or `SIGNUP=open`). An owner who was taken off the list but can still sign in (an invite to somebody else's
deck: `user.invited`) keeps read and edit on the decks they made and nothing else: `access()` answers `edit` for them.
With no invite left their session stays valid (the list gates starting a sign-in, not sessions) but `access()` treats them as a
stranger on their own decks, so de-listing someone stops them editing at once.
Authorisation is evaluated against the database on every request (no cached grants), so removing a member or switching to
Restricted takes effect on the next request. The one exception is the edge cache on "Anyone with the link" pages and images:
`s-maxage=15`. Those responses carry `Vercel-Cache-Tag: deck-<id>`, and restricting, deleting or removing a member from the deck
calls `dangerouslyDeleteByTag` (`lib/cdn.js`), so CDN copies go at once where that API exists; where it does not (local, tests,
a failed call) the 15 second window is the fallback. Restricted responses are `private, no-store`: the browser keeps nothing.

## Trust boundaries

1. **Browser to API.** Same-origin (`Origin` header must be ours) plus a content type a cross-site form cannot send
   (`application/json` or `application/octet-stream`) on every write (`sameOrigin()` in `lib/http.js`). The session cookie is
   `__Host-decks_session` (Secure, Path=/, no Domain, HttpOnly, SameSite=Lax).
2. **Client-sent Yjs updates are untrusted.** `appendUpdate()` (`lib/decks.js`): size cap (1 MB per update, 6 MB per deck);
   applied to the deck's current state on a throw-away `Y.Doc`; refused if it leaves pending (missing-history) structs, if
   `checkShape()` (`public/js/doc/ydeck.js`) finds an unknown key, wrong type, oversized string, too many slides/lines/steps/hotspots
   or another root type, if the result is not a valid deck for `cleanDeck()` (`public/js/player/schema.js`, same validator as
   before), if two slides share an id, if a hotspot URL is not http/https/mailto or a step kind is unknown, or if an image it
   names is not stored for that deck. `checkShape()` also walks the *raw* Yjs items (`checkRaw()`), because the API only shows
   part of a document: a Y.Text may hold only live plain text (no format attributes, embeds, types or keys), a Y.Array only child
   types, a Y.Map only keyed values (no list items), at the schema's depth (5) at most. The stored size may not exceed 3 x the
   clean JSON + 64 KB (`HIDDEN` in `lib/decks.js`). Compaction is triggered by the size of the rows since the last snapshot.
   **Compare-and-append is one SQL statement** (`commitUpdate()`): it takes the deck row's lock, moves `decks.head_seq` from the
   value the update was validated against to +1 and inserts the row at that position `n` (ordering and polling are by
   `(deck_id, n)`, never the bigserial). Two writers that validated against the same head cannot both commit, rows commit in
   order, and a reader never skips one. `compactAt()` takes the same lock and only goes ahead while `head_seq` is what it read, so
   a snapshot can never cover a row it did not include. Client JSON is never accepted as a deck.
3. **Images** live in a *private* Blob store (`PRIVATE_BLOB_STORE_ID`, OIDC), at `decks/<deckId>/a/<sha256[:32]>.<ext>`. The upload
   route checks the name equals the content hash, sniffs the real image structure (PNG/JPEG/WebP, no polyglots, 4096 px, 4 MB)
   and stores each hash once. Nothing is served by storage URL: `/api/a/<deckId>/<hash>.<ext>` authorises per request (see the
   header comment there for why not presigned URLs), answers `nosniff`, `Content-Security-Policy: sandbox`, and only serves an
   image the deck's current document names (`decks.refs`, mirrored on every accepted update): a deleted slide's image is gone.
   The per-deck quota counts only referenced images; images uploaded but not yet named (they arrive before the update that uses
   them) have a ceiling of their own (2 x the quota) and the daily cleanup deletes unreferenced images older than 24 h
   (`cleanupImages()`). Any query string on an image URL is redirected to the clean URL, and a database counter limits each
   (deck, address) pair to 1,500 image reads a minute.
4. **Sign-in.** One row per email in `login_tokens`: the link carries a signed token naming the row; the 6-digit code is stored only
   as an HMAC (`SESSION_SECRET`). 10 minutes, single use, 5 wrong code attempts (counted before comparing, so parallel guesses
   cannot beat it). Asking for a code never retires another one (a stranger could cancel yours): a successful sign-in does.
   The code is bound to the browser that asked: `/request` sets a `__Host-decks_pre` cookie (random nonce, 10 minutes) whose
   hash is stored with the row, and `/code` only tries rows with the matching hash, so somebody triggering mail to your address
   can neither guess at your code nor use up its attempts from elsewhere. The link is not bound (it works on another device).
   Daily cap of 40 failed codes per address, counted only for real attempts; the trade-off is that someone who keeps requesting
   codes for an address can lock the *code* path of that address for the day (the emailed link still works). The email carries no
   text a requester typed. Signing in on a browser that has another session revokes that session. The same work is done for every address, allowed or not; only the email is
   conditional and it is sent after the response. Sessions are random 256-bit tokens, stored as SHA-256, revocable.
5. **Who may sign in.** `ALLOWED_OWNERS` (or `SIGNUP=open`) may sign in and own decks. An address holding a deck invite may also sign
   in (`INVITEES_MAY_SIGN_IN`, on unless `0`) but cannot create decks. The allow-list gates *starting* a sign-in and the owner's powers
   (creating decks, sharing: `allowed()` is re-checked on every request), not the validity of a session that was already verified by an
   emailed code: an account that loses its last invite (or is removed from `ALLOWED_OWNERS`) stays signed in until the session expires, is
   revoked or signed out, but sees nothing it has no access to, cannot create decks, and has to be invited again to open a deck (which
   needs no new sign-in). Access to any one deck is still decided per request from the database (`deck_members`), so removal from a deck
   is immediate. The same work is still done for every address at `/request`.
6. **Rate limits** are fixed-window counters in Postgres (`rate_limits`), shared by all instances, keyed by an HMAC of the subject
   (never a raw IP or email). Sign-in email: 10/hour per address (plus-addressing folded), 3/hour per (IP, address) pair and 20/hour per IP; code attempts 30/hour
   per address and 60/hour per IP; link redemption 60/hour per IP; API 3000/hour per user; the sync poll (GET updates) has its own
   buckets (9,000/hour per user, 30,000/hour per IP); the live stream handshake 600/hour per user and 1,500/hour per address plus the live caps in item 9 and the client backs off from 2 s to 15 s while idle and pauses when the tab is
   hidden; shares: 60/hour and 100/day per owner, 100/hour overall; image reads 1,500/minute per (deck, IP). **The WAF rate-limit
   rule on `/api/*` and `/d/*` is still required at launch**: these database counters cost a write per request, so they backstop
   abuse but are not a substitute for a limit in front of the functions.
7. **Pages.** CSP `script-src 'self'` everywhere (no inline scripts), the viewer sets its own CSP (no storage origin), HSTS (`includeSubDomains`, no preload),
   COOP, `X-Frame-Options: DENY`. The "You need access" page is identical for a private deck and one that does not exist and carries no
   title or cover. Link-preview images (`og:image`) are only offered for "Anyone with the link" decks.
8. **Speaker notes** are in the document, so only owners and editors receive them (sync endpoints are closed to viewers); the viewer
   JSON drops them (`viewerDeck()` in `lib/deckfmt.js`).

9. **Live co-editing (Phase B): the stream** (`api/ws.js`, `lib/collab.js`, `lib/pubsub.js`). A WebSocket for owners and editors only; viewers,
   link visitors and strangers never get one ("live on next load").
   - *Handshake.* Decided before the upgrade, in the same order as the HTTP routes: `Origin` must be this site (`originOk()`, a missing
     Origin is refused: a cross-site page cannot ride the visitor's cookie), per-address limit, session cookie (`currentUser()`), then
     `access()` from the database: no access is 404 (as everywhere), viewer 403, owner or editor proceeds. Refusals are plain HTTP
     status lines: no socket is created. Database-backed caps (`stream_conns`, rows that expire by themselves if an instance dies):
     8 live streams per user and 40 per address across all instances; 600 attempts an hour per user and 1,500 per address
     (`rate_limits`); per instance 150 connections and 30 decks (the platform shares ~1,024 file descriptors), and no new deck feed above a
     heap threshold (700 MB, `DECKS_HEAP_MAX`; that client keeps polling). The address is `x-real-ip`, else the first `x-forwarded-for` hop
     (`edgeIp()`); the upgrade socket's own address is never used, since behind the proxy it is shared by everybody. With neither header the
     per-address cap is skipped (empty `ip_key`) and the per-user caps still apply. The handshake's `Upgrade`, `Sec-WebSocket-Key` and
     `Sec-WebSocket-Version` are checked before the `stream_conns` row is written, and a handshake that fails afterwards deletes its row
     when the socket closes, so aborted handshakes cannot hold slots.
   - *Revocation.* Every stream re-reads the session and the role from the database about every 25 s (`recheck()`), and at once
     when the deck's access changes: removing a member, changing a role, or deleting the deck publishes an access message on the deck's
     channel (`tell(id, { t: 'a' })` in `lib/decks.js`) that every instance acts on. A removed or demoted editor is closed with code
     4003 and a goodbye. Signing out (this device or all) tells every deck the account has a stream on to re-check (`api/auth/[action].js`),
     so those streams close at once; the periodic check is the backstop. An access event that arrives while a check is already running
     queues another check instead of being dropped, and one check runs right after the stream attaches (the handshake-to-attach window).
   - *The stream cannot write.* It takes no document: updates still go through `POST /api/decks/:id/updates` (CSRF, `validate()` on the
     merged document, compare-and-append, rate limits), and only after `commitUpdate()` succeeds does anything get broadcast. What is
     broadcast is read back from `deck_updates` by position (`rowsSince()`), never taken from the request, so a stream can neither
     invent nor reorder history. Each connection tracks the last position it was sent; a reconnect passes `since` and gets exactly the
     rows after it (one merged update if compaction folded some away), so nothing is skipped or repeated.
   - *Presence* is ephemeral (never stored) and composed on the server: name, initial, colour and address come from the account the
     session belongs to (`public/js/doc/people.js`); a client can only say a slide id that exists in the deck (checked against a
     server-side mirror of the document), one of a fixed list of field names, and a pointer position clamped to 0..1. Everything else
     (extra keys, names, colours, binary, > 1 KB, bad JSON) is dropped; a token bucket (25/s, burst 40) limits each connection and one that
     keeps sending garbage or flooding is closed (1008). The browser puts names in the page with `textContent` only. Presence that arrives
     from another instance is checked again with the same rules before it is used.
     Co-editors see each other's name and address in the avatar tooltip (they can already see the member list). The name is `users.name`, else a guess from the
     address; a rename reaches live sessions within a minute at most (stream re-check ~25 s, other instances' name cache 60 s) and usually at once: `POST /api/auth/name`
     publishes the `a` message on the decks the account has a stream on, which clears the name cache and re-checks the streams.
   - *Between instances* the only channel is Postgres LISTEN/NOTIFY on the direct connection (`DATABASE_URL_UNPOOLED`, used for nothing
     else), one channel per deck. Payloads are control messages (a new head position, "re-check access", an instance beacon, presence as
     connection id + account id + slide id + field + position), never document text, notes, email addresses, names or colours (the receiving
     instance composes those from the account id), and are never stored or logged. Presence is published only while another instance is known
     to be on the channel, at most ~3 messages a second per deck, split into messages of <= 20 peers, and an unchanged position only about
     every 10 s; an oversize payload is logged and not sent. A listener reconnects by itself
     and tells its streams to re-read the database, so a lost notification costs latency, never correctness. Without the unpooled URL
     the endpoint answers 503 and clients keep polling.
   - *Memory.* A feed (the server-side copy of a deck, one per deck per instance) is released when its last connection leaves, including
     when that happens while it is still starting (LISTEN and the first read). Its recent-rows ring is bounded by bytes (3 MB, oldest out
     first) as well as count, and merged catch-ups are never kept in it.
   - *Lifetime and fallback.* A stream is closed before the 300 s function limit (4001) and the client resumes at once; a tab with no key,
     pointer or edit for ~12 minutes closes its socket (polling continues; the next input reconnects at once), so an idle tab does not hold
     an instance and a database listener all day. The HTTP poll (same authorisation as before) stays as the fallback and as a 45 s safety
     net while the stream is up. Update POSTs (each costs a full read of the deck) have a per-person, per-deck byte budget on top of the
     hourly count: at most 6 updates over 64 KB a minute and 8 MB in 10 minutes; typing sends tiny updates and never comes near it.
   - *Not changed:* CSP `script-src 'self'` and no inline scripts, `__Host-` cookies, the validate + compare-and-append path, roles read from
     the database on every request. `connect-src 'self'` covers the socket (same host, `wss:`).

## Google sign-in and passkeys

Both end in the same place as the email code: `startSession(email)` (the `__Host-decks_session` cookie, 30 days) after the **same
`canSignIn` gate** (`ALLOWED_OWNERS`, `SIGNUP=open`, or an invite). A refused address sees the same neutral screen / answer as the
email flow: nothing says whether it is allowed or invited. As with every method, the list gates *starting* a sign-in; an existing
session of a de-listed address stays valid (and `access()` treats it as before). A passkey of such an address is kept but refused
at sign-in until the address may sign in again, and cannot be added while it may not.

**Google (OpenID Connect, authorization code + PKCE).** `GET /api/auth/google` -> Google -> `GET /api/auth/google/callback`
(`lib/google.js`). Off until `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are both set: the button is hidden and the routes answer
404 without naming a setting. State, PKCE verifier and nonce travel in one short-lived (10 min) signed cookie `__Host-decks_goog`
(HttpOnly, Secure, SameSite=Lax, Path=/), cleared on the callback, and the state is also recorded as used in `auth_challenges`
(kind `goog`), so a replayed callback fails. The ID token is checked with small `node:crypto` code: RS256 only (no `none`, no HS256
key confusion) against Google's JWKS (cached by `kid`, honouring max-age, refetched once on an unknown `kid`), `iss` is one of
`https://accounts.google.com` / `accounts.google.com`, `aud` is our client id, `exp`/`iat` within 60 s skew, `nonce` matches, and
`email_verified === true`. The email is normalised like the email flow. Return-to is a same-site deck link (`/d/<id>` or `/e/<id>`)
or nothing: never a URL. Nothing from Google is stored except the address and the display name (`name`, else `given_name` + `family_name`), and the name only when it passes the same rule as a typed name
(below) and the account has no confirmed name yet; no tokens, no picture, no other claim; the access token in the token response is never read. Failures (cancelled consent, state mismatch, unverified email, bad token) show a friendly page with a
way back to email sign-in and log no token or address. The endpoints can only be moved by code that imports `__setGoogle()` (tests and
the e2e run); no environment variable can point sign-in at another server.

**Passkeys (WebAuthn, `lib/webauthn.js`, `lib/passkeys.js`).** rpID is the host of `APP_URL` (`localhost` in dev), the expected origin
is `APP_URL`. Challenges are 32 random bytes, stored only as SHA-256 in `auth_challenges`, valid 5 minutes and spent by one
`DELETE ... RETURNING` (single use). A registration challenge is bound to the signed-in user; a sign-in challenge to the browser that
asked (`__Host-decks_pk` cookie, only its hash is stored). Verified: client data type, challenge, origin, rpIdHash, UP flag (UV is
`preferred`, not required), the signature over authData || SHA-256(clientData) with the stored public key (ES256 and RS256 only),
and the signature counter (a counter that does not go up, when either side is non-zero, is refused and the credential is flagged
and shown as blocked; synced passkeys that always send 0 keep working). Attestation is `none`: the attestation statement is not
trusted or stored. `residentKey: required`, so the sign-in needs no email first (no account-existence oracle). A credential id is
unique across users, so another user's credential cannot be registered or used. At most 10 per account. Add, rename (40 characters),
remove and list need a live session plus the CSRF rule (Origin + JSON); the user handle is the account uuid (no email or name).
Account deletion removes them (`ON DELETE CASCADE`). Browser code is in `public/js/passkeys.js` (no inline script, feature-detected, the
UI is hidden where unsupported). Every new route is rate limited like the existing auth routes (per address and per account).

**Hardening from the security review.**
- *A passkey outlives the session that adds it*, so adding one needs a **fresh session**: `sessions.created_at` within 10 minutes
  (`isFresh()` in `lib/auth.js`; `register-options` and `register` answer 403 `fresh` otherwise). A sign-in by any method, a
  passkey sign-in included, starts a fresh session. From the account menu the UI says to confirm it is you, runs the normal sign-in
  and brings the person back to Add. The account holder is **emailed** when a passkey is added (device name, time, what to do);
  the mail is sent after the response and a failure never fails the registration. **Removing a passkey revokes all the user's
  other sessions** (the current one stays; their live streams close at the next periodic check, about 25 s). "Sign out of all
  devices" does not remove passkeys (they can sign in again): its confirm dialog says so and offers "Remove passkeys and sign out".
- *Google and addresses Google does not host.* `email_verified` only proves control of the mailbox for addresses Google runs.
  Accepted: `@gmail.com` / `@googlemail.com`, or a Workspace account whose `hd` claim equals the address's domain. Anything else
  gets "Use an email code for this address" (no address in the page, no prefill) and the email flow, which proves the mailbox.
- *User verification is required* at registration and sign-in (`userVerification: 'required'`, and an authenticator-data UV flag
  of 0 is refused), so a stolen unlocked device or a presence-only key is not enough.
- *The 10-passkey cap is atomic*: a `BEFORE INSERT` trigger on `passkeys` locks the user's row and counts, so parallel
  registrations queue and the eleventh is refused by the database (the route also checks, for a clean 409).

New tables: `passkeys` (id, user_id, public_key SPKI, alg, sign_count, transports, name, created_at, last_used_at, flagged_at) and
`auth_challenges` (hash, kind, user_id, pre_hash, expires_at; expired rows go in the daily cleanup). New cookies: `__Host-decks_goog`,
`__Host-decks_pk` (both HttpOnly, Secure, SameSite=Lax, minutes-long, single use).

## Migration of decks published before accounts

On the owner's first sign-in (`lib/legacy.js`), decks in the old public store move into the account with the same id,
`general_access = 'link_view'`, images re-stored privately under their hash. The public copies are deleted only after the new copy is
complete. If that delete fails, the next run still deletes it (a deck that already exists in the account no longer ends the retry), and
the daily cleanup (`sweepMigrated()`) removes public folders of decks that exist in the account with a matching owner. Until then
`/d/<id>` falls back to the public copy, so no link breaks.


## Viewer analytics, named links, email gate, platform events

New data: `visits` (one row per counted open), `visit_slides` (time per slide), `deck_links` (named links), `deck_settings` (notify on/off,
email gate on the general link), `view_notices` (one row per viewer per deck per day that already caused an email), `pro_waitlist`
(user ids), `product_events` (platform usage counts, see below). Code: `lib/viewlog.js` (ingest), `lib/stats.js` (reads),
`lib/links.js` (named links, grants, gate), `lib/analyticsroutes.js` (owner routes), `api/v.js` (the one endpoint a viewer's browser calls),
`public/js/player/track.js` (client, about 1.7 KB gzipped, nothing third party).

**What a visit stores:** deck, link used (id and name at that moment), a keyed hash of a random per-browser id (`HMAC(OWNER_KEY, deck|id)`, 22
characters; the raw id stays in the viewer's localStorage, `decks:vk:<deck>`, never in a cookie, never shared between decks), country code
from `x-vercel-ip-country` (two letters or NULL), device class (phone, tablet, desktop, from the user agent, which is then discarded), the
slide ids at that time, start and last time, milliseconds per slide, furthest slide, and the address only when the viewer typed it at an email
gate ("entered email", never verified) or is an invited member (account id). **Never stored: IP address, full user agent, referrer.**
Retention: 12 months (`cleanupAccounts()` deletes visits older than that; `visit_slides` cascade); deleting a deck deletes its visits at
once (`softDelete`), the rest cascades at purge; the owner can delete one viewer's data or all of the deck's analytics.

**What counts:** the browser calls `start` only after the deck has rendered (and after prerender activation). The server refuses to count (no
row): the owner and editors, bots and link-preview fetchers (user agent list in `lib/viewlog.js`, empty or tiny user agents, headless, scripted
clients), `DNT: 1`, `Sec-GPC: 1`, `Sec-Purpose: prefetch/prerender`, a link that is off or expired, a gate not yet passed, decks that do
not exist or the caller cannot see (the answer is the same `{ track: false }`). The client additionally sends nothing when `navigator.doNotTrack`,
`globalPrivacyControl` or `webdriver` is set, or when the viewer chose "Don't track me" (`decks:notrack` in localStorage, all decks; reversible;
choosing it also calls `forget`, which deletes this browser's visits of that deck). Legacy (pre-account) decks are not tracked.

**Visit token and events.** `start` answers with `sign({ v: visit, d: deck, l: link, k: visitor, exp }, 'visit')` (HMAC under SESSION_SECRET, scope
`visit`, 30 minutes, renewed by every accepted batch). A batch `{ tok, q, s: [[slide, ms], ...] }` is accepted only if the token verifies and
its visit row matches deck, link and visitor; `q` (a sequence number) must be greater than the stored one, claimed with one conditional
`UPDATE ... WHERE seq < q` (replays and out-of-order batches match nothing); at most 50 segments per batch and 3,000 per visit; slide index must
be inside the deck snapshot taken at `start`; one segment is capped at 30 minutes; the time in a batch is scaled down to the time that really
passed since the visit started (+3 s, in total, see Review fixes), so a client cannot invent attention. Limits (`rate_limits`): start 900/hour per address and 1,000/hour per deck and 30,000/hour overall; events 600/hour per visit and 9,000/hour per address. The body is capped at 4 KB.

**Transport and CSRF.** `POST /api/v` obeys the normal rule (our `Origin` + `application/json`). The client uses `fetch(..., { keepalive: true })`
on `pagehide` and `visibilitychange`. `navigator.sendBeacon` is **not** used: it cannot send `application/json` without a CORS preflight and a
`text/plain` beacon would need a CSRF exception; there is no exception. The only GET with a side effect is the unsubscribe link (below).

**Named links.** Token in the URL path `/d/<deck>/<token>`: 12 random characters (row id) + 16 characters of `HMAC(OWNER_KEY, 'link|' + id)`; nothing
secret is stored, a guessed id fails the HMAC (`parseLinkToken`, constant-time). **OWNER_KEY is therefore now also load-bearing for links and viewer
hashes: set it, never rotate it** (rotating breaks every named link and renumbers "Viewer N"; if it is unset the fallback is SESSION_SECRET with the same
consequence). A valid, on, unexpired link is its own grant: the viewer page opens even when General access is Restricted and sets a 6-hour
cookie `__Host-decks_lg_<deck>` (signed, HttpOnly) so the images route (`/api/a`) can serve that deck's images; that route re-checks in the database
on every request that the link is still on, so turning a link off or letting it expire stops images at once. Pages reached through a named link
are `private, no-store` with `Referrer-Policy: no-referrer`. An off or expired link shows the same friendly 410 page whatever the deck (no title,
no cover); a wrong key or unknown id is "no such deck". Members keep their own access whatever the link says. Up to 25 links per deck. Expiry:
named links only (the general link's on/off is General access; there is no expiry on it in v1).
**Email gate** (per named link, and for the general link via `deck_settings.ask_email`): the page contains no deck data until an address has been typed;
`POST /api/v {t:'gate'}` validates the format, rate-limits (120/hour per address) and sets `__Host-decks_g_<deck>` = signed `{ email, link, exp 30 days }`
(HttpOnly, SameSite=Lax, Secure). It is a soft gate: the address is not verified (the UI says "entered email"), and anyone can type any address. Members
are never gated. Gated pages are not edge-cached.

**Who can read and change.** `GET analytics` and the visit timeline: owner and editors (they already see the members and the deck); invited viewers
and strangers get 403/404 before any query. Links (create, rename, on/off, expiry, gate, delete, and the URLs themselves), settings (notifications, general
gate), deleting a viewer's data or all of the deck's analytics: owner only (editors never receive link URLs, a link is a grant). All writes need
CSRF + the general API limit; link creation 60/hour per owner. Tests: `scripts/test-analytics.mjs` (every route as anonymous, stranger, invited
viewer, editor, owner).

**Email on views.** Each deck has a mode (`deck_settings.notify_mode`: `links` default, `every`, `daily`, `off`; users have a default for new decks in `users.notify_default`; a row without a mode follows the old `notify` boolean). Instant mail: in `links` only the first open of a named link (claimed atomically in `link_opened`, in every mode) and a viewer entering an email at the gate (the address stays plain text, "(not verified)", owner only); in `every` "Someone just opened <deck>" at most once per viewer per deck per day (`view_notices` insert-or-skip); none in `daily` and `off`. Always at most 10 per deck and 30 per owner per day (a stranger inventing viewer ids cannot flood the owner's inbox). The **daily summary** (`lib/digest.js`, `GET /api/digest`, schedules `0 7 * * *` and `30 7 * * *`, `Authorization: Bearer $CRON_SECRET` exactly like the cleanup: 503 without a 16+ character secret, 401 otherwise) mails each owner once per UTC day for decks in the first three modes with views in the previous UTC day: the owner's row in `digests_sent` is claimed first (`ON CONFLICT DO NOTHING`), so retries and overlapping runs never double-send, a failed mail releases the claim, and a run handles at most 200 owners (the later run resumes). It carries counts, a median, a slide name and named link names, never a viewer's identity, and no image but our logo. Account deletion removes the owner's `digests_sent` rows (cascade). The text is escaped, the subject cannot carry line breaks (`sendMail`). The footer link is
`/api/v?u=<sign({d: deck, exp: 2 years}, 'unsub')>`: one click, no login, GET, idempotent, turns that deck's notifications off and nothing else
(a mail scanner that opens it only switches an optional email off; the owner can switch it back in Share). It is not an RFC 8058 one-click POST,
so no List-Unsubscribe header is sent.

**Platform events (`product_events`).** `lib/events.js` `track(name, userId, props)`: server side only, fire-and-forget (`waitUntil`, errors swallowed,
logged only with `DEBUG`), props pass a per-event allow-list of enums, booleans and small integers (an unknown event or a value outside the
list is dropped, so no email, title, file name or free text can be stored; tested). Recorded: signed_up and signed_in (method), deck_created
(source enum from the request body), share_changed (general), invite_sent (count), link_created (named, ask_email), pro_list_joined,
passkey_added, analytics_viewed. **Not recorded** because no server request happens: pdf_imported (the import runs in the browser) and
present_started (presenting is client side). 24 months retention (cleanup); `user_id` is `ON DELETE SET NULL`, so deleting an account keeps the counts.

**Security log (`audit_log`, `lib/audit.js`).** Append-only record of account, sharing and link changes: actor (user id, or kind `admin`, `system`,
`viewer`), action, target (kind, id), deck id, small `details`, country (`x-vercel-ip-country`) and a coarse device class. No IP address, no user agent, no email,
no title or name. `audit(req, {...})` never throws and never blocks (fire-and-forget with `waitUntil`, errors swallowed), `details` pass a per-action
allow-list of enums, ids, booleans and small integers (a member is recorded by user id, never by address). Recorded: `auth.signin` (method),
`auth.signin_limited` (which limit: email_request, code, code_daily, link, google, passkey), `auth.signout`, `auth.signout_all`, `auth.session_revoked`,
`account.created`, `account.renamed` (source enum only, never the name), `account.deleted`, `passkey.added/renamed/removed`, `deck.created/deleted/restored/renamed` (restored has no route yet), `share.general_changed`,
`share.member_invited/role_changed/removed`, `link.created/renamed/enabled/disabled/expiry_set/ask_email_changed/deleted`, `analytics.viewer_deleted`,
`analytics.deleted_all`, `settings.notify_changed`, `settings.gate_changed`, `pro.joined`, `viewer.opted_out`. `admin.*` rows (kind `admin`, written only by the dashboard; see "Admin dashboard"). Reserved, not written yet: `billing.*`.
**Append-only is enforced by the database**: trigger `audit_guard` (BEFORE UPDATE OR DELETE, and `audit_notruncate` for TRUNCATE) raises `audit_log is append-only`.
The application has no UPDATE or DELETE statement against the table. Two exceptions, both inside SQL: (1) the 24-month retention (`cleanupAccounts()`) is one
statement, `WITH s AS (SELECT set_config('decks.audit_prune','on',true)) DELETE FROM audit_log WHERE at < now() - interval '24 months' AND (SELECT count(*) FROM s ...) = 1`;
the setting is transaction-local, so nothing else can ride on it; (2) the trigger `audit_user_gone` (BEFORE DELETE ON users) sets `decks.audit_anon` locally and
replaces `actor_user_id` with NULL and `actor_label` with a random `deleted user #<8 hex>` in that user's rows (and in `target_id` and `details.member` where they name the user) (the guard only allows an UPDATE that changes
exactly those two columns), then writes `account.deleted` (actor kind system, label as target, no email). A role that owns the table could still drop the trigger: use a
separate database role for the application without ownership of `audit_log` if that matters (the Neon default role owns it).

**Review fixes (analytics batch).** (1) Cookies are read with a plain parser (`readCookie` in `lib/http.js`), not a regular expression built from the name; the gate and
link cookies are found anywhere in the header. (2) The open page of a deck is edge-cached only when no gate applies to anybody: a gate on the general link makes it
`private, no-store` for members too, and switching that gate purges the CDN tag. (3) `forget` is limited (10 an hour per visit, 120 per address) and writes its audit row only
when it deleted something. (4) Gate addresses must match a strict pattern (letters, digits and . _ % + - before the @, dotted labels and a letter TLD: no / : ? # quotes or spaces); the notification
says "Someone who entered <address> (not verified) opened <deck>" with the address as plain text (not in the subject, not a link). (5) Start caps per hour: 1,000 per deck, 900 per address, 30,000
overall (over a cap the visit is simply not recorded, never an error for the viewer); a visit takes its slide ids from `decks.slide_ids` (mirrored by every update, computed once for older decks): no read
of the document per start; "all time" is bounded to the 12 months kept. (6) The time recorded for a visit can never exceed the time since it started plus 3 s, in total: parallel or repeated batches
share one allowance; a batch is claimed with `UPDATE ... WHERE seq = <read>` and re-computed if another batch got in first. (7) Editors see everything the owner sees except the addresses viewers typed at an email gate, stripped in the API response (`lib/stats.js`): that visit is "Viewer n" with kind entered. Invited viewers show by account email to owner and editors (editors already read the member list in Share). (8) On account deletion the log's actor, `target_id` and `details.member` for that user are all rewritten to one random per-deletion label
(`deleted user #<8 hex>`, not derived from the id: the key for a keyed label is not available in SQL, so it is random; the rows of one deletion share it). (9) A named link's image grant also requires the
link's gate cookie when the link asks for an email, so switching a gate on takes effect for images at once. Launch step: add a WAF rate rule on `POST /api/v` (the database counters are a backstop).

**Pages.** `/privacy` and `/terms` are static, no script; contact `contact@brightkumedzro.com`. Draft text, not legal advice.

New secrets and settings: none (`OWNER_KEY` and `SESSION_SECRET` as before, see above). Needs the existing daily cleanup. Behind a CDN or WAF, add
a rate rule on `POST /api/v` like the other endpoints; the database counters are the backstop.

## Names (`users.name`, `users.name_set_at`)

Accounts have a display name. **What a name may be** (`public/js/doc/name.js`, one validator used by every write path on the server and mirrored in the browser; the server never trusts the browser's check): NFC-normalised, whitespace collapsed, 1 to 50 graphemes and at most 80 code points (260 one-grapheme code points are refused as "long"), at most 6 words, only Unicode letters, combining marks, spaces and `. ' -` (U+2019 and U+02BC become `'`), every word starting with a letter, a `.` only after a word of up to 3 letters (Dr. Jr. St.) or in initials. Refused: digits, `@`, `://`, `www.`, domain-looking words, every default-ignorable or format character (zero width, bidi, joiners, soft hyphen, Hangul fillers U+3164/115F/1160/FFA0, U+034F, U+17B4/17B5), control, private use, unassigned, emoji, more than three combining marks in a row, modifier letters (except the Japanese/Chinese iteration and length marks), the look-alike letters U+A78F and U+01C0-01C3, a name with no visible letter, **mixed scripts** (one script per name; Han, Hiragana, Katakana, Hangul and Bopomofo count as one; Latin with its extension and IPA letters such as Ɛ Ɔ Ŋ is one script), and **reserved words** (whole word after folding case, accents and Cyrillic/Greek look-alikes: decks, support, security, admin, administrator, official, verify, verification, account, team, staff, helpdesk, moderator, noreply, google, resend, vercel; the list is `RESERVED` in name.js, a real surname clash is accepted collateral). Reason: names go into mail we send (the From display name `"<Name> via Decks" <our address>`, the subject and body of invitations, view notices, the passkey notice), so a name cannot carry a link, an address, an invisible padding, a brand or a look-alike of one. The From address is always ours and the name is double-quoted; if the mail provider refuses the sender name (a 4xx naming the from field) `sendMail` retries once with the default sender and logs the fact without the name. Every value is still escaped where printed and `sendMail` rejects control characters.
**How a name is set:** Continue with Google (once, only while `name_set_at` is NULL, only when it validates); the sign-up step for a new account (`nameStep: 'required'` for 30 minutes after the account is made); a one-time card for
older accounts (`'offer'`, "Not now" is remembered per device and account in localStorage); the account menu (any time). `POST /api/auth/name` is same-origin JSON, needs a session, validates first (a typo does not
count) is limited to 30 attempts an hour (valid or not) and 10 saved changes a day per account. Audit `account.renamed` and event `name_set` carry only the source (google, signup, prompt, menu).
**Who sees it:** people who share a deck with you (Share list, presence, the analytics visit list for invited signed-in viewers, with the email beneath), and the people in emails you trigger. Never on public `/d/` pages,
never for anonymous viewers. **No lookup oracle:** an invited person's name is returned by the member list only after they have opened the deck (`deck_members.seen_at`, set once by `markSeen`, called only when the /d/ page is rendered for the signed-in member or the editor loads `GET /api/decks/:id`; images, view tracking, the stream and re-checks never set it), so typing an address into Share
cannot be used to find out whether it has an account or what its name is; pending invites show the email only. Deleting an account deletes the row, so the name goes with it (the audit rows never held it).

## Profile, devices, export and deletion (`lib/accountroutes.js`, `lib/export.js`, `lib/accountdelete.js`)

All routes live under `/api/auth/` and follow the sign-in API's rules: a session is required (401), every POST needs our Origin and a JSON content type (403), each has a per-account counter in `rate_limits`, and **no route takes a user id**: everything is scoped to the signed-in account.

- `GET account` (profile, the new-deck default, whether Google was used, Pro state), `POST prefs` (`{ notifyMode }`, one of the four view-email modes, 60/h; applied by `createDeck()`, which writes the new deck's `deck_settings` row whenever the default is not `links`).
- **Session metadata.** `sessions` gained `device` (`lib/devices.js`: "Chrome on Windows", built from two fixed word lists, so only one of those words can be stored), `country` (`x-vercel-ip-country`, two letters) and `last_seen_at` (written by `currentUser()` at most once per 10 minutes). **Never the IP, never the user agent.** Older sessions are NULL and show as "Unknown device". The list (`GET sessions`) names sessions by the first 24 hex characters of their stored hash (96 bits, useless for anything else; the cookie value is never stored or shown). `POST sessions { id }` signs one OTHER session of the same account out (404 for someone else's, for this one, or for an unknown id: indistinguishable); `{ others: true }` signs out every other one. Both write `auth.session_revoked` (scope `one` / `others`) and make the account's live streams re-check at once.
- **Export** (`POST /api/auth/export`, 3 a day per account, audited as `account.exported`, `Cache-Control: private, no-store`, `Content-Disposition: attachment`). Contents: the account, sessions (label, country, dates), passkey names and dates, the decks the account OWNS with their content (including speaker notes), members, named links (name and state only), settings, viewer analytics as AGGREGATES (counts, countries, device kinds), the decks shared with it (id and role only) and its own security-log entries (time, action, country, device). Never: passkey keys or ids, link ids or tokens, session hashes, cookies, IPs, user agents, the addresses viewers typed at an email gate, viewer keys, other people's names, titles or content. A budget of 3.5 MB of deck content keeps the answer under the function limit; decks that do not fit are listed with `contentOmitted: true`.
- **Delete** (`POST /api/auth/delete { email }`, 10/h): the typed address must equal the account's (400), and the session must be at most 10 minutes old (403 `fresh`: the client runs the normal sign-in again, the same rule as adding a passkey). Order: (1) any pre-accounts public copy and owner index are removed first and this MUST succeed (otherwise a new sign-in with the address would re-import them via `migrateLegacy`): on failure the answer is a retryable 503 and nothing else was touched; (2) audit `account.deletion_started` (awaited, so the trigger anonymises it with the account's other rows), then ONE transaction that first locks the user row (`FOR UPDATE`), so a deck created from another tab meanwhile either is deleted with the rest or fails on the foreign key and cannot make the final delete fail; a failure rolls everything back and the account is whole: the decks (cascading members, update log, snapshots, links, settings, visits, notices), the address's memberships on other people's decks, `deck_updates.user_id` and `visits.viewer_email` set to NULL, unused login codes, passkey challenges, stream slots, and the user row (sessions, passkeys and the Pro list entry cascade; `product_events` and `visits.user_id` become NULL; the `audit_user_gone` trigger rewrites the account's log rows to "deleted user #..." and writes `account.deleted`). Only after the commit, best effort and after the response: the owned decks' private Blob folders (a store that is down changes nothing: folders of decks that no longer exist are deleted by `cleanupImages()` after 24 h, which also covers a deck made during the race), the CDN copies and a live-stream re-check. The cookie and the browser's caches are cleared, and a confirmation email goes to the address (the alarm if it was not them). Decks other people own stay with their owners.
- **Admin.** `ADMIN_EMAILS` alone (no fallback: unset or empty means nobody is an admin) feeds `isAdmin(user)` (`lib/admin.js`); it decides who may use the admin dashboard (below) and that an admin cannot join the Pro list (UI hidden, a direct POST adds nothing). `/api/auth/me` and the analytics answer tell a person whether THEY are an admin.
- **The viewer notice.** `POST /api/v` start answers `why: 'own'` for the owner or an editor of that deck (they need a valid session, so nobody anonymous can ever receive it; an invited viewer is tracked like any viewer); the page then shows a preview of the notice. Every other reason not to record (`bot`, `busy`, `none`, `empty`, `dnt`) is answered exactly as before and stays silent on the page, except that the client itself shows "Your browser asked not to be tracked" when its own Do Not Track / Global Privacy Control flag is set (nothing is sent in that case).

## Admin dashboard (`/admin`, `lib/adminroutes.js`, `lib/admin*.js`)

**Who.** Only an account whose address is in `ADMIN_EMAILS` (`isAdmin`). Everyone else (anonymous, signed in, any method) gets the same plain 404 as any unknown address, for the page and for `/api/admin/*`,
before anything else is read, including when the database is down (a stranger never gets a JSON error): `NOT_FOUND_HTML` in `lib/adminpage.js` has the same body, status and content type as `public/404.html` (a test checks), with the static page's cache header. It cannot match platform-added headers (e.g. `x-vercel-cache`) or response time exactly, so a determined prober might still tell the function from the static page; the real protection is that nothing is served. One function (`api/admin.js`) serves both; `/admin`, `/admin/*` and `/api/admin/*` are
rewrites in `vercel.json`. The dashboard's JS and CSS (`/js/admin/*`, `/css/admin.css`) are ordinary static files with no data in them: protection is the per-request check, not their secrecy.
**How.** For an admin, in order: method (405), CSRF on every write (Origin + JSON, 403), a session created at most 10 minutes ago (401 `{error:'fresh'}`: the page opens the sign-in dialog and retries) on EVERY data request and action,
rate limits (`adm` 1500/h, actions 60/h, CSV exports 10/h). `Cache-Control: no-store`, `X-Robots-Tag: noindex`; the CSP is the site's own (`script-src 'self'`), nothing special. Nothing from the server is put in the page as HTML.
**Audit.** Every data view writes `admin.view` (section), a search or filter `admin.search`, a CSV `admin.export`, every action `admin.action.*`, opening a deck `admin.deck_opened`. `admin.*` is accepted only as kind `admin` and nothing else is.
Details are enums, ids and counts: never an address, name, title or typed text (an access-list address is recorded only as a keyed HMAC).
**Actions.** Sign out everywhere, remove all passkeys, suspend/unsuspend (`users.suspended_at`, reason enum; sessions revoked; `currentUser` ignores suspended accounts; `startSession`/`beginSession` refuse every method, and the refusal is shown only after the address was proved, so it reveals nothing to a stranger),
export a person's data (the ADMIN variant: account details and deck details only, with member counts, no title, slide, note or other person's address; the person's own Profile export is unchanged and is the way to get everything), delete account and data (`lib/accountdelete.js`; typed address; the log row is written first so the trigger anonymises it), the early-access list (`allowed_emails`, consulted by `canSignIn` and `currentUser().owner` besides `ALLOWED_OWNERS`),
Pro list removal, links off, take-down (`decks.taken_down_at`, reason enum: `access()` gives non-owners null and the owner `view`; `viewGrant`, images, visits, shared list and writes all follow; `/d/` shows the neutral page, the owner a banner with the contact address) and restore.
An admin account cannot be suspended or deleted here, and nobody can do either to themselves. Plan actions are not built (Phase 2); `users.plan` ('free'|'pro'|'pitch_pass') and `plan_until` exist, all 'free'.
**Private deck content.** Lists and detail pages never select a title or content. "Open for support" needs a typed reason (10 to 500 characters) and a category; the audit row holds only the category and the reason's length, the text goes to
`admin_access_reasons` (linked by `audit_id`, readable only through admin routes, 24 months). The preview (title, statement lines, images, no speaker notes) is served only while that admin's own 15-minute window is open, and each preview is logged (the log row must be written first: no row, no content; same for every export). The images shown inside an open window are not logged one by one. A plain list view is shown even if its log row fails, and the failure goes to `error_log`.
**Migration.** `lib/db.js` holds only quick DDL for this feature; the fill of `activity_days` from older rows is `lib/backfill.js`: small resumable batches (cursor per source in `backfill_state`), run by the nightly clean-up and the admin "Count" button, never inside the migration lock.
**New tables and retention.** `allowed_emails` (until removed); `activity_days` (person, day, 'seen'/'made'; 24 months; written at most once a day per kind); `admin_access_reasons` (24 months); `email_log` (kind, account id or a keyed hash, status, provider id; never an address of a non-account; 90 days);
`cron_runs` (90 days); `error_log` (route, status, class, 200-character message with addresses and tokens removed, no bodies; 30 days); `rate_limits` gained `bucket` and `lim`; `decks.effects` counts transitions and focus steps per deck, kept by `commitUpdate` and back-filled by the nightly clean-up.
All cleaned in `cleanupAccounts()`. CSV cells that start with = + - @ are defused. Limits: suspension/takedown are database state only, so live editors re-check within their normal 25 s unless the notification arrives.

## Known limits and things to look at

- Updates are validated for structure and size, not for taste: an editor can still rewrite or empty the deck (that is what editing
  is). There is no per-deck version history or restore yet (soft delete only: purged after 7 days by the daily cleanup).
- Equal-looking edits by two editors at once are merged by Yjs; text conflicts are character-level, slide moves are delete+insert.
- The edge cache window above (15 s) for link decks, where the tag purge is unavailable or fails.
- Invitations are by email address; whoever controls that mailbox controls that access. An address that is invited but not yet
  signed in is shown as "Invited".
- `GET /api/decks/:id/updates` returns the whole merged document (including notes) to owners and editors.
- Logout answers `Clear-Site-Data: "cache", "storage"`; Profile, Devices signs other devices out one by one or all at once (`POST /api/auth/logout { everywhere }` remains for a client that wants every session, this one included); a deck that is deleted or whose
  access is removed is deleted from the browser's IndexedDB when sync notices.
- The member list does not say which invited addresses already have an account (no oracle for the owner), and a signed-in stranger on
  a link deck is not told the owner's email.
- Live streams re-check access every ~25 s and on access events, not on every frame: a removed editor's already-open stream can
  still receive presence and updates for at most that long when the notification is lost. Their POSTs are refused at once.
- The stream is bounded per user/address and per instance, but the presence rate is a per-instance token bucket (no database write
  per message): an attacker with several valid streams is limited by the caps above, not by a shared counter.
- Presence shows co-editors' addresses to each other (tooltip). Cursor positions and the field someone is in are visible to everyone
  editing the deck; none of it is stored.
- WebSockets on Vercel Functions are a recent feature: the editor treats the stream as an optional addition and keeps polling when it
  cannot connect.

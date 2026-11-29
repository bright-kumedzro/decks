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
     Co-editors see each other's address in the avatar tooltip (they can already see the member list).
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

## Migration of decks published before accounts

On the owner's first sign-in (`lib/legacy.js`), decks in the old public store move into the account with the same id,
`general_access = 'link_view'`, images re-stored privately under their hash. The public copies are deleted only after the new copy is
complete. If that delete fails, the next run still deletes it (a deck that already exists in the account no longer ends the retry), and
the daily cleanup (`sweepMigrated()`) removes public folders of decks that exist in the account with a matching owner. Until then
`/d/<id>` falls back to the public copy, so no link breaks.

## Known limits and things to look at

- Updates are validated for structure and size, not for taste: an editor can still rewrite or empty the deck (that is what editing
  is). There is no per-deck version history or restore yet (soft delete only: purged after 7 days by the daily cleanup).
- Equal-looking edits by two editors at once are merged by Yjs; text conflicts are character-level, slide moves are delete+insert.
- The edge cache window above (15 s) for link decks, where the tag purge is unavailable or fails.
- Invitations are by email address; whoever controls that mailbox controls that access. An address that is invited but not yet
  signed in is shown as "Invited".
- `GET /api/decks/:id/updates` returns the whole merged document (including notes) to owners and editors.
- Logout answers `Clear-Site-Data: "cache", "storage"`; the avatar menu has "Sign out of all devices"; a deck that is deleted or whose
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

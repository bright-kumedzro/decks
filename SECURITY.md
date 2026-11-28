# Decks: access model and trust boundaries (Phase A)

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
deck) keeps read and edit on the decks they made and nothing else: `access()` answers `edit` for them.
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
   in (`INVITEES_MAY_SIGN_IN`, on unless `0`) but cannot create decks. Both are re-checked on every request, so removing an address
   or its last invite ends its sessions at once.
6. **Rate limits** are fixed-window counters in Postgres (`rate_limits`), shared by all instances, keyed by an HMAC of the subject
   (never a raw IP or email). Sign-in email: 10/hour per address (plus-addressing folded), 3/hour per (IP, address) pair and 20/hour per IP; code attempts 30/hour
   per address and 60/hour per IP; link redemption 60/hour per IP; API 3000/hour per user; the sync poll (GET updates) has its own
   buckets (9,000/hour per user, 30,000/hour per IP) and the client backs off from 2 s to 15 s while idle and pauses when the tab is
   hidden; shares: 60/hour and 100/day per owner, 100/hour overall; image reads 1,500/minute per (deck, IP). **The WAF rate-limit
   rule on `/api/*` and `/d/*` is still required at launch**: these database counters cost a write per request, so they backstop
   abuse but are not a substitute for a limit in front of the functions.
7. **Pages.** CSP `script-src 'self'` everywhere (no inline scripts), the viewer sets its own CSP (no storage origin), HSTS (`includeSubDomains`, no preload),
   COOP, `X-Frame-Options: DENY`. The "You need access" page is identical for a private deck and one that does not exist and carries no
   title or cover. Link-preview images (`og:image`) are only offered for "Anyone with the link" decks.
8. **Speaker notes** are in the document, so only owners and editors receive them (sync endpoints are closed to viewers); the viewer
   JSON drops them (`viewerDeck()` in `lib/deckfmt.js`).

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
- Phase B (WebSockets) will need its own authorisation on the socket and a re-check of access when roles change.

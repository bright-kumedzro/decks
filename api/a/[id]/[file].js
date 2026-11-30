/* GET /api/a/<deckId>/<assetHash>.<ext>: a deck's image, from the PRIVATE Blob store, only for people who may see the deck, and
   only an image the deck's current document names (decks.refs): an image of a deleted slide is no longer served.
   Why a proxy and not signed URLs: the SDK can presign private reads, but a presigned URL is a bearer link (whoever holds it
   keeps access until it expires, so a removed member's copy would keep working, and it would end up in logs, referrers and
   screenshots), every URL is unique (no cache sharing), and the page CSP would have to allow the storage origin. Here access is
   decided on every request against the database, so removing someone takes effect at once, and the images are content-addressed
   (the name is the hash), which makes validation cheap.
   Cost control: the id and the name are validated before anything is touched; any query string is redirected to the clean URL
   (one URL, one cache entry: a cache-busting ?x=1 cannot make every request a cold one); a per-(deck, address) limit in the
   database backstops that (the WAF rate-limit rule on /api/* is still required at launch, see SECURITY.md).
   Caching: restricted decks answer `private, no-store` (a browser keeps nothing it could show after access ends); link_view decks
   answer `public, s-maxage=15` with an ETag, tagged for a CDN purge (a switch back to restricted drops the CDN copies at once). */
import { currentUser } from '../../../lib/auth.js';
import { getDeck, access, ensureRefs, ID } from '../../../lib/decks.js';
import { getPrivate } from '../../../lib/blob.js';
import { ASSET_ID } from '../../../lib/deckfmt.js';
import { limit } from '../../../lib/limits.js';
import { clientIp } from '../../../lib/http.js';
import { cacheTag } from '../../../lib/cdn.js';
import { grantFromCookie } from '../../../lib/links.js';

const FILE = /^([a-f0-9]{32})\.(webp|jpg|png)$/;
export const IMAGE_LIMIT = { max: 1500, windowMs: 60_000 };   // per deck and address, per minute: a deck of 80 slides opened by a room of people behind one address
const gone = (res) => { res.setHeader('Cache-Control', 'private, no-store'); res.status(404).end('not found'); };

export default async function handler(req, res) {
  try {
    const { id, file } = req.query || {};
    const m = FILE.exec(String(file || ''));
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
    if (!ID.test(String(id || '')) || !m || !ASSET_ID.test(m[1])) return gone(res);
    if (Object.keys(req.query).some((k) => k !== 'id' && k !== 'file')) {   // ignore query strings: one URL, one cache entry
      res.setHeader('Location', `/api/a/${id}/${file}`); res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600');
      return res.status(301).end();
    }
    if (!(await limit(`img:${id}:${clientIp(req)}`, IMAGE_LIMIT.max, IMAGE_LIMIT.windowMs))) { res.setHeader('Retry-After', '60'); res.setHeader('Cache-Control', 'no-store'); return res.status(429).end('slow down'); }
    const user = await currentUser(req);
    const deck = await getDeck(id, user);
    // a named link is its own grant: the viewer page set a short cookie naming it, and the link must still be on (checked here, per request)
    const viaLink = deck && !deck.taken_down_at && !access(deck, user) ? await grantFromCookie(req, id) : null;
    const role = access(deck, user) || (viaLink ? 'view' : null);
    if (!role) return gone(res);
    if (!(await ensureRefs(deck)).includes(m[1])) return gone(res);   // not named by the deck any more (or never)
    const open = deck.general_access === 'link_view' && !viaLink;
    if (open) {
      const etag = `"${m[1]}"`;
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=15');
      res.setHeader('Vercel-Cache-Tag', cacheTag(id));
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) return res.status(304).end();
    } else res.setHeader('Cache-Control', 'private, no-store');
    const f = await getPrivate().read(`decks/${id}/a/${file}`);
    if (!f) return gone(res);
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Content-Disposition', 'inline');
    res.status(200).end(f.body);
  } catch (e) {
    console.error('asset error', e?.code || e?.message);
    res.setHeader('Cache-Control', 'no-store'); res.status(503).end('unavailable');
  }
}

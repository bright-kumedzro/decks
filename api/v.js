/* Viewer analytics endpoint (the only one a deck viewer's browser calls; no cookie is needed, none is set except the email gate).
     POST /api/v  { t: 'start', d, k, l? }       a deck rendered: create the visit           -> { track, tok }
                  { t: 'ev', tok, q, s }          a batch of dwell segments                   -> { ok, tok }
                  { t: 'gate', d, l?, email }     the typed address at an email gate          -> { ok } + a signed cookie
                  { t: 'forget', tok }            "Don't track me": delete this browser's data for the deck
     GET  /api/v?u=<signed token>                one-click "stop emailing me about this deck" (from the notification email)
   CSRF: every POST needs our Origin and a JSON content type, the same rule as the rest of the API. The client sends batches with
   fetch(..., { keepalive: true }) on pagehide / visibilitychange; navigator.sendBeacon is not used because it cannot set a JSON
   content type without a CORS preflight, and a text/plain beacon would need a CSRF exception. No exception exists. */
import { json, readBody, sameOrigin, clientIp } from '../lib/http.js';
import { currentUser } from '../lib/auth.js';
import { limit } from '../lib/limits.js';
import { getDeck, ID } from '../lib/decks.js';
import { viewGrant, gateCookie, cleanGateEmail } from '../lib/links.js';
import { startVisit, addEvents, forgetVisitor, unsubscribe } from '../lib/viewlog.js';
import { authPage } from '../lib/pages.js';
import { audit } from '../lib/audit.js';
import { logError } from '../lib/errlog.js';

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const u = req.query?.u;
      if (typeof u !== 'string') return json(res, 404, { error: 'not found' });
      if (!(await limit('unsub:' + clientIp(req), 60, 3600_000))) return authPage(res, 429, { title: 'Slow down', message: 'Too many requests. Try again in a minute.' });
      const r = await unsubscribe(u);
      if (!r) return authPage(res, 400, { title: 'This link does not work', message: 'It may be too old, or the deck was deleted.', actions: [{ href: '/', label: 'Open Decks', primary: true }] });
      return authPage(res, 200, { title: 'No more emails for this deck', message: `You will not get an email when someone opens “${r.title}”. You can turn it back on in the Share dialog, under “Emails about views”.`, actions: [{ href: '/', label: 'Open Decks', primary: true }], art: 'not-found' });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method' });
    if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
    const b = readBody(req, 4000);
    if (!b) return json(res, 400, { error: 'bad request' });
    let r;
    if (b.t === 'start') r = await startVisit(req, await currentUser(req), b);
    else if (b.t === 'ev') r = await addEvents(req, b);
    else if (b.t === 'forget') { r = await forgetVisitor(req, b); if (r.deleted) audit(req, { action: 'viewer.opted_out', targetKind: 'deck', targetId: r.deck, deckId: r.deck, kind: 'viewer' }); }
    else if (b.t === 'gate') r = await gate(req, b);
    else return json(res, 400, { error: 'bad request' });
    if (r.cookie) res.setHeader('Set-Cookie', r.cookie);
    return json(res, r.status, r.body);
  } catch (e) {
    if (e?.status) return json(res, e.status, { error: e.message });
    console.error('view error', e?.code || e?.message || 'unknown');
    logError('viewer-api', 503, e);
    return json(res, 503, { error: 'unavailable' });
  }
}

/* An email gate asks for an address; it does not verify it. The cookie remembers what was typed for this deck and this link, so
   the page can render the deck, and the visit records it as "entered email". */
async function gate(req, b) {
  if (typeof b.d !== 'string' || !ID.test(b.d)) return { status: 400, body: { error: 'bad request' } };
  const email = cleanGateEmail(b.email);
  if (!email) return { status: 400, body: { error: 'Enter a valid email address.' } };
  if (!(await limit('gate:' + clientIp(req), 120, 3600_000))) return { status: 429, body: { error: 'slow down' } };
  const deck = await getDeck(b.d, await currentUser(req));
  if (!deck) return { status: 404, body: { error: 'not found' } };
  const g = await viewGrant(deck, await currentUser(req), typeof b.l === 'string' ? b.l : '', req);
  if (!g.role || !g.ask) return { status: 404, body: { error: 'not found' } };
  return { status: 200, body: { ok: true }, cookie: gateCookie(deck.id, g.link?.id, email) };
}

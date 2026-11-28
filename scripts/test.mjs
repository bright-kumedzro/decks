// API and security tests (no browser): node scripts/test.mjs
// Runs the dev server in-process with an in-memory Blob stand-in and a mocked mailer.
import { readFileSync, existsSync } from 'node:fs';
import { startDev } from './dev.mjs';
import { sniffImage } from '../lib/deckfmt.js';
import { cleanDeck, cleanUrl } from '../public/js/player/schema.js';
import { __readState, __readCmd } from '../public/js/player/sync.js';
import { __resetRate, ownerId, secret } from '../lib/http.js';
import { __setMailer } from '../lib/mail.js';
import { allowed, limitKey } from '../lib/auth.js';
import { cleanupOrphans } from '../lib/cleanup.js';
import { PACKS } from '../public/js/player/fx.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (f, ms = 3000) => { for (const t0 = Date.now(); Date.now() - t0 < ms && !f(); ) await sleep(20); return f(); };
const PORT = 3112, URL0 = `http://localhost:${PORT}`;
const dev = await startDev({ port: PORT, quiet: true, env: { ALLOWED_OWNERS: 'a@example.com,b@example.com' } });
const J = { 'Content-Type': 'application/json', Origin: URL0 };
const env = async (vars, fn) => {   // run fn with some environment variables changed, then put them back
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
};

/* ---- image builders: real (tiny) PNG, JPEG and WebP structures, and hostile variants ---- */
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const be16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const chunk = (type, data) => Buffer.concat([u32(data.length), Buffer.from(type), data, Buffer.alloc(4)]);
const PNG = (w = 10, h = 10, tail = Buffer.alloc(0)) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.concat([u32(w), u32(h), Buffer.from([8, 2, 0, 0, 0])])), chunk('IDAT', Buffer.alloc(8)), chunk('IEND', Buffer.alloc(0)), tail]);
const JPG = (w = 10, h = 10, { eoi = true, tail = Buffer.alloc(0) } = {}) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xe0]), be16(16), Buffer.alloc(14), Buffer.from([0xff, 0xc0]), be16(11), Buffer.from([8]), be16(h), be16(w), Buffer.from([1, 1, 0x11, 0]), Buffer.from([0xff, 0xda]), be16(8), Buffer.from([1, 1, 0, 0, 0x3f, 0]), Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]), ...(eoi ? [Buffer.from([0xff, 0xd9])] : []), tail]);
const WEBP = (w = 10, h = 10, { extra = 0, tail = Buffer.alloc(0), riff = null, fourcc = 'VP8L' } = {}) => {
  const v = Buffer.alloc(5); v[0] = 0x2f; v.writeUInt32LE(((w - 1) | ((h - 1) << 14)) >>> 0, 1);
  const parts = [Buffer.from(fourcc), le32(5), v, Buffer.alloc(1)];   // 5 bytes + 1 pad
  if (extra) parts.push(Buffer.from('EXIF'), le32(extra), Buffer.alloc(extra + (extra & 1)));
  const body = Buffer.concat([Buffer.from('WEBP'), ...parts]);
  return Buffer.concat([Buffer.from('RIFF'), le32(riff ?? body.length), body, tail]);
};

async function login(email) {
  const n = dev.mails.length;
  await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email }) });
  await waitFor(() => dev.mails.length > n);
  const token = dev.mails[n].text.match(/token=([\w.-]+)/)[1];
  const r = await fetch(`${URL0}/api/auth/verify`, { method: 'POST', headers: J, body: JSON.stringify({ token }) });
  return { cookie: r.headers.get('set-cookie').split(';')[0], setCookie: r.headers.get('set-cookie'), status: r.status };
}
const call = (who, method, path, body, type) => fetch(URL0 + path, {
  method, headers: { Origin: URL0, ...(who ? { Cookie: who.cookie } : {}), 'Content-Type': type || 'application/json' },
  body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
});
const req = (email) => fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email }) });

try {
  console.log('hostile URLs');
  for (const u of ['javascript:alert(1)', ' javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'intent://x#Intent;end', 'vbscript:x', 'ftp://x.com', '//evil.com', 'blob:http://x/1', 'https://ok.com/a b'])
    ok(cleanUrl(u) === null, `dropped: ${u}`);
  ok(cleanUrl('https://example.com/a?b=1') && cleanUrl('http://example.com') && cleanUrl('mailto:hi@example.com'), 'http, https and mailto kept');
  const local = { id: 'abc', title: 't', slides: [{ id: 's1', type: 'image', asset: 'a1', hotspots: [{ x: .1, y: .1, w: .2, h: .2, url: 'javascript:alert(1)' }, { x: .1, y: .1, w: .2, h: .2, url: 'https://ok.com' }, { x: 5, y: -3, w: 99, h: 'x', url: 'https://clamped.com' }] }], assets: { a1: { w: 100, h: 100 } } };
  const c = cleanDeck(local, { local: true });
  ok(c.slides[0].hotspots.length === 2 && c.slides[0].hotspots.every((h) => /^https:/.test(h.url)), 'hostile hotspot dropped by the client validator');
  ok(c.slides[0].hotspots[1].x <= 1 && c.slides[0].hotspots[1].w <= 1 && c.slides[0].hotspots[1].y >= 0, 'rect numbers clamped to 0..1');

  console.log('malformed deck JSON');
  const bad = (d, o) => { try { cleanDeck(d, o); return false; } catch (e) { return e.status === 400; } };
  ok(bad(null) && bad('x') && bad([]) && bad({}) && bad({ slides: 'no' }), 'non-objects and missing slides rejected');
  ok(bad({ slides: [] }), 'empty published deck rejected');
  ok(bad({ slides: Array.from({ length: 81 }, (_, i) => ({ id: 's' + i, type: 'statement' })) }), '81 slides rejected');
  ok(bad({ slides: [{ id: 's', type: 'image', asset: 'nope' }], assets: {} }), 'image slide without a known asset rejected');
  ok(bad({ slides: [null] }), 'null slide rejected');
  const prefix = 'http://localhost:3112/__blob/decks/AAAAAAAAAAAAAAAA/a/';
  ok(bad({ slides: [{ id: 's', type: 'image', asset: 'a1' }], assets: { a1: { url: 'https://evil.com/x.png', w: 1, h: 1 } } }, { assetUrl: (u) => u.startsWith(prefix) }), 'asset from a foreign host rejected');
  const st = cleanDeck({ title: '<img src=x onerror=1>', theme: { bg: 'red; background:url(x)', font: 'Comic' }, slides: [{ id: 's', type: 'statement', lines: ['<b>x</b>', 'y'], transition: { effect: 'rm -rf', duration: 1e9 } }] });
  ok(st.theme.bg === '#0c0c0c' && st.theme.font === 'Plus Jakarta Sans', 'bad colours and fonts replaced by defaults');
  ok(st.slides[0].transition.effect === 'fade' && st.slides[0].transition.duration === 4000, 'unknown effect and huge duration normalised');
  ok(__readState({ t: 'state', deck: 'k', i: 1, s: 0, n: 5, max: 2, blank: false }, 'k') && !__readState({ t: 'state', deck: 'other', i: 1, s: 0, n: 5, max: 2, blank: false }, 'k') && !__readState({ t: 'state', deck: 'k', i: '<img>', s: 0, n: 5, max: 2, blank: false }, 'k'), 'presenter state messages validated (shape, deck id, numbers)');
  ok(__readCmd({ t: 'cmd', deck: 'k', name: 'next' }, 'k') && !__readCmd({ t: 'cmd', deck: 'k', name: 'eval' }, 'k') && !__readCmd({ t: 'cmd', deck: 'x', name: 'next' }, 'k') && !__readCmd({ t: 'cmd', deck: 'k', name: 'goto', arg: -1 }, 'k'), 'presenter commands limited to a fixed list');

  console.log('L3 image sniffing: real structure, no polyglots');
  ok(sniffImage(WEBP())?.ext === 'webp' && sniffImage(JPG())?.ext === 'jpg' && sniffImage(PNG())?.ext === 'png', 'valid webp, jpeg and png accepted');
  ok(sniffImage(WEBP(3840, 2160))?.w === 3840 && sniffImage(PNG(4096, 4096))?.h === 4096 && sniffImage(JPG(1920, 1080))?.w === 1920, 'dimensions read from the headers');
  ok(sniffImage(Buffer.from('<svg onload=alert(1)>')) === null && sniffImage(Buffer.from('%PDF-1.7')) === null, 'SVG and PDF are not images');
  ok(sniffImage(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('<html><script>alert(1)</script></html>')])) === null, 'PNG header + HTML refused');
  ok(sniffImage(PNG(10, 10, Buffer.from('<script>alert(1)</script>'))) === null, 'PNG with data after IEND refused');
  ok(sniffImage(PNG().subarray(0, PNG().length - 12)) === null && sniffImage(PNG().subarray(0, 30)) === null, 'truncated PNG (no IEND) refused');
  ok(sniffImage(PNG(5000, 5000)) === null && sniffImage(PNG(0, 10)) === null, 'PNG over 4096 px or empty refused');
  ok(sniffImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('<html><script>1</script></html>')])) === null, 'JPEG magic + HTML refused');
  ok(sniffImage(JPG(10, 10, { tail: Buffer.from('<script>alert(1)</script>') })) === null, 'JPEG with data after EOI refused');
  ok(sniffImage(JPG(10, 10, { tail: Buffer.from([0xff, 0xd9]) })) === null, 'JPEG followed by another EOI refused');
  ok(sniffImage(JPG(10, 10, { eoi: false })) === null, 'truncated JPEG (no EOI) refused');
  ok(sniffImage(JPG(9000, 10)) === null, 'JPEG over 4096 px refused');
  ok(sniffImage(WEBP(10, 10, { riff: 9999 })) === null && sniffImage(WEBP(10, 10, { riff: 4 })) === null, 'WebP with a wrong RIFF size refused');
  ok(sniffImage(WEBP(10, 10, { tail: Buffer.from('<script>alert(1)</script>') })) === null, 'WebP with trailing data refused');
  ok(sniffImage(WEBP(10, 10, { fourcc: 'JUNK' })) === null, 'WebP without a VP8/VP8L/VP8X chunk refused');
  ok(sniffImage(WEBP(4097, 10)) === null, 'WebP over 4096 px refused');
  ok(sniffImage(Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(64)])) === null, 'the old fake-WebP header no longer passes');

  console.log('H1 sign-up fails closed');
  ok(!allowed('x@example.com') && allowed('A@Example.com'), 'allow list is exact and case-insensitive');
  await env({ ALLOWED_OWNERS: '' }, async () => {
    ok(!allowed('x@example.com'), 'empty ALLOWED_OWNERS allows nobody');
    const n = dev.mails.length, r = await req('anyone@example.com');
    ok(r.status === 503 && dev.mails.length === n, 'sign-in request refused and no mail sent when the allow list is empty');
    ok((await (await fetch(`${URL0}/api/auth/me`)).json()).configured === false, '/me reports not configured');
  });
  await env({ ALLOWED_OWNERS: undefined }, async () => { ok(!allowed('x@example.com') && (await req('anyone@example.com')).status === 503, 'unset ALLOWED_OWNERS allows nobody'); });
  await env({ ALLOWED_OWNERS: '', SIGNUP: 'open' }, async () => {
    ok(allowed('x@example.com'), 'SIGNUP=open opens sign-up on purpose');
    const n = dev.mails.length; await req('anyone@example.com'); ok(await waitFor(() => dev.mails.length > n), 'SIGNUP=open: a link is sent');
  });
  await env({ ALLOWED_OWNERS: '', SIGNUP: 'yes' }, async () => ok(!allowed('x@example.com'), 'only SIGNUP=open counts'));
  __resetRate();
  ok(limitKey('Bob+one@Example.com') === 'bob@example.com' && limitKey('bob@example.com') === 'bob@example.com', 'rate key: lowercased, +tag stripped');
  { const codes = []; for (let i = 1; i <= 7; i++) codes.push((await req(`Spam+${i}@example.org`)).status);
    ok(codes.slice(0, 5).every((x) => x === 200) && codes[5] === 429, `+tag variants share one per-email limit (${codes.join(',')})`); }
  __resetRate();
  { const n = dev.mails.length, a = await login('  A@EXAMPLE.com '); ok(a.status === 200 && dev.mails[n].to === 'a@example.com', 'mixed-case, padded email is normalised before the allow list'); }

  console.log('L6 config detail never reaches the client');
  await env({ ALLOWED_OWNERS: '', SESSION_SECRET: 'short' }, async () => {
    const me = await fetch(`${URL0}/api/auth/me`), body = await me.text(), r = await req('a@example.com'), rb = await r.text();
    ok(JSON.parse(body).configured === false && !('missing' in JSON.parse(body)) && !/SESSION_SECRET|ALLOWED_OWNERS|BLOB|RESEND/.test(body), '/me: only configured:false');
    ok(r.status === 503 && JSON.parse(rb).configured === false && !/SESSION_SECRET|ALLOWED_OWNERS|BLOB|RESEND/.test(rb), '/request: only configured:false');
  });
  await env({ SESSION_SECRET: 'x'.repeat(31) }, async () => { let threw = false; try { secret(); } catch { threw = true; } ok(threw && (await (await fetch(`${URL0}/api/auth/me`)).json()).configured === false, 'SESSION_SECRET under 32 characters is refused'); });

  console.log('auth + ownership');
  const A = await login('a@example.com'), B = await login('b@example.com');
  ok(A.status === 200 && B.status === 200, 'both owners can sign in');
  ok(/^__Host-decks_session=/.test(A.setCookie) && /; Secure/.test(A.setCookie) && /; Path=\//.test(A.setCookie) && !/Domain=/i.test(A.setCookie) && /HttpOnly/.test(A.setCookie), 'L1: cookie is __Host-decks_session, Secure, Path=/, no Domain');
  { const p = JSON.parse(Buffer.from(A.cookie.split('=')[1].split('.')[0], 'base64url').toString()); ok(typeof p.iat === 'number' && p.exp > p.iat && p.e === 'a@example.com', 'M2: session carries iat'); }
  ok((await call(null, 'POST', '/api/decks', {})).status === 401, 'creating a deck needs sign-in');
  ok((await fetch(`${URL0}/api/decks`, { method: 'POST', headers: { Cookie: A.cookie, 'Content-Type': 'application/json' }, body: '{}' })).status === 403, 'missing Origin refused (CSRF)');
  ok((await fetch(`${URL0}/api/decks`, { method: 'POST', headers: { Cookie: A.cookie, 'Content-Type': 'text/plain', Origin: URL0 }, body: '{}' })).status === 403, 'non-JSON content type refused');
  ok((await fetch(`${URL0}/api/decks`, { method: 'POST', headers: { Cookie: A.cookie, 'Content-Type': 'application/json', Origin: 'https://evil.com' }, body: '{}' })).status === 403, 'cross-site Origin refused');
  ok((await call({ cookie: A.cookie.replace(/\.[^.]+$/, '.AAAA') }, 'POST', '/api/decks', {})).status === 401, 'forged session cookie refused');
  const created = await (await call(A, 'POST', '/api/decks', {})).json(), id = created.id;
  ok(/^[A-Za-z0-9_-]{16}$/.test(id) && created.url.endsWith('/d/' + id), `random 16-char deck id (${id})`);
  const asset = (who, name, body, type = 'application/octet-stream') => call(who, 'PUT', `/api/decks/${id}/asset/${name}`, body, type);
  { const r = await asset(A, 'pg1', WEBP()); ok(r.status === 200, 'owner can upload an image ' + r.status + (r.status === 200 ? '' : await r.text())); }
  ok((await asset(A, 'big1', WEBP(10, 10, { extra: 5 * 1024 * 1024 }))).status === 413, 'oversized upload (5 MB) refused');
  ok((await asset(A, 'txt1', Buffer.from('<script>alert(1)</script>'))).status === 415, 'HTML upload refused');
  ok((await asset(A, 'svg1', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'))).status === 415, 'SVG upload refused');
  ok((await asset(A, 'pdf1', Buffer.from('%PDF-1.4 hi'))).status === 415, 'PDF upload refused');
  ok((await asset(A, 'png1', PNG())).status === 200, 'real PNG accepted');
  ok((await asset(A, 'png2', Buffer.from('89504e470d0a1a0a0000', 'hex'))).status === 415, 'bare PNG magic refused');
  ok((await asset(A, 'poly1', PNG(10, 10, Buffer.from('<script>alert(1)</script>')))).status === 415 && (await asset(A, 'poly2', WEBP(10, 10, { riff: 9999 }))).status === 415, 'polyglot uploads refused over the API');
  ok((await asset(A, 'huge1', PNG(5000, 5000))).status === 415, 'image over 4096 px refused over the API');
  await asset(A, 'bad%2F..%2Fx', WEBP()); await asset(A, '..', WEBP()); await asset(A, 'A.B', WEBP());
  const keyShape = /^(auth\/(used|revoked)\/[\w-]+|owners\/[\w-]{32}\/[\w-]{16}|decks\/[\w-]{16}\/(meta\.json|deck\.json|a\/[a-z0-9]+\.(webp|jpg|png)))$/;
  ok([...dev.store.files.keys()].every((k) => keyShape.test(k)), 'path tricks in the asset name cannot escape the deck folder (names are server-made)');
  ok((await asset(A, 'webp1', WEBP(), 'image/webp')).status === 403, 'wrong content type for assets refused');
  ok([...dev.store.files.keys()].every((k) => !k.includes('..')), 'blob names are server-made');

  console.log('L5 one asset id, one file');
  await asset(A, 'dup1', WEBP()); await asset(A, 'dup1', PNG()); await asset(A, 'dup1', JPG());
  { const k = [...dev.store.files.keys()].filter((f) => f.startsWith(`decks/${id}/a/dup1.`)); ok(k.length === 1 && k[0].endsWith('.jpg'), `re-uploading an id with other extensions leaves one file (${k.join(',')})`); }

  const deck = { title: '"><script>alert(1)</script>', slides: [{ id: 's1', type: 'image', asset: 'pg1', notes: 'SECRET NOTE', hotspots: [{ x: 0, y: 0, w: .5, h: .5, url: 'javascript:alert(1)' }, { x: 0, y: 0, w: .5, h: .5, url: 'https://ok.com' }] }], assets: { pg1: { url: dev.store.base + `decks/${id}/a/pg1.webp`, w: 10, h: 10 } } };
  ok((await asset(B, 'pg2', WEBP())).status === 404, 'other owner cannot upload to my deck');
  ok((await call(B, 'PUT', `/api/decks/${id}`, { deck })).status === 404, 'other owner cannot publish over my deck');
  ok((await call(B, 'DELETE', `/api/decks/${id}`)).status === 404, 'other owner cannot delete my deck');
  ok((await call(null, 'DELETE', `/api/decks/${id}`)).status === 401, 'signed-out delete refused');
  ok((await call(A, 'PUT', `/api/decks/${id}`, { deck: { ...deck, assets: { pg1: { url: 'https://evil.com/x.webp', w: 1, h: 1 } } } })).status === 400, 'publish with an image outside the deck folder refused');
  ok((await call(A, 'PUT', `/api/decks/${id}`, { deck: { slides: 'x' } })).status === 400, 'malformed deck refused by the server');
  ok((await call(A, 'PUT', `/api/decks/${id}`, { deck })).status === 200, 'owner publishes');
  const stored = JSON.parse(dev.store.files.get(`decks/${id}/deck.json`).body.toString());
  ok(stored.slides[0].hotspots.length === 1 && stored.slides[0].hotspots[0].url === 'https://ok.com/' && !('notes' in stored.slides[0]), 'stored deck: hostile hotspot dropped, notes removed');
  ok(!JSON.stringify([...dev.store.files.values()].filter((f) => f.contentType === 'application/json').map((f) => f.body.toString())).includes('a@example.com'), 'owner email not stored');
  ok(![...dev.store.files.keys()].some((k) => /a@example|b@example/.test(k)), 'owner email not in any blob path');

  console.log('M4 viewer');
  const reads = []; const origRead = dev.store.read.bind(dev.store); dev.store.read = (p, o) => { reads.push([p, o]); return origRead(p, o); };
  const page = await fetch(`${URL0}/d/${id}`), html = await page.text(), vcsp = page.headers.get('content-security-policy') || '';
  ok(!html.includes('<script>alert(1)') && html.includes('&lt;script&gt;alert(1)'), 'title is HTML-escaped in the page and og tags');
  ok(!html.includes('SECRET NOTE'), 'notes never reach the viewer');
  ok(/frame-ancestors 'none'/.test(vcsp) && !/script-src[^;]*unsafe-inline/.test(vcsp), 'viewer CSP: no inline scripts, no framing');
  ok(/script-src 'self';/.test(vcsp) && !/jsdelivr/.test(vcsp) && !/\*\.public\.blob/.test(vcsp) && /connect-src 'self';/.test(vcsp) && /img-src 'self' data: blob: http:\/\/localhost:3112/.test(vcsp), 'viewer CSP: scripts from self only, no CDN, no blob wildcard, img-src is the project store origin');
  ok(reads.some(([p, o]) => p === `decks/${id}/deck.json` && !o?.fresh), 'viewer reads deck.json through the CDN-cacheable path (no fresh/no-store)');
  ok(/s-maxage=30/.test(page.headers.get('cache-control')) && !/stale-while-revalidate/.test(page.headers.get('cache-control')), 'L8: viewer cache is s-maxage=30, no stale-while-revalidate');
  reads.length = 0;
  for (const q of ['?x=1', '?v=' + Date.now(), '?format=json']) { const r = await fetch(`${URL0}/d/${id}${q}`, { redirect: 'manual' }); ok(r.status === 301 && r.headers.get('location') === `/d/${id}`, `/d/<id>${q.slice(0, 12)} redirects to the bare URL`); }
  ok(reads.length === 0, 'redirected requests never touch Blob');
  const nf = await fetch(`${URL0}/d/AAAAAAAAAAAAAAAA`);
  ok(nf.status === 404 && /s-maxage=60/.test(nf.headers.get('cache-control')), '404s are cached for 60 s');
  reads.length = 0;
  ok((await fetch(`${URL0}/d/short`)).status === 404 && (await fetch(`${URL0}/d/${'A'.repeat(17)}`)).status === 404 && (await fetch(`${URL0}/d/..%2Fx`)).status === 404 && reads.length === 0, 'bad ids give 404 without touching Blob');
  __resetRate();
  { let limited = 0; for (let i = 0; i < 130; i++) if ((await fetch(`${URL0}/d/${id}`)).status === 429) limited++; ok(limited > 0, `per-IP viewer limit kicks in (${limited} of 130 refused)`); }
  __resetRate();
  dev.store.read = origRead;
  ok(/Storyset/.test(await (await fetch(`${URL0}/d/AAAAAAAAAAAAAAAA`)).text()), 'not-found page keeps the Storyset credit (it shows an illustration)');

  console.log('M1 / L7 headers and self-hosting');
  const rules = JSON.parse(readFileSync('vercel.json', 'utf8')).headers;
  const hdrs = (p) => { const h = {}; for (const r of rules) if (new RegExp('^' + r.source + '$').test(p)) for (const x of r.headers) h[x.key.toLowerCase()] = x.value; return h; };
  for (const p of ['/', '/signin', '/presenter', '/d/AAAAAAAAAAAAAAAA', '/api/decks', '/api/auth/me', '/js/viewer.js']) {
    const h = hdrs(p);
    ok(h['x-content-type-options'] === 'nosniff' && /strict-origin/.test(h['referrer-policy']) && /camera=\(\)/.test(h['permissions-policy']) && /geolocation=\(\)/.test(h['permissions-policy']) && h['strict-transport-security'] === 'max-age=63072000' && h['cross-origin-opener-policy'] === 'same-origin', `vercel.json: security headers apply to ${p}`);
  }
  ok(!hdrs('/d/AAAAAAAAAAAAAAAA')['content-security-policy'] && !!hdrs('/')['content-security-policy'], 'CSP: static pages from vercel.json, /d/ from the function (its own, store-specific)');
  const edCsp = hdrs('/')['content-security-policy'];
  ok(/script-src 'self' 'wasm-unsafe-eval';/.test(edCsp) && !/jsdelivr/.test(edCsp) && !/\*\.public\.blob/.test(edCsp) && /worker-src 'self';/.test(edCsp) && /frame-ancestors 'none'/.test(edCsp) && /img-src 'self' data: blob:;/.test(edCsp) && /connect-src 'self' blob:;/.test(edCsp), 'editor CSP: strict scripts, no CDN, worker from self (no blob:), no blob-store wildcard');
  const live = await fetch(URL0 + '/');
  ok(live.headers.get('content-security-policy') === edCsp && live.headers.get('strict-transport-security') === 'max-age=63072000', 'the dev server serves those headers (same rules as Vercel)');
  const lp = await fetch(`${URL0}/d/${id}`);
  ok(lp.headers.get('cross-origin-opener-policy') === 'same-origin' && lp.headers.get('x-content-type-options') === 'nosniff' && /fullscreen=\(self\)/.test(lp.headers.get('permissions-policy')), 'viewer page gets the security headers too');
  ok((await fetch(URL0 + '/api/auth/me')).headers.get('referrer-policy') === 'strict-origin-when-cross-origin', 'API responses get them as well');
  const sources = ['public/js/editor/pdf.js', 'public/js/player/fx.js', 'public/js/editor/app.js', 'public/js/viewer.js', 'api/d.js', 'vercel.json', 'public/index.html', 'public/presenter.html'];
  ok(sources.every((f) => !/jsdelivr|unpkg|cdnjs/.test(readFileSync(f, 'utf8'))), 'no CDN host appears in the app, the viewer or any CSP');
  { let all = true; const files = ['pdfjs/pdf.min.mjs', 'pdfjs/pdf.worker.min.mjs', 'pdfjs/wasm/openjpeg.wasm', 'pdfjs/LICENSE', 'reveal/LICENSE', ...Object.entries(PACKS).flatMap(([p, n]) => n.map((e) => `reveal/js/entry/${p}/${e}.js`))];
    for (const f of files) { const r = await fetch(`${URL0}/vendor/${f}`); if (!r.ok) { all = false; console.log('  missing', f); } await r.arrayBuffer(); }
    ok(all && existsSync('public/vendor/pdfjs/pdf.min.mjs'), `pdf.js and all ${Object.values(PACKS).flat().length} Reveal effects are vendored and served from this origin`); }
  { const w = await fetch(`${URL0}/vendor/pdfjs/wasm/openjpeg.wasm`); ok(w.headers.get('content-type') === 'application/wasm', 'wasm served with the right type'); await w.arrayBuffer(); }
  ok(JSON.parse(readFileSync('vercel.json', 'utf8')).schedules.cleanup.path === '/api/cleanup', 'daily cleanup schedule declared');

  console.log('themes');
  { const pages = { editor: '/', presenter: '/presenter', signin: '/signin', viewer: '/d/' + id, notfound: '/d/AAAAAAAAAAAAAAAA' };
    for (const [name, p] of Object.entries(pages)) {
      const h = await (await fetch(URL0 + p)).text(), headEnd = h.indexOf('</head>'), head = h.slice(0, headEnd > 0 ? headEnd : 3000);
      const inline = (h.match(/<script[^>]*>/g) || []).filter((t) => !t.includes(' src=') && !t.includes('application/json'));
      ok(head.includes('<script src="/theme.js"></script>') && head.includes('href="/css/theme.css"') && inline.length === 0, `${name}: theme.js loaded synchronously in <head>, no inline script`);
    }
    const tj = await fetch(URL0 + '/theme.js'); ok(tj.ok && /localStorage/.test(await tj.text()), '/theme.js is served');
    const { execFileSync } = await import('node:child_process');
    let c = ''; try { c = execFileSync('node', ['scripts/contrast.mjs']).toString(); } catch (e) { c = String(e.stdout); }
    ok(/All pairs pass/.test(c), 'WCAG AA contrast holds for every token pair in light and dark'); }

  console.log('M3 owner index, listing, unpublish');
  ok([...dev.store.files.keys()].some((k) => /^owners\/[\w-]{32}\/[\w-]{16}$/.test(k) && k.endsWith('/' + id)), 'owner index entry written');
  { const la = await (await call(A, 'GET', '/api/decks')).json(), lb = await (await call(B, 'GET', '/api/decks')).json();
    ok(la.decks.length === 1 && la.decks[0].id === id && la.decks[0].published === true && la.decks[0].url.endsWith('/d/' + id) && la.decks[0].title.includes('script') && la.decks[0].updated > 0, 'GET /api/decks lists my deck (id, title, updated, url)');
    ok(lb.decks.length === 0, 'another owner does not see it'); }
  ok((await call(null, 'GET', '/api/decks')).status === 401, 'listing needs sign-in');
  { const r = await (await call(A, 'POST', '/api/decks', {})).json();   // created, never published (a failed upload)
    const l = await (await call(A, 'GET', '/api/decks')).json(); ok(l.decks.length === 2 && l.decks.find((d) => d.id === r.id)?.published === false, 'an unfinished deck is listed as such, so it can be unpublished');
    ok((await call(A, 'DELETE', `/api/decks/${r.id}`)).status === 200 && ![...dev.store.files.keys()].some((k) => k.includes(r.id)), 'unpublishing needs only the id (no local copy) and removes folder and index entry'); }

  console.log('M3 cleanup');
  { const mk = async (who) => (await (await call(who, 'POST', '/api/decks', {})).json()).id;
    const stale = await mk(A), fresh = await mk(A), pubd = id;
    await call(A, 'PUT', `/api/decks/${stale}/asset/zzz1`, WEBP(), 'application/octet-stream');
    const old = Date.now() - 25 * 3600_000;
    for (const [k, f] of dev.store.files) if (k.includes(stale) || k.includes(pubd) || k.startsWith('auth/used/')) f.at = old;   // a published deck is never touched, however old
    const r = await cleanupOrphans(dev.store);
    const keys = [...dev.store.files.keys()];
    ok(!keys.some((k) => k.includes(stale)), 'an unpublished deck older than 24 h is deleted (folder and index entry)');
    ok(keys.some((k) => k.includes(fresh)) && keys.some((k) => k.includes(`decks/${pubd}/deck.json`)), 'a fresh unpublished deck and any published deck are kept');
    ok(!keys.some((k) => k.startsWith('auth/used/')) && r.decks === 1, `old sign-in markers are swept (${JSON.stringify(r)})`);
    await call(A, 'DELETE', `/api/decks/${fresh}`);
    await env({ CRON_SECRET: undefined }, async () => ok((await fetch(URL0 + '/api/cleanup')).status === 503, 'cleanup endpoint refuses when CRON_SECRET is unset'));
    await env({ CRON_SECRET: 'cron-secret-0123456789' }, async () => {
      ok((await fetch(URL0 + '/api/cleanup')).status === 401 && (await fetch(URL0 + '/api/cleanup', { headers: { Authorization: 'Bearer nope' } })).status === 401, 'cleanup endpoint refuses a missing or wrong secret');
      ok((await fetch(URL0 + '/api/cleanup', { headers: { Authorization: 'Bearer cron-secret-0123456789' } })).status === 200, 'cleanup endpoint runs with the right secret');
    }); }

  console.log('M2 logout, rotation, owner key');
  { const S = await login('a@example.com');
    ok((await call(S, 'GET', '/api/decks')).status === 200, 'session works');
    ok((await (await call(S, 'GET', '/api/auth/me')).json()).email === 'a@example.com', '/me shows the email');
    const lo = await call(S, 'POST', '/api/auth/logout', {});
    ok(lo.status === 200 && /Max-Age=0/.test(lo.headers.get('set-cookie')), 'logout clears the cookie');
    ok((await call(S, 'GET', '/api/decks')).status === 401 && (await call(S, 'POST', '/api/decks', {})).status === 401, 'the old cookie is dead server-side after logout');
    ok((await (await call(S, 'GET', '/api/auth/me')).json()).email === null, '/me no longer shows the old session');
    ok([...dev.store.files.keys()].some((k) => /^auth\/revoked\/[\w-]{32}$/.test(k)), 'a "valid after" marker is stored under an unguessable per-owner path');
    ok((await call(A, 'GET', '/api/decks')).status === 401, 'every older session of that owner is revoked too');
    await sleep(5); const S2 = await login('a@example.com'); ok((await call(S2, 'GET', '/api/decks')).status === 200, 'signing in again works');
    ok((await call(B, 'GET', '/api/decks')).status === 200, 'other owners are not affected');
    Object.assign(A, S2); }
  { const S = await login('a@example.com'); const old = process.env.SESSION_SECRET;
    await env({ SESSION_SECRET: 'rotated-secret-rotated-secret-0123456789' }, async () => {
      ok((await call(S, 'GET', '/api/decks')).status === 401, 'after rotating SESSION_SECRET old sessions stop working...');
      await env({ SESSION_SECRET_PREVIOUS: old }, async () => ok((await call(S, 'GET', '/api/decks')).status === 200, '...unless SESSION_SECRET_PREVIOUS lets them verify during the rotation'));
      await env({ SESSION_SECRET_PREVIOUS: 'short' }, async () => ok((await call(S, 'GET', '/api/decks')).status === 401, 'a too-short previous secret is ignored'));
    }); }
  { const base = ownerId('a@example.com');
    await env({ OWNER_KEY: 'owner-key-owner-key-owner-key-0123456789' }, async () => {
      const withKey = ownerId('a@example.com'); ok(withKey !== base, 'OWNER_KEY gives its own owner ids');
      await env({ SESSION_SECRET: 'rotated-secret-rotated-secret-0123456789' }, async () => ok(ownerId('a@example.com') === withKey, 'owner ids survive a SESSION_SECRET rotation when OWNER_KEY is set'));
    });
    await env({ SESSION_SECRET: 'rotated-secret-rotated-secret-0123456789' }, async () => ok(ownerId('a@example.com') !== base, 'without OWNER_KEY owner ids follow SESSION_SECRET (hence the README warning)'));
    await env({ OWNER_KEY: 'short' }, async () => { let t = false; try { ownerId('a@example.com'); } catch { t = true; } ok(t, 'a short OWNER_KEY is refused'); }); }

  console.log('limits');
  const many = { title: 'x', slides: Array.from({ length: 81 }, (_, i) => ({ id: 's' + i, type: 'image', asset: 'pg1' })), assets: deck.assets };
  ok((await call(A, 'PUT', `/api/decks/${id}`, { deck: many })).status === 400, 'more than 80 slides refused');
  let refused = false;
  for (let i = 0; i < 14 && !refused; i++) refused = (await asset(A, 'fill' + i, WEBP(10, 10, { extra: Math.floor(3.9 * 1024 * 1024) }))).status === 413;
  ok(refused, 'per-deck 40 MB limit enforced');
  __resetRate();
  const n = dev.mails.length;
  await req('a@example.com'); await waitFor(() => dev.mails.length > n);
  const tok = dev.mails[n].text.match(/token=([\w.-]+)/)[1];
  const v = () => fetch(`${URL0}/api/auth/verify`, { method: 'POST', headers: J, body: JSON.stringify({ token: tok }) });
  ok((await v()).status === 200 && (await v()).status === 400, 'sign-in link works once');
  const n2 = dev.mails.length;
  await req('stranger@example.com'); await sleep(200);
  ok(dev.mails.length === n2, 'no link is emailed to an address off the allow list');

  console.log('L4 no timing oracle');
  { __resetRate();
    const slow = async (m) => { await sleep(600); dev.mails.push({ ...m, at: Date.now() }); };
    __setMailer(slow);
    const time = async (email) => { const t0 = performance.now(), r = await req(email); await r.text(); return [performance.now() - t0, r.status]; };
    const m0 = dev.mails.length;
    const [ta, sa] = await time('a@example.com'), [tn, sn] = await time('nobody@example.com'), [ta2] = await time('b@example.com'), [tn2] = await time('nobody2@example.com');
    ok(sa === 200 && sn === 200 && ta < 300 && tn < 300 && ta2 < 300 && tn2 < 300, `responses do not wait for the mailer (${[ta, tn, ta2, tn2].map(Math.round)} ms with a 600 ms mailer)`);
    ok(Math.abs(ta - tn) < 120 && Math.abs(ta2 - tn2) < 120, 'allowed and not-allowed answers take about the same time');
    ok(await waitFor(() => dev.mails.length >= m0 + 2, 3000) && dev.mails.slice(m0).every((m) => /example\.com$/.test(m.to) && !/nobody/.test(m.to)), 'the mail is still sent afterwards, only to allowed addresses');
    __setMailer(async (m) => { dev.mails.push({ ...m, at: Date.now() }); }); }
} finally { await dev.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

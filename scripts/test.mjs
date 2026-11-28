// API and security tests (no browser): node scripts/test.mjs
// Runs the dev server in-process with an in-memory Blob stand-in and a mocked mailer.
import { readFileSync, existsSync } from 'node:fs';
import { startDev } from './dev.mjs';
import { sniffImage } from '../lib/deckfmt.js';
import { cleanDeck, cleanUrl, EFFECTS, STEP_KINDS } from '../public/js/player/schema.js';
import { __readState, __readCmd } from '../public/js/player/sync.js';
import { __resetRate, ownerId, secret } from '../lib/http.js';
import { __setMailer } from '../lib/mail.js';
import { allowed, limitKey } from '../lib/auth.js';
import { cleanupOrphans } from '../lib/cleanup.js';
import { PACKS, CSS_FX, EFFECTS as FX_NAMES } from '../public/js/player/fx.js';
import { EFFECTS as FX2_NAMES } from '../public/js/player/fx2.js';
import { stepsOf, stepsMax, stepsStart, stepInfo } from '../public/js/player/player.js';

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
  ok(st.slides[0].transition.effect === 'fade' && st.slides[0].transition.duration === 10000, 'unknown effect normalised to fade, a huge duration clamps to 10 s');
  {
    console.log('transitions, directions and durations');
    const tr = (t) => cleanDeck({ title: 't', slides: [{ id: 's', type: 'statement', lines: ['x'], transition: t }] }).slides[0].transition;
    ok(['push', 'slideover', 'wipe', 'zoomin', 'zoomout', 'flip', 'cube', 'iris', 'blinds', 'pixel'].every((e) => EFFECTS.includes(e) && tr({ effect: e, duration: 1000 }).effect === e), 'every new effect is accepted by the client validator');
    ok(tr({ effect: 'push', direction: 'u' }).direction === 'u' && tr({ effect: 'wipe', direction: 'r' }).direction === 'r' && tr({ effect: 'cube', direction: 'r' }).direction === 'r' && tr({ effect: 'flip', direction: 'v' }).direction === 'v' && tr({ effect: 'blinds', direction: 'v' }).direction === 'v', 'directions that fit the effect are kept');
    ok(tr({ effect: 'push', direction: 'sideways' }).direction === 'l' && tr({ effect: 'flip', direction: 'l' }).direction === 'h' && tr({ effect: 'cube', direction: 'u' }).direction === 'l' && tr({ effect: 'push', direction: { x: 1 } }).direction === 'l' && tr({ effect: 'wipe' }).direction === 'l', 'a hostile or wrong direction falls back to the default');
    ok(!('direction' in tr({ effect: 'iris', direction: 'l' })) && !('direction' in tr({ effect: 'fade', direction: 'l' })) && !('direction' in tr({ effect: 'fire', direction: 'l' })), 'effects without a direction never carry one');
    ok(tr({ effect: 'nope-9', duration: 1000 }).effect === 'fade' && tr({ effect: '__proto__' }).effect === 'fade' && tr({ effect: 'constructor' }).effect === 'fade' && tr({ effect: ['push'] }).effect === 'fade', 'an unknown or hostile effect becomes a fade');
    ok(tr({ effect: 'fade', duration: 10000 }).duration === 10000 && tr({ effect: 'fade', duration: 10001 }).duration === 10000 && tr({ effect: 'fade', duration: 1e12 }).duration === 10000 && tr({ effect: 'fade', duration: 5 }).duration === 200 && tr({ effect: 'fade', duration: -4 }).duration === 200, 'durations run from 200 ms to 10 s and clamp at both ends');
    ok(tr({ effect: 'fade', duration: 'abc' }).duration === 1300 && tr({ effect: 'fade', duration: NaN }).duration === 1300 && tr({ effect: 'fade', duration: Infinity }).duration === 1300 && tr({ effect: 'fade', duration: 7500 }).duration === 7500, 'a non-number duration gets the default; 7.5 s stays');
    console.log('focus step kinds');
    const rc = { x: 0.1, y: 0.1, w: 0.3, h: 0.3 };
    const stp = (steps, type = 'statement') => cleanDeck({ title: 't', slides: [{ id: 's', type, lines: ['x'], steps }] }, { local: true }).slides[0].steps;
    ok(STEP_KINDS.length === 8 && STEP_KINDS.every((k) => stp([{ kind: k, rect: rc }])[0]?.kind === k), 'all eight step kinds are accepted (zoom, spotlight, highlight, circle, arrow, blur, reveal, magnify)');
    ok(stp([{ rect: rc }])[0].kind === 'zoom', 'a step without a kind is a zoom, as before');
    ok(stp([{ kind: 'sparkle', rect: rc }])[0]?.kind === 'sparkle' && stp([{ kind: 'x-ray_2', rect: rc }])[0]?.kind === 'x-ray_2', 'a plain-word kind from a newer version is kept in the deck');
    ok(stp([{ kind: '<img src=x onerror=1>', rect: rc }, { kind: 'Zoom', rect: rc }, { kind: 'a b', rect: rc }, { kind: '', rect: rc }, { kind: 5, rect: rc }, { kind: {}, rect: rc }, { kind: 'x'.repeat(40), rect: rc }, { kind: '../../x', rect: rc }, { kind: null, rect: rc }]).length === 0, 'hostile kinds (markup, spaces, odd types, too long, null) are dropped');
    ok(stp([{ kind: 'circle', rect: { x: 9, y: -3, w: 99, h: 'x' } }])[0].rect.x === 1 && stp([{ kind: 'circle' }, { kind: 'blur', rect: 'no' }]).length === 0, 'rectangles are clamped, and a step without a real rectangle is dropped');
    ok(stp([{ kind: 'arrow', rect: rc, label: '<b>hi</b>'.repeat(30) }])[0].label.length === 80 && Array.isArray(stp(new Array(40).fill({ kind: 'blur', rect: rc }))) && stp(new Array(40).fill({ kind: 'blur', rect: rc })).length === 24, 'captions are cut to 80 characters and a slide keeps at most 24 steps');
    ok(stp([{ kind: 'reveal', rect: rc }], 'statement').length === 1, 'statement slides keep their steps');
  }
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
  {
    console.log('server side: new effects, kinds and durations');
    const rc = { x: 0.1, y: 0.1, w: 0.3, h: 0.3 };
    const variant = { ...deck, slides: [
      { ...deck.slides[0], transition: { effect: 'push', direction: 'u', duration: 10000 }, steps: [{ kind: 'circle', rect: rc }, { kind: 'magnify', rect: rc, label: 'zoom here' }, { kind: 'sparkle', rect: rc }, { kind: '<script>', rect: rc }, { kind: 'reveal', rect: rc }] },
      { id: 's2', type: 'statement', lines: ['one', 'two'], transition: { effect: 'cube', direction: 'sideways', duration: 99999 }, steps: [{ kind: 'arrow', rect: rc }, { kind: 'blur', rect: rc }, { kind: 'highlight', rect: rc }] },
      { id: 's3', type: 'statement', lines: ['three'], transition: { effect: 'iris', direction: 'u', duration: 50 }, steps: [] },
      { id: 's4', type: 'statement', lines: ['four'], transition: { effect: 'not-an-effect', duration: 3000 }, steps: [] },
    ] };
    const put = await call(A, 'PUT', `/api/decks/${id}`, { deck: variant });
    ok(put.status === 200, 'a deck with the new effects, step kinds and a 10 s transition publishes');
    const s2 = JSON.parse(dev.store.files.get(`decks/${id}/deck.json`).body.toString());
    ok(s2.slides[0].transition.effect === 'push' && s2.slides[0].transition.direction === 'u' && s2.slides[0].transition.duration === 10000, 'a 10 s transition and its direction survive the server');
    ok(s2.slides[0].steps.map((s) => s.kind).join() === 'circle,magnify,sparkle,reveal' && s2.slides[0].steps[1].label === 'zoom here', 'the server keeps new and future step kinds, and drops the hostile one');
    ok(s2.slides[1].transition.effect === 'cube' && s2.slides[1].transition.direction === 'l' && s2.slides[1].transition.duration === 10000 && s2.slides[1].steps.length === 3, 'server clamps 99999 ms to 10 s, replaces a wrong direction, keeps statement steps');
    ok(s2.slides[2].transition.duration === 200 && !('direction' in s2.slides[2].transition) && s2.slides[3].transition.effect === 'fade', 'server: 50 ms raised to 200 ms, no direction on an iris, unknown effect is a fade');
    // the viewer plays what it understands and skips the rest
    const vd = cleanDeck(s2, { assetUrl: (u) => /^https?:/.test(u) });
    ok(stepsOf(vd.slides[0]).map((s) => s.kind).join() === 'circle,magnify,reveal' && vd.slides[0].steps.length === 4, 'the viewer skips a step kind it does not know but keeps it in the deck');
    ok(stepsMax(vd.slides[0]) === 4 && stepsMax(vd.slides[1]) === 2 + 3 && stepsStart(vd.slides[1]) === 1, 'steps counted without the skipped one; a statement has its lines, then its steps');
    ok(JSON.stringify(stepInfo(vd.slides[1], 1)) === JSON.stringify({ steps: stepsOf(vd.slides[1]), played: 0, active: -1, lines: 1 }) && stepInfo(vd.slides[1], 3).active === 0 && stepInfo(vd.slides[1], 5).active === 2 && stepInfo(vd.slides[0], 0).played === 0 && stepInfo(vd.slides[0], 4).active === -1 && stepInfo(vd.slides[0], 4).played === 3, 'step state: nothing played on arrival, the active step in order, back to the whole slide at the end');
    ok((await call(A, 'PUT', `/api/decks/${id}`, { deck })).status === 200, 'the original deck is published again');
  }
  ok(FX_NAMES.every((e) => EFFECTS.includes(e)) && EFFECTS.every((e) => FX_NAMES.includes(e)), 'the player and the schema know the same effects');
  ok(CSS_FX.every((e) => FX2_NAMES.includes(e)) && FX2_NAMES.every((e) => CSS_FX.includes(e)), 'every light effect has code in fx2.js');
  {
    const { gzipSync } = await import('node:zlib');
    const sz = (f) => gzipSync(readFileSync(f)).length, p = 'public/js/player/';
    const eager = ['player', 'fx', 'statement', 'themes', 'schema'].map((f) => p + f + '.js').concat(['public/js/viewer.js', 'public/css/viewer.css']);
    const total = eager.reduce((n, f) => n + sz(f), 0), lazy = ['focus', 'fx2'].map((f) => sz(p + f + '.js'));
    console.log(`  viewer payload: ${(total / 1024).toFixed(1)} KB gz loaded always (js + css); lazy: focus.js ${(lazy[0] / 1024).toFixed(1)} KB, fx2.js ${(lazy[1] / 1024).toFixed(1)} KB gz`);
    ok(total < 17 * 1024, `viewer code stays small (${(total / 1024).toFixed(1)} KB gz, budget 17 KB; focus kinds and light transitions load only when a deck uses them)`);
    ok(!/from '\.\/(focus|fx2)\.js'/.test(readFileSync(p + 'player.js', 'utf8') + readFileSync(p + 'fx.js', 'utf8')), 'focus.js and fx2.js are only ever imported dynamically');
  }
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
  console.log('deck title in the sign-in email');
  { const { cleanDeckTitle, signInEmail, liveEmail } = await import('../lib/emails.js');
    const NUL = String.fromCharCode(0), BEL = String.fromCharCode(7), LS = String.fromCharCode(0x2028), SOH = String.fromCharCode(1);
    ok(cleanDeckTitle(`  Q3${NUL} ${BEL}review\r\n${LS}plan  `) === 'Q3 review plan', 'control, line-break and separator characters become single spaces, ends trimmed');
    ok([...cleanDeckTitle('x'.repeat(200))].length === 80 && [...cleanDeckTitle('😀'.repeat(100))].length === 80, 'at most 80 characters (counted as characters, emoji safe)');
    ok(cleanDeckTitle(undefined) === '' && cleanDeckTitle(42) === '' && cleanDeckTitle({ a: 1 }) === '' && cleanDeckTitle(['x']) === '' && cleanDeckTitle('   ') === '', 'non-strings and blanks give no title');
    ok(cleanDeckTitle('<b>x</b>') === '<b>x</b>', 'HTML is kept as text here and escaped where it is printed');
    const hostile = '"><script>alert(1)</script><img src=x onerror=alert(2)>';
    const si = signInEmail({ link: 'https://x.test/signin?token=abc', deck: hostile });
    const imgs = (h) => (h.match(/<img\b/g) || []).length;
    ok(!/<script/i.test(si.html) && !/<img src=x/i.test(si.html) && si.html.includes('&lt;script&gt;'), 'sign-in email: a hostile title is escaped');
    ok(imgs(si.html) === 1 && /email-mark\.png/.test(si.html), 'sign-in email: the logo is the only image, never a user image');
    ok(/Sign in to publish/.test(si.html) && /Expires in 15 minutes/.test(si.html) && /Works once/.test(si.html) && /What happens next/.test(si.html) && /Didn’t ask for this\?/.test(si.html) && /continues by itself/.test(si.html), 'sign-in email: headline, chips, next steps and the "didn\'t ask" panel');
    ok(si.subject === 'Your sign-in link', 'sign-in subject stays plain (no title)');
    const gen = signInEmail({ link: 'https://x.test/signin?token=abc' });
    ok(!/Sign in to publish/.test(gen.html) && /Here’s your sign-in link/.test(gen.html), 'no title: the generic copy');
    const L = 'https://x.test/d/' + 'A'.repeat(16);
    ok(!/<script/i.test(liveEmail({ title: hostile, slides: 3, url: L, cover: 'https://s.test/x.jpg"><script>1</script>' }).html), 'live email: hostile title and cover URL are escaped');
    ok(imgs(liveEmail({ title: 't', slides: 3, url: L, cover: 'https://s.test/og1.jpg' }).html) === 2 && imgs(liveEmail({ title: 't', slides: 3, url: L }).html) === 1, 'live email: logo + cover, or just the logo without a cover');
    ok(!/javascript:/i.test(liveEmail({ title: 't', slides: 1, url: L, cover: 'javascript:alert(1)' }).html), 'live email: only http(s) covers are used');

    __resetRate();
    const post = async (b) => { const n = dev.mails.length; const r = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify(b) }); await waitFor(() => dev.mails.length > n); return [r, dev.mails[n]]; };
    { const [r, m] = await post({ email: 'a@example.com', deck: `  Launch <b>plan</b>${SOH}  ` });
      ok(r.status === 200 && m && /Sign in to publish[^“]{0,60}“Launch &lt;b&gt;plan&lt;\/b&gt;”/.test(m.html) && /Sign in to publish “Launch <b>plan<\/b>”/.test(m.text), 'POST /request with a deck title: the email names it (escaped in HTML)'); }
    { const [r, m] = await post({ email: 'a@example.com', deck: 'x'.repeat(500) });
      ok(r.status === 200 && m && !m.html.includes('x'.repeat(81)) && m.html.includes('x'.repeat(80)), 'a long title is cut to 80 characters'); }
    { const [r, m] = await post({ email: 'a@example.com', deck: { evil: 1 } });
      ok(r.status === 200 && m && !/Sign in to publish/.test(m.html), 'a non-string title is ignored, the request still works'); }
    { const [r, m] = await post({ email: 'a@example.com' });
      ok(r.status === 200 && m && /Here’s your sign-in link/.test(m.html), 'no title: generic email'); }
    { __resetRate(); const n = dev.mails.length; const r = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email: 'stranger@example.com', deck: 'My secret deck' }) }); await sleep(200);
      ok(r.status === 200 && dev.mails.length === n, 'off the allow list: same answer, no mail, the title is not sent anywhere'); }
    { __resetRate();
      const slow = async (m) => { await sleep(600); dev.mails.push({ ...m, at: Date.now() }); };
      __setMailer(slow);
      const time = async (email, deck) => { const t0 = performance.now(), r = await fetch(`${URL0}/api/auth/request`, { method: 'POST', headers: J, body: JSON.stringify({ email, deck }) }); await r.text(); return [performance.now() - t0, r.status]; };
      const T = 'T'.repeat(80), [ta, sa] = await time('a@example.com', T), [tn, sn] = await time('nobody@example.com', T), [tb, sb] = await time('a@example.com', ('x' + NUL).repeat(100)), [tm] = await time('nobody@example.com');
      ok(sa === 200 && sn === 200 && sb === 200 && [ta, tn, tb, tm].every((x) => x < 300) && Math.abs(ta - tn) < 120, `timing parity with a title present (${[ta, tn, tb, tm].map(Math.round)} ms, 600 ms mailer)`);
      await sleep(1300);
      __setMailer(async (m) => { dev.mails.push({ ...m, at: Date.now() }); }); } }

  console.log('"your deck is live" email');
  { __resetRate();
    const who = await login('b@example.com');
    const mk = async (title) => {
      const made = await (await call(who, 'POST', '/api/decks', {})).json();
      const a = await call(who, 'PUT', `/api/decks/${made.id}/asset/og1`, WEBP(), 'application/octet-stream'); const au = (await a.json()).url;
      const dk = { title, og: 'og1', slides: [{ id: 's1', type: 'image', asset: 'og1', notes: 'TOP SECRET NOTE' }, { id: 's2', type: 'image', asset: 'og1', notes: 'ANOTHER SECRET' }], assets: { og1: { url: au, w: 10, h: 10 } } };
      return { id: made.id, url: made.url, cover: au, dk };
    };
    const live = () => dev.mails.filter((m) => /^Your deck is live/.test(m.subject));
    const before = live().length;
    const d1 = await mk('Board <i>update</i>');
    const r1 = await call(who, 'PUT', `/api/decks/${d1.id}`, { deck: d1.dk }); await r1.text();
    const m1 = live().slice(before)[0];
    ok(r1.status === 200 && m1 && m1.to === 'b@example.com', 'first publish: the owner gets the live email');
    ok(m1.html.includes(`src="${d1.cover}"`) && m1.html.includes(`href="${d1.url}"`) && m1.text.includes(d1.url) && /alt="Board &lt;i&gt;update&lt;\/i&gt;"/.test(m1.html) && !/<i>update/.test(m1.html), 'it carries the cover image (linked to the deck), the /d/ link, and an escaped title');
    ok(/Open your deck/.test(m1.html) && /2 slides/.test(m1.html) && /Unpublish/.test(m1.html) && /Bright Kumedzro/.test(m1.html) && /brightkumedzro\.com/.test(m1.html), 'title, slide count, primary button, how to unpublish, brand credit');
    ok(!/SECRET/.test(m1.html + m1.text + m1.subject), 'no speaker notes in the email');
    ok(!/Present it/.test(m1.html), 'no "Present it" link: the viewer has no present entry parameter');
    ok(!/<img[^>]*width="1"|pixel/i.test(m1.html), 'no tracking pixel');
    await call(who, 'PUT', `/api/decks/${d1.id}`, { deck: d1.dk }); await sleep(100);
    await call(who, 'PUT', `/api/decks/${d1.id}`, { deck: { ...d1.dk, title: 'Board v2' } }); await sleep(100);
    ok(live().length === before + 1, 'updates send no further email');
    const mailsBefore = dev.mails.length, d2 = await mk('Second deck'); await call(who, 'PUT', `/api/decks/${d2.id}`, { deck: d2.dk });
    ok(dev.mails.length === mailsBefore + 1 && live().length === before + 2, 'a different deck, published for the first time, does get one');
    // a publish that fails validation sends nothing and does not count as the first publish
    const d3 = await mk('Third'); const nm = dev.mails.length;
    ok((await call(who, 'PUT', `/api/decks/${d3.id}`, { deck: { slides: 'x' } })).status === 400 && dev.mails.length === nm, 'a rejected publish sends no email');
    ok((await call(who, 'PUT', `/api/decks/${d3.id}`, { deck: d3.dk })).status === 200 && live().length === before + 3, '...and the later successful first publish still does');
    // slow mailer: the publish response does not wait for it
    __setMailer(async (m) => { await sleep(700); dev.mails.push({ ...m, at: Date.now() }); });
    const d4 = await mk('Fourth'); const ts = performance.now(); const r4 = await call(who, 'PUT', `/api/decks/${d4.id}`, { deck: d4.dk }); await r4.text(); const took = performance.now() - ts;
    ok(r4.status === 200 && took < 500, `publish does not wait for the mailer (${Math.round(took)} ms with a 700 ms mailer)`);
    await sleep(900); __setMailer(async (m) => { dev.mails.push({ ...m, at: Date.now() }); });
    // per-owner hourly cap
    const { LIVE_MAILS_PER_HOUR: CAP } = await import('../api/decks.js');
    __resetRate(); const c0 = live().length;
    for (let i = 0; i < CAP + 3; i++) { const d = await mk('Cap ' + i); await call(who, 'PUT', `/api/decks/${d.id}`, { deck: d.dk }); }
    ok(live().length - c0 === CAP, `at most ${CAP} live emails per owner per hour (${live().length - c0} sent for ${CAP + 3} first publishes)`);
    __resetRate();
    const hostileLive = live().find((m) => m.to === 'a@example.com');
    ok(hostileLive && !/<script/i.test(hostileLive.html) && hostileLive.html.includes('&lt;script&gt;'), 'the earlier test deck with a script in its title: escaped in the live email too');
  }

  console.log('share by email');
  { const { inviteEmail, cleanNote, viaName } = await import('../lib/emails.js');
    const { SHARE } = await import('../api/decks.js');
    const imgs = (h) => (h.match(/<img\b/g) || []).length;
    const bad = '"><script>alert(1)</script>';
    const ie = inviteEmail({ owner: 'o' + bad + '@x.com', title: 'T' + bad, slides: 4, url: 'https://x.test/d/' + 'A'.repeat(16), cover: 'https://s.test/og.jpg', note: 'Hi <b>there</b>\nsecond line' + bad });
    ok(!/<script/i.test(ie.html) && !/<b>there/.test(ie.html) && ie.html.includes('&lt;b&gt;there&lt;/b&gt;') && imgs(ie.html) === 2, 'invite email: hostile owner, title and note are escaped; logo + cover only');
    ok(/shared a deck with you/.test(ie.html) && /Open the deck/.test(ie.html) && /4 slides/.test(ie.html) && /You got this because/.test(ie.html) && /brightkumedzro\.com/.test(ie.html) && /Reply to this email/.test(ie.text), 'invite email: headline, button, count, footer, plain-text part');
    { const h = inviteEmail({ owner: 'o@x.com', title: 't', slides: 1, url: 'https://x.test/d/x' }).html; ok(imgs(h) === 1 && !/border-left:3px/.test(h), 'invite email: no cover and no note are simply left out'); }
    ok(cleanNote('a'.repeat(400)).length === 280 && cleanNote('x\r\n\r\n\r\n\r\ny' + String.fromCharCode(0)) === 'x\n\ny' && cleanNote(5) === '', 'note: 280 characters, line breaks kept (max two in a row), control characters dropped');
    ok(viaName('bright.k@example.com') === 'bright.k via Decks' && viaName('a"<b>\r\n@x.com') === 'a b via Decks' && viaName('') === 'Someone via Decks' && !/["<>\r\n]/.test(viaName('x"y<z>\r\n@q.com')), 'From display name is sanitised');

    __resetRate();
    const who = await login('b@example.com'), other = await login('a@example.com');
    const mk = async (publish = true) => {
      const made = await (await call(who, 'POST', '/api/decks', {})).json();
      const au = (await (await call(who, 'PUT', `/api/decks/${made.id}/asset/og1`, WEBP(), 'application/octet-stream')).json()).url;
      const dk = { title: 'Share me', og: 'og1', slides: [{ id: 's1', type: 'image', asset: 'og1', notes: 'PRIVATE NOTE' }], assets: { og1: { url: au, w: 10, h: 10 } } };
      if (publish) await call(who, 'PUT', `/api/decks/${made.id}`, { deck: dk });
      return { ...made, cover: au };
    };
    const D = await mk(), U = await mk(false);
    const logs = []; const origErr = console.error; console.error = (...a) => { logs.push(a.join(' ')); origErr(...a); };
    const share = (w, d, body, extra = {}) => fetch(`${URL0}/api/decks/${d.id}/share`, { method: 'POST', headers: { ...J, ...(w ? { Cookie: w.cookie } : {}), ...extra }, body: JSON.stringify(body) });
    const invites = () => dev.mails.filter((m) => / shared a deck with you/.test(m.subject));
    const i0 = invites().length;

    ok((await share(null, D, { emails: ['p@example.org'] })).status === 401, 'signed-out share refused');
    ok((await share(other, D, { emails: ['p@example.org'] })).status === 404, "someone else's deck: refused, looks like no deck");
    ok((await share(who, U, { emails: ['p@example.org'] })).status === 409, 'an unpublished deck cannot be shared');
    ok((await fetch(`${URL0}/api/decks/${D.id}/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: who.cookie }, body: '{"emails":["p@example.org"]}' })).status === 403 && (await share(who, D, { emails: ['p@example.org'] }, { Origin: 'https://evil.com' })).status === 403, 'CSRF: missing or foreign Origin refused');
    ok((await share(who, D, { emails: 'p@example.org' })).status === 400 && (await share(who, D, {})).status === 400 && (await share(who, D, { emails: [] })).status === 400, 'emails must be a non-empty list');
    ok(invites().length === i0, 'none of those sent anything');

    const hostile = ['a@b.com\r\nBcc: spy@evil.com', 'x@y.org\nSubject: hi', '<script>@x.org', 'two@x.org,three@x.org', 'sp ace@x.org', 'no-at', 7, null, { a: 1 }, 'q@x.org\u0000'];
    { const r = await share(who, D, { emails: hostile }); ok(r.status === 400 && invites().length === i0, 'header-injection and malformed addresses: all rejected, nothing sent'); }
    { const r = await share(who, D, { emails: ['Dup@Example.org', 'dup@example.org', ' dup@example.org ', 'bad\r\n@x.org', 'ok2@example.org'], note: 'Hello <i>you</i>\nsee page 3' + bad }), j = await r.json();
      ok(r.status === 200 && JSON.stringify(j.accepted) === '["dup@example.org","ok2@example.org"]' && j.rejected === 1, `duplicates collapse, case is ignored, bad ones are counted (${JSON.stringify(j)})`);
      const got = invites().slice(i0);
      ok(got.length === 2 && got.every((m) => !m.to.includes(',')) && JSON.stringify(got.map((m) => m.to)) === '["dup@example.org","ok2@example.org"]', 'one email per recipient, never a shared To line');
      ok(got.every((m) => m.replyTo === 'b@example.com' && m.from === 'b via Decks <no-reply@brightkumedzro.com>'), 'Reply-To is the owner, From is "<owner> via Decks" on the no-reply address');
      ok(got.every((m) => m.html.includes(`src="${D.cover}"`) && m.html.includes(`href="${D.url}"`) && m.text.includes(D.url) && m.html.includes('b@example.com') && m.html.includes('Open the deck')), 'each invite has the cover, the /d/ link and the owner');
      ok(got.every((m) => m.html.includes('Hello &lt;i&gt;you&lt;/i&gt;') && !/<script/i.test(m.html) && !/PRIVATE NOTE/.test(m.html + m.text)), 'the note is escaped; no speaker notes');
      ok(!JSON.stringify([...dev.store.files].map(([k, f]) => [k, f.body.toString()])).match(/dup@example|ok2@example/i), 'no recipient address is stored in Blob (paths or content)');
      ok(!logs.join('\n').match(/dup@example|ok2@example|spy@evil/i), 'no recipient address in the server log'); }
    { const r = await share(who, D, { emails: Array.from({ length: 11 }, (_, i) => `n${i}@example.org`) }); ok(r.status === 400 && (await r.json()).error.includes('10'), 'more than 10 in one send refused'); }
    { const r = await share(who, D, { emails: Array.from({ length: 31 }, (_, i) => `n${i}@example.org`) }); ok(r.status === 400, 'a huge list is refused outright'); }
    { const r = await share(who, D, { emails: Array.from({ length: 10 }, (_, i) => `t${i}@example.org`) }); ok(r.status === 200 && invites().length === i0 + 12, '10 at once is fine'); }

    __resetRate();
    { let sent = 0, last = 0;
      for (let i = 0; i < 4; i++) { const r = await share(who, D, { emails: Array.from({ length: 10 }, (_, k) => `c${i}${k}@example.org`) }); last = r.status; if (r.status === 200) sent += 10; }
      ok(sent === SHARE.ownerHour && last === 429, `per-owner hourly cap: ${SHARE.ownerHour} recipients, then 429 (sent ${sent})`); }
    __resetRate();
    { const { spend } = await import('../lib/http.js');
      ok(spend([['t', 5, 1000]], 3) && !spend([['t', 5, 1000]], 3) && spend([['t', 5, 1000]], 2) && !spend([['t', 5, 1000], ['u', 99, 1000]], 1), 'spend(): all-or-nothing against every budget');
      __resetRate();
      for (let i = 0; i < 4; i++) spend([['sd:' + 'x', 100, 86400_000]], 25);
      ok(!spend([['sd:x', 100, 86400_000]], 1), 'a daily budget refuses once spent'); }
    __resetRate();
    { // global hourly cap: spent by other owners, it blocks this one too, so sign-in keeps its quota
      const { spend } = await import('../lib/http.js');
      ok(spend([['sg', SHARE.globalHour - 5, 3600_000]], SHARE.globalHour - 5), 'other owners used up almost the global hour');
      const r = await share(who, D, { emails: Array.from({ length: 6 }, (_, k) => `g${k}@example.org`) }); ok(r.status === 429, 'the global hourly cap refuses a share that would exceed it');
      const r2 = await share(who, D, { emails: ['g1@example.org'] }); ok(r2.status === 200, 'while a smaller one still fits'); }
    __resetRate();
    { __setMailer(async (m) => { await sleep(600); dev.mails.push({ ...m, at: Date.now() }); });
      const t0 = performance.now(), r = await share(who, D, { emails: ['s1@example.org', 's2@example.org'] }); await r.text(); const took = performance.now() - t0;
      ok(r.status === 200 && took < 400, `the share response does not wait for the mailer (${Math.round(took)} ms, 2 x 600 ms)`);
      await sleep(1500); __setMailer(async (m) => { dev.mails.push({ ...m, at: Date.now() }); }); }
    { const o = await call(who, 'DELETE', `/api/decks/${D.id}`); ok(o.status === 200 && (await share(who, D, { emails: ['p@example.org'] })).status === 404, 'an unpublished (deleted) deck cannot be shared'); }
    console.error = origErr; __resetRate();
  }
} finally { await dev.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

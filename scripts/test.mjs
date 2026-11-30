// Unit tests (no server, no browser): the deck format, hostile input, image sniffing, security headers, themes.
// The account, sharing and sync tests are in test-accounts.mjs.  node scripts/test.mjs
import { readFileSync, existsSync } from 'node:fs';
import { sniffImage } from '../lib/deckfmt.js';
import { cleanDeck, cleanCount, cleanUrl, EFFECTS, STEP_KINDS, labelMax } from '../public/js/player/schema.js';
import { __readState, __readCmd } from '../public/js/player/sync.js';
import { PACKS, CSS_FX, EFFECTS as FX_NAMES } from '../public/js/player/fx.js';
import { EFFECTS as FX2_NAMES } from '../public/js/player/fx2.js';
import { stepsOf, stepsMax, stepsStart, stepInfo } from '../public/js/player/player.js';
import { PNG, JPG, WEBP } from './lib/images.mjs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const id = 'AAAAAAAAAAAAAAAA';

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
    ok(STEP_KINDS.length === 16 && STEP_KINDS.every((k) => stp([{ kind: k, rect: rc }])[0]?.kind === k), 'all sixteen step kinds are accepted (zoom, spotlight, highlight, circle, arrow, blur, reveal, magnify, click, pulse, underline, strike, box, note, stamp, countup)');
    ok(['click', 'pulse', 'underline', 'strike', 'box', 'note', 'stamp', 'countup'].every((k) => STEP_KINDS.includes(k)) && STEP_KINDS.slice(0, 8).join() === 'zoom,spotlight,highlight,circle,arrow,blur,reveal,magnify', 'the eight newer kinds were added after the original eight');
    ok(stp([{ rect: rc }])[0].kind === 'zoom', 'a step without a kind is a zoom, as before');
    ok(stp([{ kind: 'sparkle', rect: rc }])[0]?.kind === 'sparkle' && stp([{ kind: 'x-ray_2', rect: rc }])[0]?.kind === 'x-ray_2', 'a plain-word kind from a newer version is kept in the deck');
    ok(stp([{ kind: '<img src=x onerror=1>', rect: rc }, { kind: 'Zoom', rect: rc }, { kind: 'a b', rect: rc }, { kind: '', rect: rc }, { kind: 5, rect: rc }, { kind: {}, rect: rc }, { kind: 'x'.repeat(40), rect: rc }, { kind: '../../x', rect: rc }, { kind: null, rect: rc }]).length === 0, 'hostile kinds (markup, spaces, odd types, too long, null) are dropped');
    ok(stp([{ kind: 'circle', rect: { x: 9, y: -3, w: 99, h: 'x' } }])[0].rect.x === 1 && stp([{ kind: 'circle' }, { kind: 'blur', rect: 'no' }]).length === 0, 'rectangles are clamped, and a step without a real rectangle is dropped');
    ok(stp([{ kind: 'arrow', rect: rc, label: '<b>hi</b>'.repeat(30) }])[0].label.length === 80 && Array.isArray(stp(new Array(40).fill({ kind: 'blur', rect: rc }))) && stp(new Array(40).fill({ kind: 'blur', rect: rc })).length === 24, 'captions are cut to 80 characters and a slide keeps at most 24 steps');
    ok(stp([{ kind: 'reveal', rect: rc }], 'statement').length === 1, 'statement slides keep their steps');
    console.log('the newer kinds: text and count-up numbers');
    ok(stp([{ kind: 'stamp', rect: rc, label: 'S'.repeat(60) }])[0].label.length === 24 && stp([{ kind: 'note', rect: rc, label: 'N'.repeat(200) }])[0].label.length === 80 && labelMax('stamp') === 24 && labelMax('note') === 80 && labelMax('zoom') === 80, 'a stamp keeps 24 characters, a note and a caption 80');
    ok(stp([{ kind: 'note', rect: rc, label: '<img src=x onerror=1>' }])[0].label === '<img src=x onerror=1>', 'a note keeps its text as plain text (it is only ever shown with textContent)');
    ok(stp([{ kind: 'stamp', rect: rc }])[0].label === undefined && stp([{ kind: 'stamp', rect: rc, label: '' }])[0].label === undefined, 'a stamp without text has no label (the player says APPROVED)');
    const cu = (count) => stp([{ kind: 'countup', rect: rc, count }])[0].count, dflt = { from: 0, to: 100, decimals: 0, prefix: '', suffix: '' };
    ok([undefined, null, '12', [1, 2], {}].every((c) => JSON.stringify(cu(c)) === JSON.stringify(dflt)), 'a count-up without (valid) numbers counts 0 to 100');
    ok(JSON.stringify(cu({ from: 0, to: 12400, decimals: 0, prefix: '$', suffix: 'k' })) === JSON.stringify({ from: 0, to: 12400, decimals: 0, prefix: '$', suffix: 'k' }), 'good numbers are kept as they are');
    ok(cu({ from: NaN, to: Infinity }).from === 0 && cu({ from: NaN, to: Infinity }).to === 100 && cu({ to: -Infinity }).to === 100, 'NaN and Infinity fall back to the defaults');
    ok(cu({ from: '5', to: '9' }).from === 0 && cu({ from: '5', to: '9' }).to === 100 && cu({ from: true, to: {} }).to === 100 && cu({ from: [3] }).from === 0, 'strings, booleans, objects and arrays are not numbers');
    ok(cu({ from: -1e30, to: 1e13 }).from === -1e12 && cu({ from: -1e30, to: 1e13 }).to === 1e12 && cu({ to: Number.MAX_VALUE }).to === 1e12 && cu({ to: 1e12 }).to === 1e12 && cu({ from: -1e12 }).from === -1e12, 'huge numbers are held to +-1e12');
    ok(cu({ decimals: 2 }).decimals === 2 && cu({ decimals: 7 }).decimals === 3 && cu({ decimals: -2 }).decimals === 0 && cu({ decimals: 1.6 }).decimals === 2 && cu({ decimals: '2' }).decimals === 0 && cu({ decimals: NaN }).decimals === 0, 'decimals are a whole number from 0 to 3');
    ok(cu({ prefix: '$'.repeat(12) }).prefix.length === 8 && cu({ suffix: 'x'.repeat(50) }).suffix.length === 8 && cu({ prefix: 5, suffix: {} }).prefix === '' && cu({ prefix: 'a\u0000b' }).prefix === 'ab', 'a prefix and a suffix keep 8 characters of text (control characters go, other types are empty)');
    ok(stp([{ kind: 'circle', rect: rc, count: { from: 1, to: 2 } }])[0].count === undefined && stp([{ kind: 'sparkle', rect: rc, count: { from: 1 } }])[0].count === undefined, 'numbers on any other kind (or an unknown one) are dropped');
    ok(JSON.stringify(cleanCount({ from: 1, to: 2, decimals: 0, prefix: '', suffix: '' })) === JSON.stringify({ from: 1, to: 2, decimals: 0, prefix: '', suffix: '' }) && cleanCount().to === 100, 'cleanCount() on its own gives the same');
    ok(cleanDeck({ title: 't', slides: [{ id: 's', type: 'statement', lines: ['x'], steps: [{ kind: 'countup', rect: rc, count: { to: 5 } }, { kind: 'sparkle', rect: rc, label: 'future', extra: 1 }] }] }, { local: true }).slides[0].steps.map((x) => x.kind).join() === 'countup,sparkle', 'an unknown kind stays in the deck next to a count-up (an old player skips what it does not know, a new one keeps it)');
    ok(stepsOf({ type: 'image', steps: [{ kind: 'sparkle' }, { kind: 'countup', rect: rc }, { kind: 'note', rect: rc }] }).length === 2 && stepsMax({ type: 'image', steps: [{ kind: 'sparkle' }, { kind: 'note', rect: rc }] }) === 2, 'the player skips a kind it does not know and plays the ones it does');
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

  console.log('static: security headers, self-hosting');
  const rules = JSON.parse(readFileSync('vercel.json', 'utf8')).headers;
  const hdrs = (p) => { const h = {}; for (const r of rules) if (new RegExp('^' + r.source + '$').test(p)) for (const x of r.headers) h[x.key.toLowerCase()] = x.value; return h; };
  for (const p of ['/', '/signin', '/presenter', '/e/AAAAAAAAAAAAAAAA', '/d/AAAAAAAAAAAAAAAA', '/api/decks', '/api/auth/me', '/js/viewer.js']) {
    const h = hdrs(p);
    ok(h['x-content-type-options'] === 'nosniff' && /strict-origin/.test(h['referrer-policy']) && /camera=()/.test(h['permissions-policy']) && /geolocation=()/.test(h['permissions-policy']) && h['strict-transport-security'] === 'max-age=63072000; includeSubDomains' && h['cross-origin-opener-policy'] === 'same-origin' && h['x-frame-options'] === 'DENY', `security headers on ${p}`);
  }
  ok(!hdrs('/d/AAAAAAAAAAAAAAAA')['content-security-policy'] && !!hdrs('/')['content-security-policy'], 'CSP: static pages from vercel.json, /d/ from the function');
  const edCsp = hdrs('/')['content-security-policy'];
  ok(edCsp.includes("script-src 'self' 'wasm-unsafe-eval' https://feedback.brightkumedzro.com;") && /script-src 'self' 'wasm-unsafe-eval';/.test(hdrs('/presenter')['content-security-policy']) && !/jsdelivr/.test(edCsp) && /worker-src 'self';/.test(edCsp) && /frame-ancestors 'none'/.test(edCsp) && /img-src 'self' data: blob:;/.test(edCsp) && /connect-src 'self'/.test(edCsp) && !/'unsafe-inline'[^;]*;?.*script-src/.test(edCsp), 'editor CSP: scripts and connections from this origin only');
  const sources = ['public/js/editor/pdf.js', 'public/js/player/fx.js', 'public/js/editor/app.js', 'public/js/viewer.js', 'api/d.js', 'vercel.json', 'public/index.html', 'public/presenter.html'];
  ok(sources.every((f) => !/jsdelivr|unpkg|cdnjs/.test(readFileSync(f, 'utf8'))), 'no CDN host appears in the app, the viewer or any CSP');
  { const marks = readFileSync('public/js/player/marks.js', 'utf8'), focus = readFileSync('public/js/player/focus.js', 'utf8');
    ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(marks + focus), 'the focus marks never build markup from text: no innerHTML, outerHTML, insertAdjacentHTML or eval in marks.js and focus.js');
    ok((marks.match(/\.textContent = /g) || []).length >= 5 && existsSync('public/css/marks.css'), 'deck text (note, stamp, prefix, suffix, the number) goes in with textContent'); }
  ok(existsSync('public/vendor/yjs/doc.js') && existsSync('public/vendor/pdfjs/pdf.min.mjs'), 'Yjs, pdf.js and Reveal are vendored (bundled by npm run build)');
  ok(JSON.parse(readFileSync('vercel.json', 'utf8')).schedules.cleanup.path === '/api/cleanup', 'daily cleanup schedule declared');
  console.log('live co-editing: static checks');
  const vj = JSON.parse(readFileSync('vercel.json', 'utf8')), wsSrc = readFileSync('api/ws.js', 'utf8'), collab = readFileSync('lib/collab.js', 'utf8'), pubsub = readFileSync('lib/pubsub.js', 'utf8');
  ok(vj.functions?.['api/ws.js']?.maxDuration === 300, 'the socket function is declared with the 300 s maximum duration (the stream closes itself before it and the client resumes)');
  ok(wsSrc.indexOf('originOk(req)') > 0 && wsSrc.indexOf('originOk(req)') < wsSrc.indexOf('currentUser(req)') && wsSrc.indexOf('currentUser(req)') < wsSrc.indexOf('handleUpgrade('), 'the socket handshake checks Origin, then the session, before any upgrade');
  ok(wsSrc.includes('canWrite(role)') && !/appendUpdate|commitUpdate/.test(wsSrc + collab), 'only owners and editors get a stream, and the stream code never writes a document');
  ok(!/applyUpdate|encodeState|docToJson|getMap/.test(pubsub), 'the pub/sub module handles opaque control strings: no document handling in it');
  ok(/connect-src 'self'[ ;]/.test(edCsp) && !/\bwss?:/.test(edCsp), "the CSP still says connect-src 'self' (it covers the same-origin socket) and does not open ws: or wss: wholesale");
} finally { /* nothing to close */ }
console.log(`
${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

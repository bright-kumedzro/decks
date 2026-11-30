// Local server that mimics Vercel: serves public/ (cleanUrls), applies vercel.json rewrites, routes /api/* to the function
// modules (a [param] file matches ONE segment, like Vercel), with an in-memory Blob stand-in and a logged mailer.
//   node scripts/dev.mjs [--persist]      app on http://localhost:3100
// Mail is logged and readable at GET /__dev/mail. Blob files are served at /__blob/<pathname>.
import { createServer } from 'node:http';
import { readdirSync, readFileSync, existsSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, extname, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.icc': 'application/octet-stream', '.webp': 'image/webp', '.jpg': 'image/jpeg' };

export async function startDev({ port = 3100, persist = false, quiet = false, env = {} } = {}) {
  process.env.APP_URL = `http://localhost:${port}`;
  process.env.SESSION_SECRET ||= 'dev-secret-dev-secret-dev-secret';
  Object.assign(process.env, env);
  const { __setStore, memoryStore, __setPrivate, memoryPrivate } = await import('../lib/blob.js');
  const { __setSql } = await import('../lib/db.js');
  const { memSql } = await import('./lib/pg.mjs');
  const { __setMailer } = await import('../lib/mail.js');
  const { __setPubsub, createMemoryPubsub } = await import('../lib/pubsub.js');
  const { __setHub, sharedHub } = await import('../lib/collab.js');
  __setPubsub(createMemoryPubsub()); __setHub(null);   // live editing runs in this process (the real thing is Postgres LISTEN/NOTIFY, lib/pubsub.js)
  const store = memoryStore(`http://localhost:${port}/__blob/`);
  const dataFile = join(root, '.devdata', 'blob.json');
  if (persist && existsSync(dataFile)) for (const [k, v] of Object.entries(JSON.parse(readFileSync(dataFile, 'utf8')))) store.files.set(k, { body: Buffer.from(v.b, 'base64'), contentType: v.t });
  const save = () => { if (!persist) return; mkdirSync(dirname(dataFile), { recursive: true }); writeFileSync(dataFile, JSON.stringify(Object.fromEntries([...store.files].map(([k, f]) => [k, { b: f.body.toString('base64'), t: f.contentType }])))); };
  for (const m of ['put', 'putNew', 'del']) { const f = store[m].bind(store); store[m] = async (...a) => { const r = await f(...a); save(); return r; }; }
  __setStore(store);
  const priv = memoryPrivate(); __setPrivate(priv);
  const sql = await memSql(persist ? join(root, '.devdata', 'pg') : undefined); __setSql(sql);
  const mails = [];
  __setMailer(async (m) => { mails.push({ ...m, at: Date.now() }); if (!quiet) console.log(`[mail] to ${m.to}: ${m.subject}\n${m.text}\n`); });

  const routes = [];
  (function walk(dir, parts) {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (f.isDirectory()) walk(join(dir, f.name), [...parts, f.name]);
      else if (f.name.endsWith('.js')) routes.push({ segs: f.name === 'index.js' ? parts : [...parts, f.name.slice(0, -3)], file: join(dir, f.name) });
    }
  })(join(root, 'api'), []);
  const rank = (r) => r.segs.reduce((n, s) => n + (s.startsWith('[') ? 10 : 100), 0);
  routes.sort((a, b) => rank(b) - rank(a));
  const mods = new Map();
  const rewrites = (JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).rewrites || []).map((r) => {
    const names = []; const re = '^' + r.source.replace(/:(\w+)\*/g, (_, n) => { names.push(n); return '(.*)'; }).replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '$';
    return { re: new RegExp(re), names, dest: r.destination };
  });

  const match = (path) => {
    const parts = path.split('/').filter(Boolean).slice(1);
    for (const r of routes) {
      if (r.segs.length !== parts.length) continue;
      const query = {}; let ok = true;
      r.segs.forEach((s, k) => { if (s.startsWith('[')) query[s.slice(1, -1)] = decodeURIComponent(parts[k]); else if (s !== parts[k]) ok = false; });
      if (ok) return { r, query };
    }
    return null;
  };

  const app = createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    try {
      if (url.pathname === '/__dev/mail') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(mails)); }
      if (url.pathname.startsWith('/__blob/')) {
        const f = store.files.get(decodeURIComponent(url.pathname.slice(8)));
        if (!f) { res.statusCode = 404; return res.end('not found'); }
        res.setHeader('Content-Type', f.contentType); res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Cache-Control', 'public, max-age=60');
        return res.end(f.body);
      }
      applyHeaders(url.pathname, res);   // vercel.json headers on every response, functions included, as on Vercel
      let path = url.pathname, extra = {};
      let m = path.startsWith('/api/') ? match(path) : null;
      if (!m && !existsStatic(path)) {   // like Vercel: the filesystem first, then vercel.json rewrites
        for (const rw of rewrites) {
          const hit = rw.re.exec(path); if (!hit) continue;
          const vals = Object.fromEntries(rw.names.map((n, k) => [n, decodeURIComponent(hit[k + 1] ?? '')]));
          const dest = new URL(rw.dest.replace(/:(\w+)\*?/g, (_, n) => encodeURIComponent(vals[n] ?? '')), 'http://x');
          extra = Object.fromEntries(dest.searchParams); path = dest.pathname; m = match(path); break;
        }
      }
      if (m) {
        const chunks = []; for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks); const ct = req.headers['content-type'] || '';
        req.query = { ...Object.fromEntries(url.searchParams), ...extra, ...m.query };
        req.body = !raw.length ? undefined : /^application\/json/i.test(ct) ? (() => { try { return JSON.parse(raw.toString('utf8')); } catch { return raw.toString('utf8'); } })() : /^text\//i.test(ct) ? raw.toString('utf8') : raw;   // like Vercel: JSON object, text string, else Buffer
        res.status = (c) => { res.statusCode = c; return res; };
        mods.set(m.r.file, mods.get(m.r.file) || (await import(pathToFileURL(m.r.file).href)));
        const fn = mods.get(m.r.file).default;
        return typeof fn === 'function' ? await fn(req, res) : fn.emit('request', req, res);   // a function that exports an http.Server (api/ws.js)
      }
      if (url.pathname.startsWith('/api/')) { res.statusCode = 404; return res.end('{}'); }
      serveStatic(join(root, 'public'), path !== url.pathname ? path : url.pathname, res);   // a rewrite to a static file (/e/<id> -> /index.html)
    } catch (e) { console.error('dev error', e); if (!res.headersSent) res.statusCode = 500; res.end('error'); }
  });
  app.on('upgrade', async (req, socket, head) => {   // WebSocket upgrades go to the function that serves them, like Vercel does
    try {
      const url = new URL(req.url, 'http://x');
      const m = url.pathname.startsWith('/api/') ? match(url.pathname) : null;
      if (!m) return socket.destroy();
      mods.set(m.r.file, mods.get(m.r.file) || (await import(pathToFileURL(m.r.file).href)));
      mods.get(m.r.file).default.emit('upgrade', req, socket, head);
    } catch (e) { console.error('dev upgrade error', e?.message); socket.destroy(); }
  });
  await new Promise((r) => app.listen(port, r));
  return { app, store, priv, sql, mails, hub: () => sharedHub(), close: async () => { try { (await sharedHub()).closeAll(); } catch {} __setHub(null); return new Promise((r) => { app.closeAllConnections?.(); app.close(r); }); } };
}

function resolveStatic(pathname) {
  let p = decodeURIComponent(pathname);
  if (p.includes('..')) return null;
  for (const c of [p, p + '.html', join(p, 'index.html')]) { const f = join(root, 'public', c); if (existsSync(f) && statSync(f).isFile()) return f; }
  return null;
}
const existsStatic = (p) => !!resolveStatic(p) && p !== '/';
const HEADER_RULES = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).headers || [];
function applyHeaders(pathname, res) {   // vercel.json headers, so the dev server and the tests run under the real CSP
  for (const r of HEADER_RULES) if (new RegExp('^' + r.source + '$').test(pathname)) for (const h of r.headers) res.setHeader(h.key, h.value);
}
function serveStatic(base, pathname, res) {
  const f = resolveStatic(pathname);
  if (!f) {   // like Vercel: an unknown address gets public/404.html (the same page the admin dashboard shows everyone it is not for)
    res.statusCode = 404; res.setHeader('Content-Type', MIME['.html']); res.setHeader('Cache-Control', 'no-store');
    const nf = join(root, 'public', '404.html'); return res.end(existsSync(nf) ? readFileSync(nf) : 'not found');
  }
  res.setHeader('Content-Type', MIME[extname(f)] || 'application/octet-stream');
  applyHeaders(pathname, res);
  res.setHeader('Cache-Control', 'no-store');
  res.end(readFileSync(f));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startDev({ persist: process.argv.includes('--persist') });
  console.log('Decks  http://localhost:3100   (magic links are printed here; no email is sent; published decks live in memory)');
}

/* Storage: Vercel Blob (public store, fixed pathnames). One small interface so tests and the dev server can swap in
   an in-memory stand-in with __setStore().
     store.base                    public URL prefix, ends with "/"
     store.put(path, body, opts)   -> url           (overwrites)
     store.putNew(path, body, opts)-> url | null    (null when it already exists)
     store.read(path, {fresh})     -> Buffer | null (fresh: bypass every cache, for ownership and revocation checks;
                                      otherwise the Blob CDN may answer, so a viewer costs one cached fetch)
     store.list(prefix)            -> [{ pathname, size, uploadedAt }]
     store.del(paths)              */
let injected = null;
export function __setStore(s) { injected = s; }

// Two ways a store can be connected: a classic read-write token, or (Vercel's default for newly connected stores)
// BLOB_STORE_ID + the function's OIDC token, which @vercel/blob resolves by itself when no `token` option is passed.
const storeIdEnv = () => (process.env.BLOB_STORE_ID || '').trim().replace(/^store_/, '');
export const blobConfigured = () => !!injected || !!process.env.BLOB_READ_WRITE_TOKEN || !!storeIdEnv();

export function getStore() {
  if (injected) return injected;
  const token = process.env.BLOB_READ_WRITE_TOKEN || undefined;
  if (!token && !storeIdEnv()) throw Object.assign(new Error('Blob store not connected'), { code: 'NO_BLOB' });
  return sdkStore(token);
}

function sdkStore(token) {
  // vercel_blob_rw_<storeId>_<secret> or BLOB_STORE_ID=store_<storeId>  ->  https://<storeid>.public.blob.vercel-storage.com/
  const id = (token && /^vercel_blob_rw_([A-Za-z0-9]+)_/.exec(token)?.[1]) || storeIdEnv();
  const base = (process.env.BLOB_BASE_URL || (id ? `https://${id.toLowerCase()}.public.blob.vercel-storage.com/` : '')).replace(/\/?$/, '/');
  const sdk = () => import('@vercel/blob');
  return {
    base,
    async put(path, body, { contentType, cache = 60 } = {}) {
      const { put } = await sdk();
      const r = await put(path, body, { access: 'public', token, contentType, addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: cache });
      return r.url;
    },
    async putNew(path, body, { contentType, cache = 60 } = {}) {
      const { put } = await sdk();
      try {
        const r = await put(path, body, { access: 'public', token, contentType, addRandomSuffix: false, allowOverwrite: false, cacheControlMaxAge: cache });
        return r.url;
      } catch (e) { if (/already exists/i.test(e?.message || '')) return null; throw e; }
    },
    async read(path, { fresh = false } = {}) {
      const r = fresh ? await fetch(`${base}${path}?v=${Date.now()}`, { cache: 'no-store' }) : await fetch(`${base}${path}`);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('blob read ' + r.status);
      return Buffer.from(await r.arrayBuffer());
    },
    async list(prefix) {
      const { list } = await sdk();
      const out = []; let cursor;
      do {
        const r = await list({ prefix, token, cursor, limit: 1000 });
        out.push(...r.blobs.map((b) => ({ pathname: b.pathname, size: b.size, uploadedAt: +new Date(b.uploadedAt) })));
        cursor = r.hasMore ? r.cursor : undefined;
      } while (cursor);
      return out;
    },
    async del(paths) {
      if (!paths.length) return;
      const { del } = await sdk();
      for (let i = 0; i < paths.length; i += 100) await del(paths.slice(i, i + 100).map((p) => base + p), { token });
    },
  };
}

/* An in-memory store with the same interface (tests and the dev server). */
export function memoryStore(base) {
  const files = new Map();
  return {
    base: base.replace(/\/?$/, '/'),
    files,
    async put(path, body, { contentType = 'application/octet-stream' } = {}) { files.set(path, { body: Buffer.from(body), contentType, at: Date.now() }); return this.base + path; },
    async putNew(path, body, o) { if (files.has(path)) return null; return this.put(path, body, o); },
    async read(path) { return files.get(path)?.body ?? null; },
    async list(prefix) { return [...files].filter(([p]) => p.startsWith(prefix)).map(([pathname, f]) => ({ pathname, size: f.body.length, uploadedAt: f.at ?? Date.now() })); },
    async del(paths) { for (const p of paths) files.delete(p); },
  };
}

/* ---------------- the private store (account decks' images) ----------------
   PRIVATE_BLOB_STORE_ID + the function's OIDC token (no secret to copy). Nothing here is ever served by URL: every read goes
   through the SDK's authenticated get() inside an authorised route (/api/a/...).
     priv.put(path, buf, { contentType })  -> true (new) | false (already there: content-addressed, uploaded once)
     priv.read(path)                       -> { body: Buffer, contentType } | null
     priv.has(path) / priv.list(prefix) -> [{ pathname, size, uploadedAt }] / priv.del(paths) */
let injectedPriv = null;
export function __setPrivate(s) { injectedPriv = s; }
const privId = () => (process.env.PRIVATE_BLOB_STORE_ID || '').trim().replace(/^store_/, '');
export const privateConfigured = () => !!injectedPriv || !!privId();
export function getPrivate() {
  if (injectedPriv) return injectedPriv;
  const storeId = privId();
  if (!storeId) throw Object.assign(new Error('Private Blob store not connected'), { code: 'NO_BLOB' });
  return privateFromSdk(() => import('@vercel/blob'), storeId);
}
/* the private store on top of an SDK (the real @vercel/blob; the tests pass a stand-in that throws what the real one throws) */
export function privateFromSdk(sdk, storeId) {
  const common = { storeId };
  // the SDK reports a missing blob as BlobNotFoundError: "Vercel Blob: The requested blob does not exist"
  const missing = (e) => e?.name === 'BlobNotFoundError' || /not.?found|does not exist|\b404\b/i.test(`${e?.name} ${e?.message}`);
  return {
    async put(path, body, { contentType } = {}) {
      const { put } = await sdk();
      try { await put(path, body, { ...common, access: 'private', contentType, addRandomSuffix: false, allowOverwrite: false }); return true; }
      catch (e) { if (/already exists/i.test(e?.message || '')) return false; throw e; }
    },
    async read(path) {
      const { get } = await sdk();
      let r; try { r = await get(path, { ...common, access: 'private' }); } catch (e) { if (missing(e)) return null; throw e; }
      if (!r || r.statusCode === 404 || !r.stream) return null;
      return { body: Buffer.from(await new Response(r.stream).arrayBuffer()), contentType: r.blob?.contentType || 'application/octet-stream' };
    },
    async has(path) {
      const { head } = await sdk();
      try { await head(path, { ...common }); return true; } catch (e) { if (missing(e)) return false; throw e; }
    },
    async list(prefix) {
      const { list } = await sdk(); const out = []; let cursor;
      do { const r = await list({ ...common, prefix, cursor, limit: 1000 }); out.push(...r.blobs.map((b) => ({ pathname: b.pathname, size: b.size, uploadedAt: b.uploadedAt ? new Date(b.uploadedAt).getTime() : Date.now() }))); cursor = r.hasMore ? r.cursor : undefined; } while (cursor);
      return out;
    },
    async del(paths) { if (!paths.length) return; const { del } = await sdk(); for (let i = 0; i < paths.length; i += 100) await del(paths.slice(i, i + 100), { ...common }); },
  };
}
export function memoryPrivate() {
  const files = new Map();
  return {
    files,
    async put(path, body, { contentType = 'application/octet-stream' } = {}) { if (files.has(path)) return false; files.set(path, { body: Buffer.from(body), contentType, at: Date.now() }); return true; },
    async read(path) { const f = files.get(path); return f ? { body: f.body, contentType: f.contentType } : null; },
    async has(path) { return files.has(path); },
    async list(prefix) { return [...files].filter(([p]) => p.startsWith(prefix)).map(([pathname, f]) => ({ pathname, size: f.body.length, uploadedAt: f.at })); },
    async del(paths) { for (const p of paths) files.delete(p); },
  };
}

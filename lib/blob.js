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

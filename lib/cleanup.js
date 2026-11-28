/* Housekeeping for the Blob store (run daily by api/cleanup.js):
   - a deck folder with no deck.json whose newest file is older than 24 h was never published (a failed upload): delete it,
     and its owner index entry
   - an owner index entry whose deck folder is gone, older than 24 h: delete it
   - single-use sign-in markers (auth/used/*) older than 24 h: delete them (the links expire after 15 minutes)
   Published decks are never touched. */
const DAY = 86400_000;

export async function cleanupOrphans(store, now = Date.now()) {
  const decks = new Map();   // id -> { files: [], newest }
  for (const f of await store.list('decks/')) {
    const id = f.pathname.split('/')[1];
    const d = decks.get(id) || { files: [], newest: 0, published: false };
    d.files.push(f.pathname); d.newest = Math.max(d.newest, f.uploadedAt ?? now);
    if (f.pathname === `decks/${id}/deck.json`) d.published = true;
    decks.set(id, d);
  }
  const del = [], out = { decks: 0, markers: 0, used: 0 };
  for (const [id, d] of decks) {
    if (d.published || now - d.newest < DAY) continue;
    del.push(...d.files); out.decks++;
    try {
      const meta = JSON.parse((await store.read(`decks/${id}/meta.json`, { fresh: true }))?.toString('utf8'));
      if (meta?.owner) del.push(`owners/${meta.owner}/${id}`);
    } catch { /* no readable meta: the index entry is swept below */ }
  }
  for (const f of await store.list('owners/')) {
    const id = f.pathname.split('/')[2];
    const gone = !decks.has(id) || (decks.get(id).files.every((p) => del.includes(p)));
    if (gone && now - (f.uploadedAt ?? now) >= DAY && !del.includes(f.pathname)) { del.push(f.pathname); out.markers++; }
  }
  for (const f of await store.list('auth/used/')) if (now - (f.uploadedAt ?? now) >= DAY) { del.push(f.pathname); out.used++; }
  await store.del([...new Set(del)]);
  return out;
}

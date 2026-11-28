/* Local storage: IndexedDB. Deck JSON in `decks`, image blobs in `assets` (key "<deckId>/<assetId>").
   Nothing leaves the device until the owner publishes. */
let dbp;
function open() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('decks-v1', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('decks', { keyPath: 'id' }); r.result.createObjectStore('assets'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
/* Writes in flight: the editor warns before the page closes while this is above zero. */
let pending = 0;
export const pendingWrites = () => pending;
async function tx(stores, mode, fn) {
  if (mode === 'readwrite') pending++;
  try {
    const db = await open(), t = db.transaction(stores, mode);
    const done = new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });   // listen before the request resolves
    const out = await fn(...[].concat(stores).map((s) => t.objectStore(s)));
    await done;   // committed
    return out;
  } finally { if (mode === 'readwrite') pending--; }
}

export const rid = (n = 8) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

export const newDeck = (title = 'Untitled deck') => ({
  version: 1, id: rid(12), title, aspect: '16:9',
  theme: { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' },
  assets: {}, slides: [], updatedAt: Date.now(),
});

export const store = {
  putDeck: (deck) => tx('decks', 'readwrite', (s) => wrap(s.put(deck))),
  getDeck: (id) => tx('decks', 'readonly', (s) => wrap(s.get(id))),
  listDecks: () => tx('decks', 'readonly', (s) => wrap(s.getAll())).then((a) => a.filter((d) => !d.cloud).sort((x, y) => y.updatedAt - x.updatedAt)),
  async deleteDeck(id) {
    await tx(['decks', 'assets'], 'readwrite', (d, a) => { d.delete(id); a.delete(IDBKeyRange.bound(id + '/', id + '0')); });
  },
  putAsset: (deckId, aid, rec) => tx('assets', 'readwrite', (s) => wrap(s.put({ ...rec, at: Date.now() }, `${deckId}/${aid}`))),   // `at` lets cleanup spare anything recent
  getAsset: (deckId, aid) => tx('assets', 'readonly', (s) => wrap(s.get(`${deckId}/${aid}`))),
  deleteAsset: (deckId, aid) => tx('assets', 'readwrite', (s) => wrap(s.delete(`${deckId}/${aid}`))),
  copyAsset: async (deckId, from, to) => { const r = await store.getAsset(deckId, from); if (r) await store.putAsset(deckId, to, r); },
};

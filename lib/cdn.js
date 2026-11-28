/* The CDN keeps "Anyone with the link" pages and images for a few seconds (s-maxage=15). Those responses are tagged
   (Vercel-Cache-Tag: deck-<id>) so that restricting, deleting or removing someone from a deck can drop every CDN copy at once
   instead of waiting out the 15 s. Where the runtime has no purge API (local dev, tests) nothing happens and the 15 s window is
   all there is. Tests inject a recorder with __setPurger(). */
let purger = null;
export function __setPurger(fn) { purger = fn; }
export const cacheTag = (id) => `deck-${id}`;
export async function purgeDeckCache(id) {
  try {
    if (purger) return await purger(cacheTag(id));
    if (!process.env.VERCEL) return;
    const { dangerouslyDeleteByTag } = await import('@vercel/functions');
    await dangerouslyDeleteByTag(cacheTag(id));
  } catch (e) { console.error('cache purge error', e?.message); }   // best effort: the 15 s window still closes it
}

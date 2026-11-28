/* The browser bundle's entry (scripts/build.mjs -> public/vendor/yjs/doc.js): Yjs, the deck <-> document mapping, and the
   IndexedDB persistence provider. Nothing here is loaded from a CDN. */
export * from './ydeck.js';
export { IndexeddbPersistence } from 'y-indexeddb';

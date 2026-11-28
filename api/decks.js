/* The deck API: one function, routed by the rewrite in vercel.json (/api/decks/:path* -> ?__path=). See lib/deckroutes.js. */
export { default } from '../lib/deckroutes.js';

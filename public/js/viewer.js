/* Public viewer boot: reads the deck the server embedded and plays it. */
import { createPlayer } from './player/player.js';
import { cleanDeck } from './player/schema.js';

// the server already validated this deck; validate again, because deck JSON is untrusted wherever it comes from
const deck = cleanDeck(JSON.parse(document.getElementById('deck').textContent), { assetUrl: (u) => /^(https?:\/\/|\/api\/a\/)/.test(u) });
const app = document.getElementById('app');
let tr = null, cur = 0;   // viewer analytics: see player/track.js (loaded once the deck is on screen)
const player = createPlayer(app, deck, { assetUrl: (id) => deck.assets[id].url, chrome: true, badge: true, onState: (st) => { cur = st.i; tr?.slide(st.i); } });
player.ready.then(() => { document.documentElement.dataset.ready = '1'; app.focus({ preventScroll: true }); import('./player/track.js').then((m) => m.startTracking(cur)).then((t) => { tr = t || null; }, () => {}); });
window.__player = player;

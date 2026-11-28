/* Public viewer boot: reads the deck the server embedded and plays it. */
import { createPlayer } from './player/player.js';
import { cleanDeck } from './player/schema.js';

// the server already validated this deck; validate again, because deck JSON is untrusted wherever it comes from
const deck = cleanDeck(JSON.parse(document.getElementById('deck').textContent), { assetUrl: (u) => /^(https?:\/\/|\/api\/a\/)/.test(u) });
const app = document.getElementById('app');
const player = createPlayer(app, deck, { assetUrl: (id) => deck.assets[id].url, chrome: true, badge: true });
player.ready.then(() => { document.documentElement.dataset.ready = '1'; app.focus({ preventScroll: true }); });
window.__player = player;

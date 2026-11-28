/* Statement-slide looks. Imported slides look like the uploaded pages; these only style the slides typed in the editor. */
export const PRESETS = [
  { name: 'Midnight', bg: '#0c0c0c', ink: '#f4f4f5', accent: '#33adff', font: 'Plus Jakarta Sans' },
  { name: 'Paper', bg: '#f3efe6', ink: '#16130f', accent: '#d9480f', font: 'Fraunces' },
  { name: 'Signal', bg: '#33adff', ink: '#04121c', accent: '#ffffff', font: 'Plus Jakarta Sans' },
  { name: 'Ember', bg: '#1a0d08', ink: '#fff4ea', accent: '#ff7a33', font: 'Space Grotesk' },
  { name: 'Forest', bg: '#0d1f17', ink: '#eaf5ee', accent: '#5cc976', font: 'Instrument Serif' },
];
export const DEFAULT_THEME = PRESETS[0];
export const FONTS = {
  'Plus Jakarta Sans': { weight: 800, css: 'Plus+Jakarta+Sans:wght@800' },
  Fraunces: { weight: 700, css: 'Fraunces:wght@700' },
  'Space Grotesk': { weight: 700, css: 'Space+Grotesk:wght@700' },
  'Instrument Serif': { weight: 400, css: 'Instrument+Serif' },
};

/* The theme a statement slide uses: its own, else the deck's. */
export const themeOf = (deck, slide) => ({ ...DEFAULT_THEME, ...(deck.theme || {}), ...(slide?.theme || {}) });

const loaded = new Set();
export function loadFont(family) {
  const f = FONTS[family];
  if (!f || loaded.has(family)) return Promise.resolve();
  loaded.add(family);
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = `https://fonts.googleapis.com/css2?family=${f.css}&display=swap`;
  document.head.appendChild(l);
  return document.fonts?.load(`${f.weight} 40px "${family}"`).catch(() => {}) ?? Promise.resolve();
}

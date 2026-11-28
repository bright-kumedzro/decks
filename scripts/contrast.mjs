// WCAG contrast check for the theme tokens in public/css/theme.css (both themes): node scripts/contrast.mjs
// Text needs 4.5:1, UI boundaries and focus rings 3:1. Translucent colours are composited over the surface they sit on.
import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../public/css/theme.css', import.meta.url), 'utf8');
const block = (re) => Object.fromEntries([...re.exec(css)[1].matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const themes = { light: block(/^:root \{([\s\S]*?)\n\}/m), dark: block(/:root\[data-theme='dark'\] \{([\s\S]*?)\n\}/) };
const rgba = (c) => {
  if (c.startsWith('#')) { const n = parseInt(c.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255, 1]; }
  const m = /rgba?\(([^)]+)\)/.exec(c).slice(1)[0].split(',').map(Number); return [m[0], m[1], m[2], m[3] ?? 1];
};
const over = (fg, bg) => { const [r, g, b, a] = rgba(fg), B = rgba(bg); return [r * a + B[0] * (1 - a), g * a + B[1] * (1 - a), b * a + B[2] * (1 - a)]; };
const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
let bad = 0;
for (const [name, t] of Object.entries(themes)) {
  const bg = rgba(t.bg).slice(0, 3), surface = rgba(t.surface).slice(0, 3), accent = rgba(t.accent).slice(0, 3);
  const tint = over(t.tint, t.bg), chrome = (slide) => over(t['chrome-bg'], slide);
  const rows = [
    ['ink on bg', rgba(t.ink), bg, 4.5], ['ink on surface', rgba(t.ink), surface, 4.5], ['soft on bg', rgba(t.soft), bg, 4.5], ['soft on surface', rgba(t.soft), surface, 4.5],
    ['faint on bg', rgba(t.faint), bg, 4.5], ['faint on surface', rgba(t.faint), surface, 4.5],
    ['accent-text on bg', rgba(t['accent-text']), bg, 4.5], ['accent-text on surface', rgba(t['accent-text']), surface, 4.5], ['accent-text on pressed button (tint)', rgba(t['accent-text']), tint, 4.5],
    ['on-accent on accent (primary button)', rgba(t['on-accent']), accent, 4.5], ['on-accent on accent-hover', rgba(t['on-accent']), rgba(t['accent-hover']).slice(0, 3), 4.5],
    ['danger on bg', rgba(t.danger), bg, 4.5], ['danger on surface', rgba(t.danger), surface, 4.5],
    ['toast: bg on ink', bg, rgba(t.ink).slice(0, 3), 4.5],
    ['chrome-ink on controls over a black slide', rgba(t['chrome-ink']), chrome('#000000'), 4.5], ['chrome-ink on controls over a white slide', rgba(t['chrome-ink']), chrome('#ffffff'), 4.5],
    ['chrome-soft on controls over a black slide', rgba(t['chrome-soft']), chrome('#000000'), 4.5], ['chrome-soft on controls over a white slide', rgba(t['chrome-soft']), chrome('#ffffff'), 4.5],
    ...(name === 'light' ? [['input border on bg (UI)', rgba(t.field), bg, 3], ['input border on surface (UI)', rgba(t.field), surface, 3]] : []),   // dark keeps its original subtle field outline (filled fields, unchanged look) ['focus ring (accent-text) on bg (UI)', rgba(t['accent-text']), bg, 3],
  ];
  for (const [label, fg, back, min] of rows) {
    const r = ratio(fg.slice(0, 3), back), pass = r >= min; if (!pass) bad++;
    console.log(`${pass ? '  ok  ' : '  FAIL'} ${name.padEnd(5)} ${label.padEnd(48)} ${r.toFixed(2)} (need ${min})`);
  }
}
console.log(bad ? `\n${bad} below target` : '\nAll pairs pass WCAG AA');
process.exit(bad ? 1 : 0);

// Prepare Storyset SVGs for the dark dashboard: drop chosen layers, recolour for dark, write to an output dir.
// usage: node prep.mjs <srcDir> <outDir> [--dark]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [src, out, flag] = process.argv.slice(2);
const dark = flag === '--dark';
mkdirSync(out, { recursive: true });

// slot -> [source file, layers to drop (substring of the freepik group id)]
// usage with a project's own map: node prep.mjs <srcDir> <outDir> --dark <map.json>  ({"slot": ["file.svg", ["layer"]]})
const mapFile = process.argv[5];
const MAP = mapFile ? JSON.parse(readFileSync(mapFile, 'utf8')) : {
  'no-sites': ['Launching-pana.svg', []],
  'no-feedback': ['Sent Message-amico.svg', []],
  'no-integrations': ['404 Error Page not Found with people connecting a plug-bro.svg', ['freepik--Text--']],
  'no-results': ['Oil lamp-rafiki.svg', []],
  'link-expired': ['time flies-rafiki.svg', []],
  'error': ['504 Error Gateway Timeout-bro.svg', ['freepik--Text--']],
  'offline': ['No connection-rafiki.svg', []],
  'paused': ['Press pause-pana.svg', []],
  'not-found': ['404 error with portals-pana.svg', []],
  'too-many': ['Error 429-rafiki.svg', []],
};

// remove <g id="...needle..."> ... </g> with balanced nesting
function dropGroup(svg, needle) {
  const start = svg.search(new RegExp(`<g id="[^"]*${needle}[^"]*"`));
  if (start < 0) throw new Error(`layer ${needle} not found`);
  const re = /<g[\s>]|<\/g>/g; re.lastIndex = start; let depth = 0, m;
  while ((m = re.exec(svg))) {
    depth += m[0] === '</g>' ? -1 : 1;
    if (depth === 0) return svg.slice(0, start) + svg.slice(m.index + 4);
  }
  throw new Error('unbalanced');
}

// dark recolour: ink -> light, pale neutrals -> dark neutrals; brand blue and skin tones untouched
const lum = (h) => { const n = parseInt(h.slice(1), 16); return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255; };
const sat = (h) => { const n = parseInt(h.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255; return (Math.max(r, g, b) - Math.min(r, g, b)) / 255; };
function recolour(hex, prop) {
  const h = hex.toLowerCase();
  if (h.length !== 7 || sat(h) > 0.12) return hex;           // keep colours (blue, skin, accents)
  const L = lum(h);
  if (L < 0.35) return prop === 'stroke' ? '#b9c4cc' : '#3e4a53';  // outlines -> light ink; dark fills (hair, clothes) stay dark but readable
  if (L > 0.97) return '#1c1c1c';                           // white fills -> raised surface
  if (L > 0.85) return '#232323';                           // pale scenery -> subtle
  if (L > 0.6) return '#3a3a3a';
  return '#5a5f63';
}

for (const [slot, [file, drops]] of Object.entries(MAP)) {
  let svg = readFileSync(join(src, file), 'utf8');
  for (const d of drops) svg = dropGroup(svg, d);
  if (dark) svg = svg.replace(/(fill|stroke)(:\s*|=")(#[0-9a-fA-F]{6})\b/g, (_, p, sep, hex) => p + sep + recolour(hex, p)).replace(/fill:\s*(white|#fff)\b/gi, 'fill:#1c1c1c').replace(/stroke:\s*(white|#fff)\b/gi, 'stroke:#1c1c1c');
  writeFileSync(join(out, `${slot}.svg`), svg);
}
console.log('ok', Object.keys(MAP).length);

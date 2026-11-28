/* An illustration in both colourings: the dark recolour (/img/illustrations/<slot>.svg) and the light original
   (/img/illustrations/light/<slot>.svg). CSS (theme.css) shows the one for the current theme; the hidden one is lazy, so it never loads. */
export function illo(slot, w, h, cls = 'illo') {
  const mk = (variant, src) => { const i = document.createElement('img'); i.className = `${cls} illo-${variant}`; i.src = src; i.alt = ''; i.loading = 'lazy'; i.width = w; i.height = h; return i; };
  const f = document.createDocumentFragment(); f.append(mk("dark", `/img/illustrations/${slot}.svg`), mk("light", `/img/illustrations/light/${slot}.svg`)); return f;
}

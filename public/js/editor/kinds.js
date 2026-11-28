/* Focus-step kinds as the editor shows them: a label, a one-line explanation and a small icon (static SVG strings from this file). */
const ico = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const KIND_INFO = {
  zoom: { label: 'Zoom', tip: 'The camera glides in on the box.', icon: ico('<circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l5 5M10.5 8v5M8 10.5h5"/>') },
  spotlight: { label: 'Spotlight', tip: 'Dims everything outside the box.', icon: ico('<rect x="3" y="3" width="18" height="18" rx="3" opacity=".35"/><rect x="8" y="8" width="8" height="8" rx="2" fill="currentColor"/>') },
  highlight: { label: 'Highlight', tip: 'A marker swipe over the box.', icon: ico('<path d="M4 17l9-9 4 4-9 9H4z"/><path d="M13 8l2-2 4 4-2 2M4 21h16" />') },
  circle: { label: 'Circle', tip: 'A hand-drawn ring draws itself around the box.', icon: ico('<path d="M12 4c5 0 8.5 3 8.2 7.2C19.8 16 16 19.5 11.5 19.3 7 19 3.6 15.6 4 11.4 4.3 7.6 7.6 4.6 12.4 4.7c1.6 0 3 .5 4 1.2"/>') },
  arrow: { label: 'Arrow', tip: 'An arrow swoops in and points at the box.', icon: ico('<path d="M4 5c7 0 12 4 14 12"/><path d="M13 14.5l5 3 2-5.5"/>') },
  blur: { label: 'Blur', tip: 'Everything except the box goes soft.', icon: ico('<rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="2 3" opacity=".5"/><rect x="8" y="8" width="8" height="8" rx="1.5"/>') },
  reveal: { label: 'Reveal', tip: 'The box starts covered and uncovers on this step.', icon: ico('<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M3.5 12h8.5" /><path d="M14 9.5l3 2.5-3 2.5" />') },
  magnify: { label: 'Magnify', tip: 'A round lens shows the box larger.', icon: ico('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/><path d="M9 11h4M11 9v4" />') },
};
export const KIND_ORDER = ['zoom', 'spotlight', 'highlight', 'circle', 'arrow', 'blur', 'reveal', 'magnify'];
export const NEW_KINDS = ['highlight', 'circle', 'arrow', 'blur', 'reveal', 'magnify'];
export const kindLabel = (k) => KIND_INFO[k]?.label || 'Unsupported step';

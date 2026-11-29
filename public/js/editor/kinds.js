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
  click: { label: 'Click', tip: 'A cursor glides to the box, presses, and a ripple spreads.', icon: ico('<path d="M8 4l10 8.5-4.6.7 2.6 5-2.2 1.1-2.6-5-3.2 3.4z"/><path d="M4.5 3.5l1.2 1.7M3 8l1.8.4M7.5 2.5L7.9 4.6" opacity=".7"/>') },
  pulse: { label: 'Pulse', tip: 'A radar ping: rings spread out from the box, then it settles.', icon: ico('<rect x="8.5" y="8.5" width="7" height="7" rx="1.5" fill="currentColor"/><rect x="5" y="5" width="14" height="14" rx="3.5" opacity=".7"/><rect x="2" y="2" width="20" height="20" rx="6" opacity=".35"/>') },
  underline: { label: 'Underline', tip: 'A marker line draws itself under the box.', icon: ico('<path d="M6 5v6a6 6 0 0012 0V5"/><path d="M3.5 20.5c4-1.4 8-1.7 17-.4" stroke-width="2.2"/>') },
  strike: { label: 'Strike', tip: 'A line strikes through the box: an old price, a "not this".', icon: ico('<path d="M7 7.5c.8-1.6 2.6-2.5 5-2.5 2.8 0 4.6 1.2 4.6 3.2M17 16c-.6 1.8-2.6 3-5.3 3-2.5 0-4.5-1-5.2-3"/><path d="M3 12.5c6-1 12.5-1.2 18-.2" stroke-width="2.2"/>') },
  box: { label: 'Box', tip: 'A hand-drawn rectangle draws itself around the box.', icon: ico('<path d="M4.5 5.5c5-.8 10-.8 15 .2l-.5 6.3.4 6.2c-5 .8-9.8 1-14.8.2L4.8 12z"/><path d="M4 6l3-1.3" />') },
  note: { label: 'Note', tip: 'A sticky note appears beside the box with your text.', icon: ico('<path d="M4 4h16v10l-6 6H4z"/><path d="M20 14h-6v6M8 9h8M8 13h4"/>') },
  stamp: { label: 'Stamp', tip: 'A rubber stamp slams onto the box: APPROVED, NEW, SOLD OUT.', icon: ico('<path d="M9 3h6v6l2.5 3H6.5L9 9z"/><path d="M5 15.5h14V19H5zM8 12v3.5M16 12v3.5"/>') },
  countup: { label: 'Count up', tip: 'A big number counts up over the box.', icon: ico('<path d="M3.5 18l5.5-6 4 3.5L20.5 6"/><path d="M15 5.5h5.5V11"/>') },
};
/* The picker groups the kinds by what they are for. The list order is the order the buttons appear in. */
export const KIND_GROUPS = [
  { name: 'Camera', kinds: ['zoom', 'magnify'] },
  { name: 'Attention', kinds: ['spotlight', 'blur', 'pulse', 'click'] },
  { name: 'Draw', kinds: ['highlight', 'circle', 'box', 'underline', 'strike', 'arrow'] },
  { name: 'Content', kinds: ['reveal', 'note', 'stamp', 'countup'] },
];
export const KIND_ORDER = KIND_GROUPS.flatMap((g) => g.kinds);
/* the kinds that are new in this version (they get a small "New" badge in the picker) */
export const NEW_KINDS = ['click', 'pulse', 'underline', 'strike', 'box', 'note', 'stamp', 'countup'];
/* the kinds that preview on the stage when picked or hovered: everything focus.js draws (zoom and spotlight have the camera and the dimming) */
export const PREVIEW_KINDS = KIND_ORDER.filter((k) => k !== 'zoom' && k !== 'spotlight');
/* the kinds with a text field of their own, what it is called, and how long it may be (the same limits as player/schema.js) */
export const KIND_TEXT = {
  note: { label: 'Note text', hint: 'Note text', max: 80, fallback: 'A quick note' },
  stamp: { label: 'Stamp text', hint: 'APPROVED', max: 24, fallback: 'APPROVED' },
};
export const kindLabel = (k) => KIND_INFO[k]?.label || 'Unsupported step';

/* Small stroke icons for UI buttons (no emoji: they render differently on every OS). */
export const svg = (d, size = 16) =>
  `<svg viewBox="0 0 20 20" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

export const ICON = {
  bell: svg('<path d="M5 14V9a5 5 0 0110 0v5l1.5 2h-13z"/><path d="M8.5 18h3"/>', 18),
  trash: svg('<path d="M3.5 5.5h13M8 5.5V3.5h4v2M5.5 5.5l.8 11h7.4l.8-11"/>', 18),
  clear: svg('<path d="M7 4h10v12H7l-5-6z"/><path d="M10 8l4 4M14 8l-4 4"/>', 18),
  eye: svg('<path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><circle cx="10" cy="10" r="2.5"/>'),
  eyeOff: svg('<path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><path d="M3 17L17 3"/>'),
  x: svg('<path d="M5 5l10 10M15 5L5 15"/>', 14),
  pencil: svg('<path d="M13.5 3.5l3 3L7 16H4v-3z"/>', 14),
  rearm: svg('<path d="M16 10a6 6 0 11-2-4.5"/><path d="M16 3v3.5h-3.5"/>', 14),
  chevRight: svg('<path d="M8 5l5 5-5 5"/>', 14),
  chevDown: svg('<path d="M5 8l5 5 5-5"/>', 14),
  external: svg('<path d="M8 4H4v12h12v-4M11 3h6v6M17 3l-8 8"/>', 14),
  layout1: svg('<rect x="3" y="3" width="14" height="14" rx="1.5"/>'),
  layout2: svg('<rect x="3" y="3" width="14" height="14" rx="1.5"/><path d="M10 3v14"/>'),
  layout4: svg('<rect x="3" y="3" width="14" height="14" rx="1.5"/><path d="M10 3v14M3 10h14"/>'),
  check: svg('<path d="M4 10.5l4 4 8-9"/>', 14),
};

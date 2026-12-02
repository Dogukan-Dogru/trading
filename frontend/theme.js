/* Console theme colours for canvas code (Lightweight Charts, drawings, sparklines).
 *
 * The tokens live in tokens.css / style.css as oklch(); canvas libraries want rgb, so each
 * token is resolved once through a 1x1 canvas. Change a colour in the CSS, not here.
 */

const cache = new Map();
const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

function resolve(name) {
  if (cache.has(name)) return cache.get(name);
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "rgb(128,128,128)";
  ctx.fillStyle = raw || "rgb(128,128,128)";
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  const rgb = [r, g, b];
  cache.set(name, rgb);
  return rgb;
}

/** A token as `rgb(...)`, or `rgba(...)` when an alpha is given. */
export function tok(name, alpha) {
  const [r, g, b] = resolve(name);
  return alpha == null ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}

/** A token as #rrggbb, for <input type="color"> values. */
export function hex(name) {
  return "#" + resolve(name).map((v) => v.toString(16).padStart(2, "0")).join("");
}

export const FONT_UI = '"Host Grotesk", ui-sans-serif, system-ui, sans-serif';
export const FONT_MEASURED = '"Atkinson Hyperlegible Mono", ui-monospace, monospace';

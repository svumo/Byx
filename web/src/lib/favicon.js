// The browser-tab icon in the accent colour, cropped tight to the artwork (a tab icon is 16-32px, so the full 64 box's padding would waste a third of it) with a heavier stroke so the curve stays smooth: the Byx mark (same shapes as public/icon.svg) as a data: SVG, swapped in whenever the accent or the theme changes.
// The static /icon.svg in index.html is only what shows until the script runs (and for browsers that ignore a swapped icon).
// The installed-app icons (apple-touch-icon, 192/512 PNGs) are files and keep the fixed brand colour: a browser reads those once.

const RING = "M43.57 48.11A19 19 0 1 1 43.57 15.89", CHEVRON = "M31 22L49 32L31 42";

/** The icon as a data: URL for a #rrggbb colour (anything else falls back to the brand colour, so a bad value can never inject markup). */
export function faviconHref(color) {
  const c = /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#c23b7a";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 8 48 48" fill="none" stroke="${c}" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"><path d="${RING}"/><path d="${CHEVRON}"/></svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

/** Points the page's <link rel="icon"> at the accent-coloured icon (creates the link if the page has none). */
export function setFavicon(doc, color) {
  try {
    let link = doc.querySelector('link[rel="icon"]');
    if (!link) { link = doc.createElement("link"); link.rel = "icon"; doc.head.appendChild(link); }
    link.type = "image/svg+xml"; link.href = faviconHref(color);
  } catch { /* no document or no head: the static icon stays */ }
}

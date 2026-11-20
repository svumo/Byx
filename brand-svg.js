"use strict";
// The Byx mark as markup, for the pages the server renders itself (unlock, security) before the console is loaded.
// Same shapes as public/brand/byx-mark.svg and web/src/lib/brand.js. These pages have their own colour tokens, so the mark keeps the fixed brand colour.
const MARK_IMG = '<img class="brandmark" src="/icon.svg" width="44" height="44" alt="Byx">';      // for the page behind the sign-in (/icon.svg is one of the files the gate serves before unlock)
/** THE RULE for the pages the server renders (unlock, security): every visible "Byx" is wrapped in <span class="byx"> (Space Grotesk Bold, see public/design/pages.css).
 *  Takes markup that is already escaped (or static), so it only adds the span. Titles, attributes and the manifest stay plain: the browser draws those. */
const byxHtml = (html) => String(html).replace(/\bbyx\b/gi, (m) => '<span class="byx">' + m + "</span>");
module.exports = { byxHtml, MARK_IMG, MARK_SVG: '<svg class="brandmark" viewBox="0 0 64 64" width="44" height="44" fill="none" stroke="#c23b7a" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Byx"><path d="M43.57 48.11A19 19 0 1 1 43.57 15.89"/><path d="M31 22L49 32L31 42"/></svg>' };

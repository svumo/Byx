// Inline stroke icons (24px grid). Built from constant strings below, never from user text, and parsed only by svgEl() (lib/dom.js), which checks them.
import { svgEl } from "./dom.js";
const P = {
  pin: '<path d="M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6zM12 15v5"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8M10 12h4"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  minus: '<path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  zoom: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4M8 11h6M11 8v6"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  flow: '<g stroke-width="1.4"><circle cx="5.5" cy="5" r="2.2"/><circle cx="18.5" cy="12" r="2.2"/><circle cx="5.5" cy="19" r="2.2"/><path d="M7.7 5h5.3a3.3 3.3 0 013.3 3.3v1.5M7.7 19h5.3a3.3 3.3 0 003.3-3.3v-1.5"/></g>',
  server: '<rect x="4" y="4" width="16" height="6" rx="1.5"/><rect x="4" y="14" width="16" height="6" rx="1.5"/><path d="M8 7h.01M8 17h.01"/>',
  desktop: '<g stroke-width="1.4"><rect x="2.5" y="4" width="19" height="12.5" rx="1.6"/><path d="M12 16.5V20M8 20.5h8"/></g>',
  laptop: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M2.5 19h19"/>',
  stack: '<path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5"/>',
  folders: '<path d="M7 9a2 2 0 012-2h3l2 2h5a2 2 0 012 2v7a2 2 0 01-2 2H9a2 2 0 01-2-2z"/><path d="M3 16V6a2 2 0 012-2h4l2 2"/>',
  tasks: '<g stroke-width="1.4"><path d="M10 6h11M10 12h11M10 18h11"/><path d="M3.5 6l1.5 1.5 2.5-2.5M3.5 12l1.5 1.5 2.5-2.5M3.5 18l1.5 1.5 2.5-2.5"/></g>',
  brain: '<g stroke-width="1.4"><path d="M12 4a3.2 3.2 0 00-6 1.6A3.2 3.2 0 003.4 10.4 3.4 3.4 0 005 16.6 3.3 3.3 0 0012 19.8M12 4a3.2 3.2 0 016 1.6 3.2 3.2 0 012.6 4.8 3.4 3.4 0 01-1.6 6.2A3.3 3.3 0 0112 19.8M12 4v15.8"/><path d="M8.5 9.5a2.2 2.2 0 012 1.8M15.5 9.5a2.2 2.2 0 00-2 1.8"/></g>',
  tab: '<rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18M8 6V4h8v2"/>',
  book: '<g stroke-width="1.4"><rect x="3.5" y="2.5" width="3.6" height="19" rx=".9"/><rect x="9.3" y="2.5" width="3.6" height="19" rx=".9"/><path d="M15.2 4.3l2.6-.7a.9.9 0 011.1.6l4.2 16a.9.9 0 01-.6 1.1l-2.6.7a.9.9 0 01-1.1-.6l-4.2-16a.9.9 0 01.6-1.1z"/></g>',      // two tall books and one leaning, thin lines (the old one read heavy at 20 px)
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
  file: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  cap: '<path d="M2.5 9L12 4.5 21.5 9 12 13.5z"/><path d="M6.5 11.5V16c3 2.5 8 2.5 11 0v-4.5M21.5 9v5"/>',
  folder: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>',
  bolt: '<path d="M13 3L5 13h6l-1 8 8-10h-6z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/>',
  warn: '<path d="M12 4L2.5 20h19z"/><path d="M12 10v4.5M12 17.5h.01"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21M9 21h6"/>',
  clip: '<path d="M21 12l-8.5 8.5a5 5 0 01-7-7L14 5a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L15 8"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  foldAll: '<path d="M7 4l5 5 5-5M7 20l5-5 5 5"/>', unfoldAll: '<path d="M7 9l5-5 5 5M7 15l5 5 5-5"/>',
  layout: '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M12 4v16M4 12h16"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  panel: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M15 5v14"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>', sidebar: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14"/>',  check: '<path d="M5 12l5 5 9-10"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M18 11c0 4-6 3-12 6"/>',
  term: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 10l3 2-3 2M12 15h5"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  dots: '<path stroke-width="3" d="M5 12h.01M12 12h.01M19 12h.01"/>',
  grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/>',
  swap: '<path d="M7 4L3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7"/>',
  refresh: '<path d="M20 11a8 8 0 00-14.9-3M4 5v4h4M4 13a8 8 0 0014.9 3M20 19v-4h-4"/>',
  // the steps of a chat's jobs, one per kind of work (lib/activityRows.js): thinner lines
  'act-edit': '<g stroke-width="1.35"><path d="M4 20l1-4L16 5l3 3L8 19z"/></g>',
  'act-read': '<g stroke-width="1.35"><path d="M2.5 12C4.8 7.9 8.1 5.8 12 5.8s7.2 2.1 9.5 6.2c-2.3 4.1-5.6 6.2-9.5 6.2S4.8 16.1 2.5 12z"/><circle cx="12" cy="12" r="2.9"/></g>',
  'act-find': '<g stroke-width="1.35"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></g>',
  'act-run': '<g stroke-width="1.35"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 10l3 2-3 2M12 15h5"/></g>',
  'act-mcp': '<g stroke-width="1.35"><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4"/></g>',
  'act-web': '<g stroke-width="1.35"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 2.5 14.5 0 17M12 3.5c-2.5 2.5-2.5 14.5 0 17"/></g>',
  'act-agent': '<g stroke-width="1.35"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c1-4 4-6 7-6s6 2 7 6"/></g>',
  'act-other': '<g stroke-width="1.35"><path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.6"/></g>',
};

/** Is there an icon of this name? An own name only: "constructor" or "__proto__" is not an icon. */
export const hasIcon = (name) => Object.prototype.hasOwnProperty.call(P, name);
export function icon(name, size = 16) {
  const shapes = hasIcon(name) ? P[name] : "";
  return svgEl("", size, "0 0 24 24", shapes, ' fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"');
}

# Design system for Byx

Byx uses its own design system, drawn from the redesign concept: calm warm surfaces (light `#f4f3ef`, dark `#0c0d10`), near-black ink, the Byx green as the accent, Inter + JetBrains Mono, dark first with Light and System in Settings. The name "Byx" is set in Space Grotesk Bold.

- The v2 console (`web/`) is the reference: `web/src/tokens.css` holds every colour, type, spacing, radius and shadow token in its three palettes (dark, light, and the no-script system fallback), the global scrollbar rules and the focus ring. It is the only stylesheet with colour values (`test/v2-theme.test.js`).
- The console's other stylesheets are split by area, imported by `web/src/main.js` in cascade order: `components.css` (shared primitives), then `shell.css`, `sidebar.css`, `chat.css`, `composer.css`, `details.css`, `split.css`, `newchat.css`, `fleet.css`, `library.css`, `memory.css`, `settings.css`, `states.css`, `web.css`. A later file wins a tie, so a rule that overrides another area's rule at the same specificity goes in the later file.
- `web/src/lib/accent.js` is the accent engine: six presets (Green, Blue, Violet, Orange, Teal, Rose), any other saved colour shows as Custom. The Green preset has an explicit light value (`#1b8046` with white text, links `#187440`); other accents are darkened until white text on them has 4.5:1. Status colours never come from the accent.
- `byx-design-system/` here is the reference kit for mocks: start with its `README.md` and `SKILL.md`, then `colors_and_type.css` (tokens, light and dark, plus the `.ds-*` component classes) and `preview/*.html` (open in a browser to see each piece).
- `public/design/tokens.css` is the copy the server-rendered `/unlock` and `/2fa` pages load. It still carries the older values until the redesign's R20 moves those pages; change it there, not here.
- Fonts: `byx-design-system/fonts/` (woff2, SIL OFL 1.1). At runtime they are served from `public/fonts/`, so the app needs no network.

## How it is wired in Byx
- `public/design/tokens.css`, `pages.css` and `theme.js`: the server-rendered `/unlock` and `/2fa` pages and the pre-paint theme (the CSP forbids inline script).
- The v2 console (`web/`) has its own tokens in `web/src/tokens.css`; `lib/theme.js` sets `data-theme` and the browser chrome colour (`--bg0`) before the first paint.
- Theme: a stored choice wins, a new visitor follows the OS.
- `test/design-tokens.test.js` enforces: no hex or `rgb()` outside the token files, no em dashes, every `var(--x)` defined, the security pages' CSP lets them load their CSS and fonts. `test/v2-redesign-tokens.test.js` checks the palette values and that every text pair is 4.5:1 in both themes.

## Rules
1. The accent is for actions, selection and links: primary buttons are **accent-filled** with `--on-acc` text (white on the darker light green, ink on the bright dark green). Links, accent text and the focus ring use `--accl`.
2. Status colours are fixed and never come from the accent: running green, idle grey, needs you amber, failed red, ready blue. Each has a tint to sit on (`--accbg`, `--warnbg`, `--errbg`, `--infobg`).
3. Radii: buttons and fields 8px (`--r-s`), cards and callouts 12px (`--r-m`), sheets and the composer 14px (`--r-l`), pills, tags and switches fully round (`--r-pill`), kbd and tiny tags 4px (`--r-xs`).
4. A project colour is a small square (8px, radius 2px), never a circle (circles are status): `--proj` by default, the picker's eight `--pc1`..`--pc8`, 3:1 or more on the cards in their theme.
5. Inter for text; JetBrains Mono for anything that names a thing: paths, ids, commands, model names, terminal ids, keys. Tabular numbers for counts, times and metrics. The type tokens are `--t-cap` to `--t-hero` in `web/src/tokens.css`.
6. Every text pair has 4.5:1 contrast (WCAG AA) in both themes; the light palette has small nudges from the concept where it fell short (`--tx3`, `--accl`, `--live`, `--warn`, `--err`).
7. No background grids or gradient text. Hairline borders; two shadows (`--sh-pop` for popovers and menus, `--sh-sheet` for sheets and dialogs). Thin token-coloured scrollbars everywhere.
8. No em dashes (U+2014) in user-facing text. The name "Byx" is always Space Grotesk Bold (`byxText` / `byxHtml`; `test/v2-byx-rule.test.js` enforces it).
9. Styling only: keep props, element ids, event handlers and API calls.

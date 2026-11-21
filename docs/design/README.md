# Design system for Byx

Byx uses its own design system: white surfaces, pure-black ink, one thin green `#2bd373`, capsule controls, Inter + JetBrains Mono, light by default, dark opt-in. The name "Byx" is set in Space Grotesk Bold.

- `byx-design-system/` here is the reference: start with its `README.md` and `SKILL.md`, then `colors_and_type.css` (every token, light and dark, plus the `.ds-*` component classes) and `preview/*.html` (open in a browser to see each piece).
- `public/design/tokens.css` is the copy the app serves: the same values, with font paths that point at `/fonts/`. If a value changes, change both files.
- Fonts: `byx-design-system/fonts/` (woff2, SIL OFL 1.1). At runtime they are served from `public/fonts/`, so the app needs no network.

## How it is wired in Byx
- `public/design/tokens.css`, `pages.css` and `theme.js`: the server-rendered `/unlock` and `/2fa` pages and the pre-paint theme (the CSP forbids inline script).
- The v2 console (`web/`) has its own tokens in `web/src/tokens.css`.
- Theme: a stored choice wins, a new visitor is `auto` (follows the OS).
- `test/design-tokens.test.js` enforces: no hex or `rgb()` outside the token files, no em dashes, every `var(--x)` defined, the security pages' CSP lets them load their CSS and fonts.

## Rules
1. One green only (`--accent` / `--status-online`), used thin: ticks, status dots, rings. Buttons, focus ring, toggles and text are ink. No other greens, ramps or gradients.
2. Primary actions are solid black capsules (white on near-black in dark). The confirm/Approve style is an ink outline, never a green fill.
3. Buttons, inputs and pills are fully round (999px); cards 14px; nav rows 10px.
4. Inter for text; JetBrains Mono for anything that names a thing: paths, ids, commands, model names, tokens, durations, terminal output. Tabular numbers for metrics.
5. No background grids or gradient text. Hairline borders, very soft shadows.
6. No em dashes (U+2014) in user-facing text. The name "Byx" is always Space Grotesk Bold (`byxText` / `byxHtml`; `test/v2-byx-rule.test.js` enforces it).
7. Styling only: keep props, element ids, event handlers and API calls.

---
name: byx-design
description: Use this skill to generate interfaces and assets in the Byx look (white surfaces, pure-black ink, one thin green, capsule controls) for production code, throwaway prototypes or static design mocks.
user-invocable: true
---

# Byx design skill

Byx is a web remote control for your own Claude Code terminals. The look is **white surfaces, pure-black ink and one thin green (`#2bd373`)**, with capsule-shaped controls, plain surfaces (no background grid), Inter for text and JetBrains Mono for anything that names a thing (paths, ids, commands, model names). Light is the default; dark is opt-in via `data-theme="dark"`.

The green is the only green. Use it thin (ticks and status dots only; the Approve button, focus ring, toggles and text are ink). Chips, tints and fills are neutral. Never add other greens, ramps or gradients.

## Read before designing

1. `README.md`: principles, colour and type tokens, components, logo, voice.
2. `colors_and_type.css`: every token, light and dark, plus the `.ds-*` component classes.
3. `preview/*.html`: open them in a browser to see each colour, type rule and component rendered.

## Workflow

For visual artifacts (mocks, throwaway prototypes):
- Import `colors_and_type.css`; it declares Inter and JetBrains Mono from the bundled `fonts/` folder, so keep that folder next to it.
- Copy the mark from `assets/`. Reuse the `.ds-*` classes (`.ds-btn--primary`, `.ds-pill`, `.ds-card`, `.ds-input`) rather than reinventing them.
- Output static HTML for the person to view.

For production code in this repository:
- The served tokens are `public/design/tokens.css` (security pages) and `web/src/tokens.css` (the v2 console). Preserve existing props, element ids, event handlers and API calls: this is styling, not a rewrite.

## Rules to keep

- The name "Byx" is always set in Space Grotesk Bold: `byxText()` in `web/src`, `byxHtml()` in the server-rendered pages.
- No em dashes (U+2014) in user-facing text; use a comma, colon, full stop or brackets.
- Primary buttons are solid black capsules; the Approve button is an ink outline, never a green fill.
- Known issue: `.ds-btn` has no disabled style.

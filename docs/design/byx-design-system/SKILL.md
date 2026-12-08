---
name: byx-design
description: Use this skill to generate interfaces and assets in the Byx look (calm warm surfaces, near-black ink, the Byx green as the accent, 8px buttons) for production code, throwaway prototypes or static design mocks.
user-invocable: true
---

# Byx design skill

Byx is a web remote control for your own Claude Code terminals. The look is **calm warm surfaces, near-black ink and the Byx green as the accent**: primary buttons are accent-filled (ink on `#2bd373` in dark, white on `#1b8046` in light), buttons and fields 8px, cards 12px, sheets 14px, pills fully round, plain surfaces (no background grid), Inter for text and JetBrains Mono for anything that names a thing (paths, ids, commands, model names). Dark and light both ship; `data-theme` picks one.

The accent marks actions, selection and links. Status colours (running green, idle grey, needs you amber, failed red, ready blue) are fixed and never come from the accent.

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
- The served tokens are `web/src/tokens.css` (the v2 console, the reference) and `public/design/tokens.css` (security pages, older values until the redesign's R20). Preserve existing props, element ids, event handlers and API calls: this is styling, not a rewrite.

## Rules to keep

- The name "Byx" is always set in Space Grotesk Bold: `byxText()` in `web/src`, `byxHtml()` in the server-rendered pages.
- No em dashes (U+2014) in user-facing text; use a comma, colon, full stop or brackets.
- Primary buttons (Approve too) are accent-filled with the accent's text colour; destructive actions use the warning tint and stay two-step.
- Known issue: `.ds-btn` has no disabled style.

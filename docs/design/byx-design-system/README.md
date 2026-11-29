# Byx design system

> **Calm warm surfaces, near-black ink, the Byx green as the accent.** A quiet UI for a web remote control of your own Claude Code terminals.

This folder holds the design tokens, the bundled fonts, the Byx mark and a few static preview cards for mocks. The v2 console's real tokens are in `web/src/tokens.css` (the redesign concept's values); `public/design/tokens.css` (the unlock and 2fa pages) keeps its older values until the redesign's R20.

---

## Where things live

| What | Path | Role |
|---|---|---|
| Tokens | [`colors_and_type.css`](colors_and_type.css) | Every token, light and dark, plus the `.ds-*` component classes, following `web/src/tokens.css`; its `@font-face` blocks point at the bundled fonts. |
| Fonts | [`fonts/`](fonts/) | Inter and JetBrains Mono (woff2, SIL OFL 1.1), declared in `colors_and_type.css`. |
| Logo files | [`assets/`](assets/) | The Byx mark and the app icon (copies of `public/brand/`). |
| Preview cards | [`preview/`](preview/) | Static HTML, one idea per card: brand mark, light and dark theme, neutrals, the single green, status colours, type scale, mono and metrics, buttons, inputs and pills, radii and shadows. `_card.css` is shared chrome, not a card. |

The previews load `colors_and_type.css` and nothing else, so they open straight from disk.

---

## Principles

1. **Quiet by default.** Warm off-white (or near-black) surfaces, near-black ink, hairline borders, soft shadows. Colour is the exception.
2. **The accent is the Byx green.** It marks actions, selection and links: the bright `#2bd373` in dark (ink text on it), the logo's darker `#1b8046` in light (white text on it), links and the focus ring `#187440` on light. Status colours (running, idle, needs you, failed, ready) never come from the accent.
3. **Radii.** Buttons and fields 8px (`--radius-sm`), cards 12px (`--radius`), sheets 14px (`--radius-lg`), pills and tags fully round (`--radius-pill`).
4. **Primary actions are accent-filled.** `.ds-btn--primary` (and `.ds-btn--accent`, the Approve button) is the accent with its text colour (`--accent-deep`), 600 12.5px.
5. **No background grids or gradient text.** Surfaces are plain.
6. **Plain type.** Inter for text, JetBrains Mono for anything that names a thing (paths, ids, commands, model names, durations). The name "Byx" is always set in Space Grotesk Bold (the `.byx` class).

---

## Colour

| Group | Tokens |
|---|---|
| Surfaces | `--bg-base`, `--bg-canvas`, `--bg-tinted`, `--surface`, `--surface-raised`, `--surface-sunken`, `--surface-elevated`, `--pill-neutral`, `--pill-neutral-hover` |
| Borders | `--border-subtle`, `--border`, `--border-strong` |
| Ink | `--text-primary`, `--text-secondary`, `--text-muted`, `--text-faint`, `--text-inverse`, `--text-success`, `--text-danger`, `--text-warn` |
| Accent | `--accent`, `--accent-strong`, `--accent-deep`, `--accent-tint`, `--accent-tint-2`, `--accent-glow` |
| Status | `--status-online` (the green), `--status-warning`, `--status-error`, `--status-info`, `--status-inactive`, each with a `-bg` tint |

Success text is ink: the running green lives in the dot or pill beside it. Set `data-theme="dark"` on `<html>` for the dark theme; the same names re-map to near-black surfaces and light ink.

## Typography

Inter (100 to 900) for UI and body, JetBrains Mono (100 to 800) for code and metrics. Scale tokens: `--type-display`, `--type-h1`, `--type-h2`, `--type-h3`, `--type-body`, `--type-body-s`, `--type-label`, `--type-metric`, `--type-mono`, `--type-mono-s`. Tracking: `--track-tight`, `--track-snug`, `--track-wide`.

## Space, shape, depth, motion

Space is a 4px base (`--space-1` to `--space-32`). Radii: `--radius-xs` 4, `--radius-sm` 8, `--radius` 12, `--radius-lg` 14, `--radius-xl` 20, `--radius-pill` 999. Shadows: `--shadow-card`, `--shadow-pop`, `--shadow-button`; `--ring-focus` is the focus ring (a gap, then the accent's link colour). Motion: `--ease-swift`, `--ease-standard`, `--dur-fast`, `--dur-base`, `--dur-slow`.

## Components

Plain CSS classes in the token file: `.ds-btn` (`--primary`, `--secondary`, `--outline`, `--ghost`, `--accent`), `.ds-icon-btn`, `.ds-input`, `.ds-pill`, `.ds-dot` (`--pulse`), `.ds-card`, `.ds-label`, `.ds-metric`, `.ds-nav-item` (`.is-active`).

## Logo

The mark is a ring with a prompt chevron inside. `assets/byx-mark.svg` is the bare mark (a white ring and the green chevron) and `assets/byx-app-icon.svg` is the app icon: the same mark on a transparent background, cropped tighter. Byx Desktop's icons in `desktop/src-tauri/icons` are generated from it (`cd desktop && npx tauri icon src-tauri/icons/app-icon.svg`). Next to the mark, the name is set in Space Grotesk Bold (`public/fonts/SpaceGrotesk-variable.woff2`).

## Voice and copy

- Plain, calm, specific. Say what was found and what will change before asking for approval.
- No em dashes (U+2014) in user-facing text. Use a comma, colon, full stop or brackets. `test/design-tokens.test.js` enforces this.
- Icons are simple line icons (2px stroke, round caps, `currentColor`).

## Known issues

- `.ds-btn:disabled` is not defined, so a disabled `.ds-btn` looks like an enabled one. (`.ds-input:disabled` is styled.) Add your own treatment, for example reduced opacity and `cursor: not-allowed`.

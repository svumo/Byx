# Byx design system

> **White surfaces, pure-black ink, one thin green.** A calm, capsule-shaped UI for a web remote control of your own Claude Code terminals.

This folder holds the design tokens, the bundled fonts, the Byx mark and a few static preview cards. The tokens the app really serves are in `public/design/tokens.css` (the same values, with font paths that point at `/fonts/`). The v2 console in `web/` keeps its own token file in `web/src/tokens.css`.

---

## Where things live

| What | Path | Role |
|---|---|---|
| Tokens | [`colors_and_type.css`](colors_and_type.css) | Every token, light and dark, plus the `.ds-*` component classes. Same values as `public/design/tokens.css`; its `@font-face` blocks point at the bundled fonts. |
| Fonts | [`fonts/`](fonts/) | Inter and JetBrains Mono (woff2, SIL OFL 1.1), declared in `colors_and_type.css`. |
| Logo files | [`assets/`](assets/) | The Byx mark and the app icon (copies of `public/brand/`). |
| Preview cards | [`preview/`](preview/) | Static HTML, one idea per card: brand mark, light and dark theme, neutrals, the single green, status colours, type scale, mono and metrics, buttons, inputs and pills, radii and shadows. `_card.css` is shared chrome, not a card. |

The previews load `colors_and_type.css` and nothing else, so they open straight from disk.

---

## Principles

1. **Quiet by default.** White surfaces, near-black ink, hairline borders, very soft shadows. Colour is the exception.
2. **One green: `#2bd373`.** Use it thin: ticks and status dots only. Buttons (including Approve), the focus ring, toggles and text are ink, never green. Chips, tints and fills are neutral. Do not add other greens, ramps or gradients.
3. **Capsules.** Buttons, inputs and pills use a fully rounded (`999px`) radius. Cards use 14px (`--radius-lg`) and nav items 10px (`--radius`).
4. **Primary actions are black.** `.ds-btn--primary` is a solid black capsule with white text (white on near-black in dark). `.ds-btn--accent` is the Approve button: an ink outline, not a green fill.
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

Success text is ink, not green: green lives in the dot or tick beside it. Set `data-theme="dark"` on `<html>` for the dark theme; the same names re-map to near-black surfaces and light ink.

## Typography

Inter (100 to 900) for UI and body, JetBrains Mono (100 to 800) for code and metrics. Scale tokens: `--type-display`, `--type-h1`, `--type-h2`, `--type-h3`, `--type-body`, `--type-body-s`, `--type-label`, `--type-metric`, `--type-mono`, `--type-mono-s`. Tracking: `--track-tight`, `--track-snug`, `--track-wide`.

## Space, shape, depth, motion

Space is a 4px base (`--space-1` to `--space-32`). Radii: `--radius-xs` 4, `--radius-sm` 6, `--radius` 10, `--radius-lg` 14, `--radius-xl` 20, `--radius-pill` 999. Shadows: `--shadow-card`, `--shadow-pop`, `--shadow-button`; `--ring-focus` is the neutral focus ring. Motion: `--ease-swift`, `--ease-standard`, `--dur-fast`, `--dur-base`, `--dur-slow`.

## Components

Plain CSS classes in the token file: `.ds-btn` (`--primary`, `--secondary`, `--outline`, `--ghost`, `--accent`), `.ds-icon-btn`, `.ds-input`, `.ds-pill`, `.ds-dot` (`--pulse`), `.ds-card`, `.ds-label`, `.ds-metric`, `.ds-nav-item` (`.is-active`).

## Logo

The mark is a ring with a prompt chevron inside. `assets/byx-mark.svg` is the bare mark in the brand colour and `assets/byx-app-icon.svg` is the app icon (the mark in white on a brand-colour tile). Next to the mark, the name is set in Space Grotesk Bold (`public/fonts/SpaceGrotesk-variable.woff2`).

## Voice and copy

- Plain, calm, specific. Say what was found and what will change before asking for approval.
- No em dashes (U+2014) in user-facing text. Use a comma, colon, full stop or brackets. `test/design-tokens.test.js` enforces this.
- Icons are simple line icons (2px stroke, round caps, `currentColor`).

## Known issues

- `.ds-btn:disabled` is not defined, so a disabled `.ds-btn` looks like an enabled one. (`.ds-input:disabled` is styled.) Add your own treatment, for example reduced opacity and `cursor: not-allowed`.

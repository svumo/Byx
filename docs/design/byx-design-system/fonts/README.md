# Bundled fonts

Two variable fonts, bundled so the design system renders correctly without any network access. `../colors_and_type.css` declares them with `@font-face` and relative paths. The app serves copies from `public/fonts/` (together with Space Grotesk, used for the name Byx).

| File | Family | Weights | Source |
|---|---|---|---|
| `Inter-variable.woff2` | Inter | 100 to 900 | Google Fonts (latin subset) |
| `JetBrainsMono.woff2` | JetBrains Mono | 100 to 800 | Google Fonts (latin subset) |

## Licence

Inter (Copyright The Inter Project Authors) and JetBrains Mono (Copyright The JetBrains Mono Project Authors) are both licensed under the **SIL Open Font License 1.1**, which allows bundling and redistribution. Full texts: https://openfontlicense.org and the upstream repositories (rsms/inter, JetBrains/JetBrainsMono).

These are latin subsets: they cover English and most western European text but not Cyrillic, Greek or Vietnamese.

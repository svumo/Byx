# Third-party notices

Byx is released under the MIT licence (see [LICENSE](LICENSE)). It uses the third-party software and fonts listed here. Each keeps its own licence and copyright.

Transitive dependencies (packages that the packages below depend on) are not listed one by one. Run `npm ls --all` to see them, and read the licence files inside `node_modules` for the exact terms.

## Runtime dependencies (installed with npm)

| Package | Version | Licence | Notes |
|---|---|---|---|
| @lydell/node-pty | 1.2.0-beta.18 | MIT | Pseudo-terminal bindings, a packaged build of node-pty (Microsoft and contributors) |
| @xterm/headless | 5.5.0 | MIT | Copyright the xterm.js authors |
| web-push | 4.0.0 | MPL-2.0 | Copyright 2015 Marco Castelluccio. See below |
| ws | 8.x | MIT | Copyright the ws authors and contributors |

### web-push (MPL-2.0)

web-push is licensed under the Mozilla Public License 2.0. Byx uses it **unmodified**, installed from npm. Byx does not copy any of its source into this repository. The source code of web-push is available at:

- npm: https://www.npmjs.com/package/web-push
- GitHub: https://github.com/web-push-libs/web-push

The full licence text is at https://www.mozilla.org/MPL/2.0/ and ships inside the installed package (`node_modules/web-push/LICENSE`). The MPL applies to web-push's own files only. It does not change the licence of Byx's code.

## Vendored files (copied into this repository)

| File | Licence | Notes |
|---|---|---|
| `public/vendor/xterm/xterm.js`, `public/vendor/xterm/xterm.css`, `public/vendor/xterm/addon-fit.js` | MIT | Copyright the xterm.js authors (https://github.com/xtermjs/xterm.js). The version is not recorded in the vendored files |
| `vendor/qrcode-generator.js` | MIT | Copyright 2009 Kazuhiko Arase. "QR Code" is a registered trademark of Denso Wave Incorporated |

## Fonts

| Font | Licence | Copyright holder |
|---|---|---|
| Inter | SIL Open Font License 1.1 | The Inter Project Authors |
| JetBrains Mono | SIL Open Font License 1.1 | The JetBrains Mono Project Authors |
| Space Grotesk | SIL Open Font License 1.1 | The Space Grotesk Project Authors |

The font files are served unmodified as woff2 files (for example under `public/fonts/`). The full text of the OFL 1.1 is at the bottom of this file.

## Build-time tools (not shipped)

These are used only to build the web console (`npm run web:build`). Their code is not part of what Byx serves or distributes. They are listed for completeness.

| Package | Licence |
|---|---|
| vite (8.x) | MIT |
| lightningcss | MPL-2.0 |

Other build-time packages are listed in `web/package-lock.json`.

## Design system

The Byx design system in `docs/design/byx-design-system/` (colours, type scale, components, the Byx mark) is the author's own work. It is released under this repository's MIT licence, like the rest of the code. (The fonts that come with it keep the licences above.)

## Trademarks

"Claude" and "Anthropic" are trademarks of Anthropic, PBC. "Tailscale" is a trademark of Tailscale Inc. "QR Code" is a registered trademark of Denso Wave Incorporated. Byx is not affiliated with any of them. Names are used only to describe what Byx works with.

---

## MIT licence (the form used by the MIT-licensed items above)

Copyright (c) the copyright holders named for each item above

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---

## SIL Open Font License, Version 1.1

The three fonts above are distributed under this licence. Their copyright notices:

- Copyright 2020 The Inter Project Authors (https://github.com/rsms/inter)
- Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)
- Copyright 2020 The Space Grotesk Project Authors (https://github.com/floriankarsten/space-grotesk)

This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is copied below, and is also available with a FAQ at https://openfontlicense.org

```
-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

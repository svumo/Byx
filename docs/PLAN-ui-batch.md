# pi-web bug-fix batch — plan

## Context

Five fixes from the user's screenshots of the running app (repo `~/Documents/github/pi-web` = source of truth; deployed copy at `~/pi-web` serves the built `public/v2`):

1. **"+" button too big** — sidebar PROJECTS rows: the per-project "New chat" `+` (appears on hover, replacing the chat-count number) renders as a heavy filled square. Make it the visual size/weight of the count numbers.
2. **Image lightbox everywhere + real chat thumbnails** — clicking any image preview (composer chips, quick-change shots, run-detail before/after, task previews — plus thumbnails in chat history, which don't exist yet) opens a full-screen supersized overlay with zoom.
3. **Server ⓘ on hover** — sidebar SERVERS rows show an info button on hover; click opens that server's details.
4. **MCP servers: sort + GitHub setup** — Library → MCP list is unsorted; `github` shows "Needs setup — Missing GITHUB_MCP_TOKEN". User chose the **headersHelper** approach.
5. **GLM usage costs** — answered in chat (≈$8 lifetime: glm-5.3 ≈$7.9, flash ≈$0.03 at Z.ai list rates). Small code fix so usage estimates price GLM instead of $0/unpriced.
6. **Terminal take-over (new, 2026-11-19)** — when a Claude session running OUTSIDE pi-web is detected (someone SSHed into a server and ran `claude`, or a local terminal), the app should let you take it over from the Library/Terminal view, with two-way sync: view it live AND write to it from both pi-web and the original terminal, staying in sync.

Stack: vanilla JS ES modules + Vite (web/), DOM via `h()` (`web/src/lib/dom.js`), plain CSS. Backend Node CommonJS. `npm test` (node:test), `npm run web:build`, deploy via `scripts/deploy.ps1`.

## Item 1 — Sidebar "+" button right-sized (CSS only)

- `.pl` in `web/src/ui/sidebar.js:80`, CSS `web/src/app.css:49-52`: 28×28 filled `var(--bg3)` square, swaps with `.pc` count (28px slot, 12px text) on `.ph:hover`; 44×44 on touch (`app.css:188,198`).
- Restyle `.pl` to the ghost pattern already used by `.sb-plus` (`app.css:216-219`): `background: none; color: var(--tx3);` hover `background: var(--bg3); color: var(--tx);`. Same footprint as the number slot, no filled box. Touch/mobile 44px rules untouched.

## Item 2 — Lightbox + chat image thumbnails

### 2a. Shared lightbox — new `web/src/ui/lightbox.js`

- `openLightbox(src, { alt })` → `{ close }`. Full-viewport `.lb` scrim (z-60, above scrim z-40 and menu z-50), borderless stage, dark backdrop; `<img role="dialog" aria-modal>`.
- Zoom: wheel toward pointer (`preventDefault`, non-passive), −/+ buttons, % label, double-click 1↔2.5, reset; pan via pointer capture when z>1 (`touch-action:none`, cursor grab/grabbing); pinch via two pointers. Close: ×, Esc, scrim-click. Controls 44×44 always.
- Focus management: remember `activeElement`, focus Close on open, restore on close.
- **Gotcha:** both lightbox and `modal()` listen capture-phase keydown on document — when a lightbox opens from inside a modal (run detail), Esc would close both. `e.stopPropagation()` in the lightbox's handler (and scrim pointerdown) fixes it.
- CSP is `img-src 'self' data:` (`server.js:240`) — only data: and same-origin srcs; **never `blob:`/`createObjectURL`**. CSS into `web/src/components.css`.
- Wire all sites; **keep `href` where it exists (middle-click/new-tab still works), `preventDefault` only on plain left-click**:
  - composer chips `web/src/ui/composer.js:34` (covers newChat/newTask/termView via reuse; × remove untouched)
  - quickChange `:96` (`.qc-attached`), `:179` (`.qc-shot`), `:207` (`.qc-simg`)
  - runDetail `:206` (`.wr-shot`, data: URLs)
  - tasks `:130` (`.previews`)

### 2b. Serve term-images — new route

- `v2/terminal-bridge.js`: `GET /api/v2/term-images/<name>` (regex `[A-Za-z0-9._-]+`, join+prefix check under `<dataDir>/term-images`, 404 unknown), mime from the bridge's existing mime↔ext map (inverted), `nosniff`, `private, max-age=3600` — same shape as `sendFile` in `v2/quick.js:708-724`. Behind the existing auth gate.
- **Dispatch gotcha:** `v2/index.js:134` routes only `/api/v2/term` and `/api/v2/term/…` prefixes to the bridge — `/api/v2/term-images/…` does NOT match; extend the condition or the route is unreachable.

### 2c. Transcript carries image refs; chat renders thumbnails

- **User-attached images (pure, no FS):** the bridge already saves them (`saveImages` `v2/terminal-bridge.js:225-234`) and embeds `[image: <abs path under term-images>]` in the prompt text. In `v2/transcript.js` `userLine()` (lines 64-86), parse those markers from text blocks and emit `{ type:"image", mediaType, url:"/api/v2/term-images/<basename>" }` blocks alongside — pure string work, no hook.
- **Base64 image blocks (tool_result images; also user images that didn't come through the composer):** optional hook `createNormalizer({ onImage })` — when an image block has a base64 source and `onImage` is present, call it and attach the returned name as `url`. Bridge passes a saver: filename `<termId>-r-<sha1(base64).slice(0,10)>.<ext>` under term-images, **skip-if-exists (idempotent — the tail re-normalizes on watcher resets/restarts)**, try/catch → on failure return null and degrade to today's `[image]` note. Cap size (~8MB) defensively.
- Never send base64 in items (ws maxPayload 12MB, `server.js:254`); update `v2/terminal-bridge.README.md` (image blocks gain optional `url`; pixels still never sent in items).
- Frontend: `web/src/lib/termData.js:114-125` — user items gain `imgs: [url…]` (keep `images` count as fallback); hide the `[image: …]` path lines from the bubble text when thumbs render; tool results carry image urls. `web/src/ui/termChat.js:38` — `.timg-row` of 56px `.timg-th` buttons (CSS in `term.css` near `.timg:51`), click → `openLightbox`; keep the "N image(s) attached" text when urls are absent (old chats).

## Item 3 — Server ⓘ on hover (sidebar SERVERS)

- `web/src/ui/sidebar.js:119-121` `.srv` rows; `showServerDetail(s, refreshLists)` already exists and is imported (`web/src/ui/fleet.js:28-58`).
- Add `icon("info", 14)` `iconbtn` to each server row, hidden by default, shown on `.srv:hover`/`:focus-within` (same reveal pattern as `.pl`, `app.css:51`; add an `info` glyph to `web/src/lib/icons.js` if missing). Click: `preventDefault` + `stopPropagation` → `showServerDetail`. Whole-row click keeps working. "This computer" unchanged. Hidden on touch (`hover:none`) — row tap already opens details.
- Out of scope: Library → MCP rows (they already open a full detail pane on click; no ⓘ needed there).

## Item 4 — MCP sorting + GitHub via headersHelper

- **Sort:** `workflow/service.js:234` — `.sort((a,b)=>a.name.localeCompare(b.name))` on the array built for `wf_overview` (also feeds `mcpNames()` at :139). No frontend change.
- **headersHelper passthrough** (user-confirmed): in `mcp.js`:
  - `toClaude()` http branch (lines 37-39): pass `def.headersHelper` through when a non-empty string.
  - `strings()` (line 19-26): include `def.headersHelper` (contains no `${}` refs — env scan stays honest).
  - `describe()`: unchanged — a headersHelper entry with no `${}` refs reports `missingEnv: []` → Ready.
  - `workflow/actions.js` `addMcpServer` validation (tested at `test/chat.test.js:76-96`) must accept the new field.
- **Config:** switch the `github` entry in `~/.pi/agent/mcp.json` to `headersHelper: "powershell -NoProfile -ExecutionPolicy Bypass -File \"C:\\Users\\<user>\\shared-config\\mcp-github-headers.ps1\""` (exact shape the Claude account configs use — `gh auth token` at connect, nothing stored; use the machine's real home path when applying).
- **Risk to verify early:** headersHelper support through `claude --mcp-config <file> --strict-mcp-config` (per-terminal configs written by `termsession`). Test with a throwaway terminal wired to github before calling it done; if it fails, report back (fallback would be the env-var variant).

## Item 5 — GLM pricing in estimates

- `workflow/prices.js:8` DEFAULTS — add `"glm-5.3-flash": { in: 0.15, out: 0.5 }` **before** `"glm-5.3": { in: 1.4, out: 4.4 }`; key order is load-bearing (`family()` at lines 21-24 is first-substring-match and `"glm-5.3-flash"` contains `"glm-5.3"`). Update the header comment (Z.ai list prices, ordering note).
- Optional small extension: per-family cache-read multiplier `{ in, out, cr }` — flash cached is $0.03/M = 0.2× input, not the default 0.1×; use `p.cr ?? CACHE_READ` in `estimateUsd`.
- Terminal steps on the glm account run with models `glm-5.3`/`glm-5.3-flash` (verified `test/glm-terminal.test.js:20`), so `e.model` matches the new families once runs end; no backfill of existing `usage.jsonl` rows (history stays as-is).

## Item 6 — Terminal take-over of outside Claude sessions (deferred build)

Goal: a Claude session started outside pi-web (SSH onto a server + plain `claude`, or a local terminal not spawned by the app) is visible in pi-web, and you can attach from the app and write to it, with both sides staying in sync.

Reality check (architecture facts established for #102/#103): pi-web's own terminals are node-pty spawns whose stdin the app owns, so writing is trivial there. An outside `claude` owns its own TTY — no OS on Windows/Linux lets another process inject stdin into it cleanly. So "write from both places, in sync" is only truly possible when the outside session runs inside a terminal multiplexer. Build order:

- **6a. Live mirror (read-only, no external deps):** reuse the JSONL tail + normalizer (`v2/transcript.js`, the unified tail from #103) against the outside session's transcript path — Fleet already discovers outside sessions and their transcripts (#102). Render the same chat view read-only, refresh as the file grows. No take-over yet, but instant "synced view everywhere".
- **6b. Take-over via tmux (the real two-way sync):** when the outside session runs inside a tmux pane, pi-web can write via `tmux send-keys` (over ssh for remote servers — `servers.js` already has the ssh command plumbing) and read via the 6a transcript tail + `tmux capture-pane` fallback. Ship a one-line helper so `claude` on servers always starts wrapped (`tmux new -A cc -s <id>`), and a "Take over" button on the Fleet outside-session card that opens the chat view wired to that session's writer. Both keystrokes (local terminal, pi-web) land in the same pane → genuine bidirectional sync.
- **6c. Resume-fork fallback (no tmux):** today #102 deliberately REFUSES resume for outside sessions. Change it to an explicit choice: "Take over (resume here)" forks the session into a new pi-web terminal via `claude --resume <sid>`; label it clearly — the original terminal keeps its old context and the two diverge from that moment (the outside one becomes stale). Confirmation dialog states this.
- UI home: Fleet outside-session cards get status + "View live" (6a) / "Take over" (6b/6c); the Library "when a terminal is detected" entry point links to the same view.
- Not attemptable today (say no on the PR): injecting keystrokes into a bare non-tmux TTY (Windows ConPTY / Linux TIOCSTI restrictions); any Claude Code native attach/remote-control API (none exists in the docs as of 2026-11-19 — re-verify before building 6c, since a native attach would beat tmux).

## Reuse checklist

- `modal()` scrim/Escape/focus pattern (`components.js:96-109`), `.sb-plus` ghost-button pattern (`app.css:216`), `sendFile` route pattern (`v2/quick.js:708`), mime↔ext map (`v2/terminal-bridge.js:230` area), `showServerDetail` (`fleet.js:28`).

## Tests

- `test/v2-termbridge.test.js`: extend `[image: path]` tests (≈lines 161, 228-235) — user items gain url blocks; new test feeding a base64 tool_result image → snapshot carries `url`, file written under term-images, second pass writes no duplicate; route test (200 + content-type, `../` and unknown → 404) in `test/v2-termroute.test.js` rig.
- `test/v2-termdata.test.js`: `buildTimeline` emits `imgs`; path lines hidden when thumbs render.
- `test/mcp.test.js` / `test/chat.test.js`: headersHelper passthrough in `toClaude`; describe → Ready for a headersHelper entry; `forTerminal` no longer demands the env var; `addMcpServer` accepts it.
- Service sort (in the wf_overview rig): `{zeta, alpha}` → `["alpha","zeta"]`.
- `test/usage.test.js`: `family("glm-5.3-flash")` → flash (guards the ordering bug), `family("glm-5.3")` → 5.3, estimate arithmetic for both.

## Verification

1. `npm test` (full suite); `npm run web:build`.
2. Deploy (`scripts/deploy.ps1`) and restart the deployed server; update `~/.pi/agent/mcp.json` (github → headersHelper).
3. Browser checks via chrome-devtools MCP (desktop ~1280px and ≤899px):
   - Sidebar: hover project row → quiet `+` matching the numbers; hover server row → ⓘ appears, click opens the detail modal; row click unchanged; touch widths keep 44px targets.
   - Composer: attach image, click chip → lightbox; wheel/dblclick/buttons zoom, drag-pan, Esc/scrim close; lightbox opened from inside a modal closes only the lightbox.
   - Chat history with past images (e.g. the session these screenshots came from): thumbnails render under user bubbles, click → lightbox; tool-result images too.
   - Library → MCP: alphabetical; `github` Ready (Library view caches ~20s — refresh); throwaway terminal wired to github connects (real headersHelper test).
   - GLM: unit tests cover pricing; if a glm run happens, usage screen shows a priced estimate.

## Notes / risks

- headersHelper through `--strict-mcp-config` is the one untested assumption — verify first; fallback is the env-var variant (user's second choice).
- Image extraction must stay idempotent, bounded, and never block the tail loop; degrade to `[image]` on failure.
- Old chats unaffected: refs are additive alongside existing fields.

---

# Addendum (2026-11-19): items 7–13 — light mode, cleaner redesign, layout, file explorer, chat↔terminal fixes, /btw

Added after the owner's second round of asks. Items 1–6 above are unchanged. Items 7–13 are built in separate PRs (see "Recommended order and PR split"); this PR tracks the plan only.
Numbering note: this doc's Item 6 (terminal take-over) is called Item 7 in the PR description; the items below continue this doc's numbering.

## Addendum context

`docs/PLAN-ui-batch.md` (PR #105, branch `fix/ui-batch-lightbox-mcp`) covers six small fixes and is still unbuilt. The owner asked for a much bigger second batch on top of it. It adds items 7–13 to that plan. Reference look: the Claude Code desktop app (light, quiet left rail with New / Search / Projects / Recents, right panel with Environment + Context and a folder tab, composer with model/mode chips underneath).

Asks, grouped:
- **Look:** light mode chosen in Settings, a cleaner redesign like the reference, chat view slightly cleaner, Chat/Terminal switcher right-aligned.
- **Layout:** sidebars movable/reorganisable and draggable; remove the usage/accounts block from the bottom-left (the usage already shows in the chat header) to free room; overall clean-up.
- **File explorer** on the right.
- **Chat ↔ terminal interaction:** a "Send now" that interrupts and pushes a queued follow-up straight into the terminal; permission prompts answerable in the chat (today: "options could not be read… Open Terminal"); questions flow reliable; `/btw` side chat; image paste into the raw Terminal tab.

Decisions already made with the owner: drag scope = **resize + collapse + reorder** (no IDE docking, no side-swap); explorer = **read-only first**.
Build choices (mine, labelled): theme default stays Dark with options Dark / Light / System; `/btw` is built as a forked headless side chat, not by typing into the real terminal; permission answers get a hook route with screen-reading as the fallback.

Stack reminder: vanilla JS ES modules + Vite (`web/`), `h()` DOM helper, plain CSS; Node CommonJS backend; `npm test` (node:test); deploy `scripts/deploy.ps1`.

## Recommended order and PR split

PR #105 stays the small batch (items 1–6). Items 7–13 go in separate PRs, because they touch the same CSS and files as each other and are too large to review together.
1. **Item 11** (permission prompts, Send now) — real functional bugs, independent of the visual work.
2. **Item 7** (tokens + light mode) → **Item 8** (visual refresh) → **Item 9** (layout/drag, footer).
3. **Item 10** (file explorer), **Item 12** (/btw), **Item 13** (raw-terminal image paste).

Items 1 (the "+" button) and 3 (server ⓘ) should land before 8/9, because the refresh restyles the same sidebar CSS.

## Item 7 — Theme tokens and light mode

Findings: all colours are in one `:root` in `web/src/tokens.css:5-29` with `color-scheme: dark` hard-coded (`:6`). The server already validates a `theme` setting (`v2/settings.js:7-8`, enum `dark|light|system`); the client never reads or writes it. About 88 hard-coded colours sit outside the tokens (heaviest: `workflows.css`, `term.css`, `components.css`, `quick.css`, `tasks.css`).

- Add `:root[data-theme="light"]` (and the `system` case via `prefers-color-scheme`) token blocks next to the dark ones; set `color-scheme` per theme.
- New tokens for status tints (`--live-bg`, `--warn-bg`, `--err-bg`, `--shadow`, `--on-acc`) and replace the hard-coded hex/rgba values with them (`color-mix` where useful). Sweep file by file; keep a grep guard in a test so new hex values outside `tokens.css` fail.
- `web/src/lib/accent.js`: `tok()`/`accbg` mix against a hard-coded dark surface `[18,19,23]` (`:37`) and `accl`/`run` mix toward white; make them theme-aware.
- `web/src/ui/termRaw.js:75` builds the xterm theme once from `--bg1`/`--tx`; re-theme live terminals on theme change.
- `lib/accounts.js` account colours are dark-tuned; check contrast on light.
- No-flash bootstrap: CSP is `script-src 'self'` (`server.js:240`), so set `data-theme` from localStorage at the top of `web/src/main.js` (before first render). Update `<meta name="theme-color">` (`web/index.html:6`) and manifest colours (`public/manifest.json`, currently `#0b0b0f`, not equal to `--bg0`).
- Settings: add a Theme control (Dark / Light / System) to the Appearance section of `createSettings` (`web/src/ui/pages.js:34-53`). Persist like the accent: localStorage `pi.v2.theme` for first paint + `POST /api/v2/settings {theme}` for cross-device sync (copy the accent wiring at `app.js:84-87,151-155,213`). No server schema change needed.

## Item 8 — Visual refresh (cleaner, like the reference)

- Sidebar: calmer rows (no heavy fills), a clean top group (New, Search, Projects/…), section labels in small muted caps, a "Recents"-style chat list with status marks at the right; ghost icon buttons throughout (reuse the `.sb-plus` pattern, `app.css:216`).
- One shared **topbar** instead of ~13 hand-built `header.chat-head` copies (`ui/pages.js:16`, `fleet`, `library`, `needsYou`, `newChat`, `piChat`, `projectSettings`, `security`, `tasks`, `claudeMemory`, `wfParts.js:9`, `termView.js:172`): extract one `topbar()` helper in `web/src/components.js` taking title, trailing controls, and the mobile hamburger.
- **Chat/Terminal switcher right-aligned in the header** (`termView.js`): stop prepending `tabs` into the separate `.ttabs` strip (`termView.js:180`); put it after `.grow` in the header (it already right-aligns on phones). Delete `tabsBar`, its hint text and the `.ttabs*` CSS (`term.css:6-8`, `:234`; `termView.js:49,378,384`). Keep JS (`matchMedia 899px`, `termView.js:30`) and CSS breakpoints in step.
- Chat view cleanup (`term.css`, `app.css:73-115`, `termChat.js`): lighter user bubble, quieter tool-call rows (collapsed by default, one-line summaries), composer as one rounded card with the chips row (model / mode / account) beneath like the reference, usage-limit banner styled as a small dismissable strip above the composer. Header trimmed to title, project chip, status, Stop, panel button.
- Pass at 1280px and ≤899px; keep 44px touch targets.

## Item 9 — Layout: drag, resize, collapse, reorder; slim the footer

Current: fixed `--sidebar-w: 264px` / `--panel-w: 340px` (`tokens.css:28`, grid at `app.css:13-14`), no resize or collapse; project reorder exists (`sidebar.js:75-88`); the right panel only exists on terminal chats and is hidden below 1100px (`app.css:173`).

- **Resize:** pointer-capture drag handles on the sidebar's right edge and the panel's left edge, writing `--sidebar-w` / `--panel-w` on `.app` (clamped, e.g. 200–420 / 280–560); double-click handle resets. Keyboard: arrow keys when the handle is focused.
- **Collapse:** button on each side (sidebar to a thin rail or hidden; panel hidden — toggle already exists, `app.js:110`).
- **Reorder:** drag the sidebar sections (nav group, Servers, Projects, Earlier chats) into the owner's order; reuse the existing HTML5-draggable pattern from project reorder (`sidebar.js:81-88`) with Up/Down buttons as the accessible/touch fallback.
- **Persistence:** extend `v2/settings.js` `validateSidebar` (`:29-41`, currently only `collapsed` and `order`) to also accept `width`, `panelWidth`, `sectionOrder` (validate numbers and a fixed section-id enum); client caches in `pi.v2.sidebar` like today. Add a test in `test/v2-settings.test.js`.
- **Mobile (≤899px):** no resize handles; drawer unchanged.
- **Bottom-left footer:** remove the account/usage block (`sidebar.js:161-172`: dot, name, `.acct-u` meter, `usageRefreshButton`, `staleBadge`); the same usage widgets already live in the chat header (`termView.js:154-165`), Fleet, and Tasks, so nothing is lost. Replace with a slim footer: account avatar + name, Settings gear (`#/settings`), What's new (`#/changelog`) moved into a small menu or into Settings so both links stay reachable. Drop now-unused imports (`usageMap`, `usageRowOf`, …) and the `.sb-foot/.acct*` CSS (`app.css:61-64`) once nothing uses them.
- The usage-limit guard banner and Fleet usage stay as they are.

## Item 10 — File explorer (right panel, read-only v1)

No browsing API exists today, so this is a new backend module. Template: the memory screen API (`v2/claude-memory.js`: whitelisted names, size caps, audited, never renders markup).

Backend — new `v2/files.js` (`matches` + `handleApi`), wired into the chain at `v2/index.js:~129`:
- `GET /api/v2/term/<id>/files?path=<rel>` → entries `{name, type, size, mtime}`; `GET /api/v2/term/<id>/file?path=<rel>` → text (`{text, size, truncated}`) or image bytes.
- Root comes from the **server's own record** of that terminal's cwd (`terminal-bridge` summary `cwd`); the client only sends a relative path (SECURITY.md: "never send a path"). Reject absolute paths, `..`, NUL, drive letters, UNC, `\\?\`, `:` (ADS).
- Real confinement: `fs.realpathSync` on root and target, then `isInside` (`paths.js`, which is only lexical today); refuse symlinks/junctions that resolve outside; re-check on every request.
- Deny list (refuse, not just hide), case-insensitive: `.git/` internals, `.env*`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `.netrc`, `credentials*`, `hosts.yml`, `.pi-web-*`, `.ssh/`, `.claude*/`. When the root is the home folder, deny dotfolders and AppData (or disable browsing there).
- Caps: text ≤512 KB, images ≤5 MB (png/jpg/webp/gif by magic bytes), ≤1000 entries per dir; binary sniff (NUL in first 8 KB) → "binary file". Responses: `nosniff`, `Content-Security-Policy: sandbox`, `Cache-Control: no-store`; text as `text/plain`, never SVG/HTML on the app origin. Refusals logged like gate `blocked` events; no file contents in logs.
- Local terminals only in v1 (all ptys are local; ssh servers would be a separate feature via `servers.js run()`).

Frontend:
- New **Files** tab in `web/src/ui/panel.js` (`TABS` at `:10` + a `draw` branch); needs its own cached subtree and expanded-state map because `draw` clears the body on every store change. New lazy-expanding tree widget (the Library tree is attach-specific, `ui/library.js:260-280`; row style reusable).
- Preview pane: markdown via `lib/markdown.js`, text via the `.mm-text` pattern (read-only), images via `<img src="/api/v2/…">` (same-origin, CSP-ok). Preview opens wider than 340px — rely on Item 9's resizable panel, or open the preview as an overlay.
- Drag a file row into the composer to insert `@relative/path` (custom MIME `application/x-pi-file` + `text/plain`; extend the `drop` handler at `composer.js:51`, gated on the custom type because that composer is shared); also a "+ attach" button on each row for touch.
- Show the panel on narrow screens as a slide-over (today it is `display:none` below 1100px).
- Tests: follow `test/library.test.js` and `test/v2-claude-memory.test.js` — `..`, symlink/junction escape, absolute/UNC, deny-list case variants, oversize, binary, 403/404 shapes.
- Later (not v1): editing with hash-`base` conflict check, audit, second-factor step-up.

## Item 11 — Chat ↔ terminal: permissions, questions, Send now

### 11a. Permission prompts answerable in the chat (the bug in the screenshot)
Cause: permission dialogs are never detected from the screen (`v2/screen-needs.js:20`, `SCREEN_KINDS` has only question/review/plan); the `Notification` hook just sets `needsInput`, then the card reads `w.scr.d || w.scr.last`. When `v2/dialog.js` `parseScreen` returns null (likely a Bash "Do you want to proceed?" dialog with no `Esc to cancel` footer, `dialog.js:244-249`, or a stale `last`), options are empty and the card falls back to "Open Terminal" (`termView.js:294`, `termData.js:196,205`).
- **Test-first parser fix:** capture real screens (Bash, Edit with diff and `Tab to amend`, Read/Write outside the folder, MCP tool, WebFetch domain, tall diff scrolling past the 36 emulator rows) into `test/fixtures/v2-term/screens/*.txt`; assert in `test/v2-dialog.test.js`; make `parseScreen` accept footerless permission menus; add `permission` to the screen-confirm path so the screen, not only the hook, flags it.
- **More reliable route — `PermissionRequest` hook:** hooks today only append to `.events.jsonl` (`terminal-hook.js`; registered events at `terminals.js:33`, overlay built at `settingsJson` `:225-229`). Add a `PermissionRequest` hook (gives `tool_name` + `tool_input`; can return allow/deny JSON — **verify against the installed Claude Code version before building**, it comes from my knowledge, not this repo). The hook script posts to a local per-terminal endpoint and waits (long hook timeout, not 10 s) while the chat shows the card with the real tool name and a full preview (command, diff, URL); the answer returns as the hook's decision. Screen parsing stays as fallback. Fail closed: if the server is down or the wait times out, the hook returns "ask" so Claude Code shows its own prompt.
- **Richer answers:** Allow once / Allow for session / Deny, plus "No, and tell Claude what to do differently" with a text box (Esc, then type the feedback and Enter). Today `opAnswer` only writes a bare digit (`terminal-bridge.js:293-301`).
- Keep "Open Terminal" only as a last-resort link, not the main path.

### 11b. Question cards
They render with "Send answers" (`termForm.js:12`). Verify against the screenshot flow (multi-question form, "Something else…" rows, Send answers then submit on the review page) and add a regression test for the case in the owner's report; keep an "Answer in Terminal" fallback.

### 11c. "Send now" — interrupt and push a queued follow-up
Today the existing "Send now" (`termView.js:140`) only un-pauses the queue and only shows when paused/errored; `opSend` never interrupts (`terminal-bridge.js:247-268`).
- New server op (e.g. `v2_term_send {force:true}` in `opSend` or a small `opInterruptSend`), inside `serial(t.id,…)`: same guards as `opSend`; **refuse when `needsInput`** (Esc would answer the dialog with deny); if `running`, press Esc **once** via `terms.interrupt(id,{person:true,…})` (`terminals.js:337-348`), wait until status leaves `busy` (hook Stop or the 2 s forced idle, plus output-quiet), cap the wait and return `busy` on timeout; the existing `takeInterrupted` branch then writes Ctrl+U and `submit` pastes + Enter. Reply `{interrupted:true}`.
- Race notes to cover in tests: Esc timer vs a slow tool abort, turn finishing between click and send (harmless), double-Esc opening rewind (press at most once), `opInterrupt` is not inside `serial()` (`terminal-bridge.js:269`).
- Page: a "Send now" button on each queued item and on the Send button's menu while Claude is running (reference behaviour: send, then optionally skip the queue and push). Add `forceNext()` to `web/src/lib/termQueue.js` (returns head item while `running`, ends the pause, bypasses `settleMs`; `held()` still blocks). Update `pump`/`begin`/`done`/`defer`/`fail` bookkeeping so a forced send counts as a send.
- **Verify empirically first** (PTY capture, not code reading): whether Claude Code restores queued text to the input box after Esc, which decides if Ctrl+U is mandatory.
- Tests: extend `test/v2-onechat.test.js` (queue cases next to `:118`), `test/v2-termbridge.test.js` (copy "send after Stop", `:195`; add force op to the refusal list at `:428-447`).

## Item 12 — `/btw` side chat

Research (official docs): `/btw <question>` asks a side question about the current session; runs while Claude is working without interrupting the main turn; sees the session so far except the reply being written; **no tools**; Q&A never enters conversation history; shown as a dismissable overlay in the terminal. Not documented: introducing version, whether it is written to the transcript, whether it works headless. So reading the overlay off the real terminal screen is fragile and its output may not be on disk.

Build choice: implement it as a **forked side chat**, independent of the live terminal.
- Chat composer recognises `/btw <text>` (also a side-chat button). Server runs a headless `claude -p --resume <sid> --fork-session` for that terminal's session with no tools (`--disallowedTools`/no allowed tools), reusing the Quick change stage runner pattern (`claudeStage`: process-tree kill, output cap, timeout, same account rule). **Verify `-p --resume --fork-session` works as assumed before building.**
- Answer appears in a dismissable side card/panel next to the chat (history of the last 20 exchanges kept in memory per terminal, "Copy", "Promote to a real chat" = open the fork as a new terminal chat). Never written into the main chat or injected into the PTY. Works while the main turn runs.
- Cost note: each side question re-reads the session context; show it in usage. Limit one in flight per terminal.
- Typing `/btw` into the raw Terminal tab keeps working natively; this only adds the chat-side version.
- Tests: pure parser for the `/btw` prefix, stage-runner abort/cap tests mirroring Quick change's.

## Item 13 — Image paste in the raw Terminal tab

Chat composer paste works (`composer.js:49`, `addFiles` `:37-41`, `shrink` `:10-15`); the xterm view has no paste handler (`termRaw.js:78`, text only).
- Extract `shrink` and `MAX_IMAGES` from `composer.js` into a shared lib module.
- Add a capture-phase `paste` listener on the raw view: if `clipboardData.files` has an image, `preventDefault`, shrink, send over the **main `/ws`** (not `/term-ws`, whose `maxPayload` is 128 KB, `server.js:262`) via a new `v2_term_attach_image {id, images}` op that calls `saveImages` (`terminal-bridge.js:225-234`) and returns the saved paths; the page then types `[image: <path>] ` into the PTY over `/term-ws` as `{type:"in"}` — no Enter, so it stays a draft. Do not reuse `v2_term_send` (it submits and runs the note machinery).
- Surface errors with a small flash callback into `termRaw` (it has none today). Test in `test/v2-termbridge.test.js`.

## Reuse checklist (items 7–13)
`.sb-plus` ghost pattern (`app.css:216`), accent wiring (`app.js:84-87,151-155,213`), `claude-memory.js` API/audit/caps pattern, `paths.js` `isInside`, `lib/markdown.js`, `.mm-text`, `lib/diff.js`, `composer.js` `shrink`/`saveImages`, `terms.interrupt` + `takeInterrupted`, `claudeStage` runner (`v2/quick.js`), `screen-needs.js`/`dialog.js` fixtures setup, `termQueue.js` helpers.

## Verification (items 7–13)
1. Per item: unit tests listed above, then `npm test` (full) and `npm run web:build`.
2. Theme: toggle Dark/Light/System in Settings; reload shows no flash; screenshot every route in both themes at 1280px and ≤899px; no console errors; contrast on accent buttons/status pills; live xterm re-themes.
3. Layout: drag-resize both sides, collapse, reorder sections, reload (restored), second device picks up settings; mobile drawer unaffected; 44px targets.
4. Explorer: open a project chat, browse, preview md/text/image, drag a file into the composer (`@path` inserted), try `..`, a symlink out, `.env`, `.ssh` — all refused.
5. Permission prompts (real Claude Code terminal, throwaway project): trigger Bash, Edit, Write outside folder, MCP, WebFetch; each shows a card with the real tool/preview and Allow/Allow session/Deny/Deny-with-feedback; the answer lands in the terminal; stop the server mid-prompt and confirm the terminal's own prompt still works (fail-closed).
6. Send now: start a long turn, queue a follow-up, click Send now → turn interrupted once, message delivered, queue state correct; not offered during a permission prompt.
7. `/btw`: ask while a turn runs; answer appears beside the chat, main chat unchanged; abort/timeouts handled.
8. Raw terminal: paste an image on the Terminal tab → `[image: path]` appears in Claude's input and Claude can read it.
9. Cannot verify without devices: iPhone PWA behaviour (state this in the PR). Deploy with `scripts/deploy.ps1` only after the owner approves.

## Risks (items 7–13)
- Light mode touches ~88 hard-coded colours across many files; do it as its own PR with the grep guard.
- The `PermissionRequest` hook and `-p --resume --fork-session` behaviour are unverified assumptions — check both first; fallbacks are screen parsing and a typed `/btw` into the real terminal.
- Explorer is a new read channel on a security-sensitive app: ship read-only, root from the server, realpath-confined, deny-listed.
- Restyling the sidebar while PR #105 items 1/3 are open will conflict — land those first.

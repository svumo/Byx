# v2 server pieces

Server side of the v2 console (`web/` is the front end, built into `public/v2/`). Everything here is additive: new files plus a few
marked lines in `server.js`. The HTTP routes sit after the identity and step-up gates, and every POST also needs `writeAllowed(req)`
(same-origin plus `x-byx: 1` plus a JSON content type).

| File | What it does |
|---|---|
| `model-lists.js`, `model-sources.js` | Each account's model list: where it is read, the saved copy and the built-in fallback (`v2_models`, `v2_models_refresh`) |
| `attachments.js` | Attach model: scopes, closest-wins resolver, `summarize` for parent scopes, change notes, new-chat preamble, the JSON store |
| `skills.js` | Lists skills from `~/.claude*/skills` and `<project>/.claude/skills` (name, description, where found; never paths) |
| `settings.js` | Accent, theme, density per Tailscale login |
| `prompts.js` | Custom prompts per Tailscale login (title + text, up to 200 each), pasted into a chat from the `@` menu |
| `claude-memory.js` | The Memory screen: browse and edit the Claude memory store (one folder per project of `<note>.md` files, default `~/byx-memory`, override `BYX_MEMORY`) |
| `chrome-tool.js` | `open_my_chrome` (`scripts/browser-mcp-chrome.js`): a chat asks to open its own account's Chrome, on the agent door with its key (Byx Desktop) |
| `livebrowser.js` | The live browser: a Chrome per chat that agents drive through `scripts/browser-mcp.js` and the Web tab shows (policy in `livebrowser-policy.js`, in-page code in `livebrowser-page.js`, CDP client in `cdp.js`). ws: `v2_web_open|sub|unsub|close|nav|pause|input` in, `v2_web_state|frame|log|error` out. Agent door: `POST /api/browser-agent/<tool>`. See `.github/SECURITY.md` |
| `index.js` | `createV2(...)`: HTTP routes, the ws `v2_` message, hooks used by `server.js` |

Data goes to `BYX_DATA` (default `data/`, git-ignored): `attachments.json`, `settings.json`, `prompts.json`.

## HTTP

All JSON. Errors are `{ ok: false, error }` with 400 (bad input), 401 (step-up locked), 403 (identity or write guard), 404, 405.

| Route | Method | Body / query | Reply |
|---|---|---|---|
| `/api/v2/skills` | GET | | `{ ok, skills: [{ id, name, description, sources: [{ kind: "user"\|"project", root }] }] }` |
| `/api/v2/attachments` | GET | optional `?project=<name>` and/or `?chat=<terminal id>` | `{ ok, data, resolved? }`. `data` is the raw store. `resolved` is the list for that view (see below) |
| `/api/v2/attachments` | POST | `{ scope, type, id, mode }` (`mode` null removes it) or `{ scope, items: [...] }` (replaces the scope) | `{ ok, scope, items, notified }`. `notified` is how many running or idle chats were queued a note |
| `/api/v2/server-usage` | GET | none | Settings › Server usage: `{ ok, supported, caps, now, snapshot, history: { minute, live } }` (src/sysstats/types.ts UsageReply); live pushes after the read-only `v2_server_usage_sub` |
| `/api/v2/term/<id>/call` | GET | `?call=<call id>` | `{ ok, id, input, output, isError, cut }`: one tool call of a chat in full ([terminal-bridge.README.md](terminal-bridge.README.md)) |
| `/api/v2/settings` | GET | | `{ ok, settings: { accent, theme, density, learning?, updatedAt? } }` |
| `/api/v2/settings` | POST | any of `accent` (`#rrggbb`), `theme` (`dark\|light\|system`), `density` (`compact\|comfortable`), `learning` (`true\|false`; left out until chosen, which means off) | `{ ok, settings }`. Unknown keys or bad values give 400 and change nothing |
| `/api/v2/prompts` | GET | | `{ ok, prompts: [{ id, title, body, updatedAt }] }` for the calling login, newest first |
| `/api/v2/prompts` | POST | `{ op: "create", title, body }`, `{ op: "update", id, title?, body? }` or `{ op: "delete", id }` | `{ ok, prompt?, prompts }`. Bad input 400, unknown id 404; a refusal changes nothing. Title 1-80 characters, body 1-20000 |

### Claude memory (`claude-memory.js`)

The Claude memory notes live in a folder on this machine (`~/byx-memory`, or `BYX_MEMORY`), kept in git so every change has a history. Notes are plain text and are never rendered as markup.

| Route | Method | Body / query | Reply |
|---|---|---|---|
| `/api/v2/claude-memory` | GET | | `{ ok, available, head, hubs: [{ id, title, notes, updatedAt }] }`. `available: false` when the folder is missing (not an error) |
| `/api/v2/claude-memory/notes` | GET | `?hub=` | `{ ok, hub, notes: [{ file, name, description, type, size, updatedAt, index }] }`, the index (`MEMORY.md`) first |
| `/api/v2/claude-memory/note` | GET | `?hub=&file=` and optional `&commit=` (an older version) | `{ ok, hub, file, text, hash, updatedAt }` |
| `/api/v2/claude-memory/history` | GET | `?hub=&file=` | `{ ok, history: [{ commit, at, who, subject }] }` (30 at most) |
| `/api/v2/claude-memory/search` | GET | `?q=` (2+ characters) | `{ ok, hits: [{ hub, title, file, name, description }] }` (40 at most) |
| `/api/v2/claude-memory/note` | POST | `{ op: "save", hub, file, text, base }`, `{ op: "delete", hub, file, base }` or `{ op: "restore", hub, file, commit, base }` | `{ ok, hash?, committed, created?, indexed? }` |

`base` is the hash the editor loaded (SHA-256 of the file bytes, upper-case hex). A save, delete or restore whose `base` is not the file's current hash is refused with 409 `{ ok: false, error, current }`, so this screen never silently overwrites a note that something else changed. A new note needs no `base` (an existing name without one is a 409) and also gets a line in the hub's `MEMORY.md`; deleting a note removes its index line; `MEMORY.md` itself cannot be deleted. Hub and file names are checked against a fixed pattern (no paths), notes are capped at 64 KB, and every edit is one git commit (`committed: false` means the file is written but the commit failed). Each edit is also an entry on the Security screen's audit log.

### Attach model

`scope` is `everywhere`, `project:<project name>` or `chat:<terminal id>`.
`type` is `skill|memory|project|credential` (`credential`: a Library > Credentials entry, by name), `mode` is `on|off`. The closest scope wins: chat, then project, then everywhere.
`resolved` rows are `{ type, id, state, source }`:

- `ticked`: switched on at the level being viewed (the chat if `chat` was given, else the project, else everywhere)
- `inherited`: on, from a broader scope (`source` says which)
- `excluded`: switched off here or above. Only a chat or project can exclude something a broader scope turned on

`summarize` (used for the Library's parent views, not yet an endpoint) adds `partial` with `children: { on, total }`.

New chats: `{ type: "v2_term_create", ..., attach: [{ type, id, mode }] }` saves those items as the chat's own scope and puts a one-line preamble
(`[Byx] Attached to this chat. skills: ...`) in front of the first prompt when anything applies. With nothing attached the prompt is untouched.

A sign-in terminal is not a chat: it is never sent a note or a preamble.

`POST /api/v2/logins/chrome-profile` (`account-store.js` `chromeProfileRoutes`; Byx Desktop only, 403 `desktop_only` elsewhere): `op` list, save, forget or open. The engine asks the app with `desktop_chrome_open` (which carries an expiry: the app starts nothing after it) and takes `desktop_chrome_opened` from the shell's socket only (`src/accounts/chrome-open.ts`).

## WebSocket

Send `{ type: "v2_sync" }` once after connecting. Reply, in this order:

```
{ type: "v2_settings", settings: { accent, theme, density } }
{ type: "attach_pending", pending: [{ chat, file, text, changes }] }   // notes still waiting for a chat
```

Pushed to every client without asking:

```
{ type: "attach_note", chat, file, at, text, changes, pending }       // chat = terminal id, file = null
  pending: true                  queued: show a chip ("Attached skill ui-check, waiting")
  pending: false, delivered: true   the agent has been told
  pending: false, cancelled: true   attach then detach before it was delivered: remove the chip
```

`changes` is `[{ op: "attach"|"detach"|"update", type, id }]`. `text` is the sentence the agent gets, for example `Attached skill ui-check; detached memory notes`.
Delivery (`attach-notes.js`): the note goes in front of the next message the person sends, or by itself once the turn is over and the terminal is idle. It starts with
`[Byx note]` and asks for no reply.

## Earlier chats

Earlier chats are read-only history. The console does not start, resume or control any agent process for them; every chat is a
Claude Code terminal. What the old agent left behind is read straight from its session files (`earlier-history.js`, `~/.byx/sessions/<folder>/<id>.jsonl`, or the
folder named by `BYX_SESSIONS_DIR`): `GET /api/v2/earlier-chats` lists them and `GET /api/v2/earlier-chats/<id>` returns one as a bounded, read-only transcript
(thinking and the system prompt are dropped, long texts and big files are cut, bad lines are skipped, an id is only a lookup key and is never turned into a path).
The sidebar shows them under "Earlier chats". **Continue in Claude Code** sends `v2_term_continue`: `opContinue` (`src/terminals/bridge/create.ts`) starts a NEW terminal
the same way New chat does, on the account asked for, else the chat's last account if it is signed in, else the usual default, in the chat's folder only when that is a registered project or home
(else home, and the note says so), with a first message built by `earlierHandoffText` (`earlier-handoff.js`) from the last turns.
The reader is async: the list stats every file (cached, concurrent scans share one) but opens only the newest 300 and caches rows by path, size and mtime; a read looks the id up
in that index and only on a miss looks for that one file name (never a full rescan); a retried `v2_term_continue` with the same request id returns the first answer instead of
starting a second terminal. Continue in Claude Code and New chat share one folder rule (`allowedFolder` in `src/terminals/bridge/create.ts`: home, or inside a registered project).

## flows/

Steps a person starts by hand on an API key: `GET /api/v2/flows`, `GET /api/v2/flows/run?id=`, `POST /api/v2/flows { op }`. Modules: store, template, runner, keys, accounts-rule, claude-step (the only headless start of claude that sends a prompt), permission-mcp, worktree, cost. A change sends `v2_flow_changed`.

> **Contributor notes, partly out of date.** Written in the private codebase. Usage polling, the usage guard, moving a chat to another account, the deploy script and workflows are not part of Byx 1.0.0, and the routes and messages below that mention them do not exist. The code is the source of truth.

# v2 server pieces

Server side of the v2 console (`web/` is the front end, built into `public/v2/`). Everything here is additive: new files plus a few
marked lines in `server.js`. The HTTP routes sit after the identity and step-up gates, and every POST also needs `writeAllowed(req)`
(same-origin plus `x-byx: 1` plus a JSON content type).

| File | What it does |
|---|---|
| `attachments.js` | Attach model: scopes, closest-wins resolver, `summarize` for parent scopes, change notes, new-chat preamble, the JSON store |
| `skills.js` | Lists skills from `~/.claude*/skills` and `<project>/.claude/skills` (name, description, where found; never paths) |
| `settings.js` | Accent, theme, density per Tailscale login |
| `prompts.js` | Custom prompts per Tailscale login (title + text, up to 200 each), pasted into a chat from the `@` menu |
| `claude-memory.js` | The Memory screen: browse and edit the Claude memory store (one folder per project of `<note>.md` files, default `~/byx-memory`, override `BYX_MEMORY`) |
| `livebrowser.js` | The live browser: a Chrome per chat that agents drive through `scripts/browser-mcp.js` and the Web tab shows (policy in `livebrowser-policy.js`, in-page code in `livebrowser-page.js`, CDP client in `cdp.js`). ws: `v2_web_open|sub|unsub|close|nav|pause|input` in, `v2_web_state|frame|log|error` out. Agent door: `POST /api/browser-agent/<tool>`. See SECURITY.md |
| `index.js` | `createV2(...)`: HTTP routes, the ws `v2_` message, hooks used by `server.js` |

Data goes to `BYX_DATA` (default `data/`, git-ignored): `attachments.json`, `settings.json`, `prompts.json`.

## HTTP

All JSON. Errors are `{ ok: false, error }` with 400 (bad input), 401 (step-up locked), 403 (identity or write guard), 404, 405.

| Route | Method | Body / query | Reply |
|---|---|---|---|
| `/api/v2/skills` | GET | | `{ ok, skills: [{ id, name, description, sources: [{ kind: "user"\|"project", root }] }] }` |
| `/api/v2/attachments` | GET | optional `?project=<name>` and/or `?chat=<session file or live id>` | `{ ok, data, resolved? }`. `data` is the raw store. `resolved` is the list for that view (see below) |
| `/api/v2/attachments` | POST | `{ scope, type, id, mode }` (`mode` null removes it) or `{ scope, items: [...] }` (replaces the scope) | `{ ok, scope, items, notified }`. `scope` is echoed after canonicalising (`chat:<live id>` becomes `chat:<session file>` when the file is known). `notified` is how many running or idle chats were queued a note |
| `/api/v2/usage` | GET | optional `?current=<account id>` | `{ ok, accounts, at, stale, suggestion }`. `suggestion` is `null` or `{ from, to, fromPct, toPct, reason }` |
| `/api/v2/server-usage` | GET | none | Settings › Server usage: `{ ok, supported, caps, now, snapshot, history: { minute, live } }` (src/sysstats/types.ts UsageReply); live pushes after the read-only `v2_server_usage_sub` |
| `/api/v2/settings` | GET | | `{ ok, settings: { accent, theme, density, updatedAt? } }` |
| `/api/v2/settings` | POST | any of `accent` (`#rrggbb`), `theme` (`dark\|light\|system`), `density` (`compact\|comfortable`) | `{ ok, settings }`. Unknown keys or bad values give 400 and change nothing |
| `/api/v2/prompts` | GET | | `{ ok, prompts: [{ id, title, body, updatedAt }] }` for the calling login, newest first |
| `/api/v2/prompts` | POST | `{ op: "create", title, body }`, `{ op: "update", id, title?, body? }` or `{ op: "delete", id }` | `{ ok, prompt?, prompts }`. Bad input 400, unknown id 404; a refusal changes nothing. Title 1-80 characters, body 1-20000 |

### Claude memory (`claude-memory.js`)

The master copy of every Claude Code memory note lives in a git repo on this host. PCs mirror it with `shared-config\memory-sync.ps1` (on every Claude launch and exit); this host's own sessions write into it through junctions, so an edit made on the Memory screen reaches every session on its next sync. Notes are plain text and are never rendered as markup.

| Route | Method | Body / query | Reply |
|---|---|---|---|
| `/api/v2/claude-memory` | GET | | `{ ok, available, head, hubs: [{ id, title, notes, updatedAt }] }`. `available: false` when the folder is missing (not an error) |
| `/api/v2/claude-memory/notes` | GET | `?hub=` | `{ ok, hub, notes: [{ file, name, description, type, size, updatedAt, index }] }`, the index (`MEMORY.md`) first |
| `/api/v2/claude-memory/note` | GET | `?hub=&file=` and optional `&commit=` (an older version) | `{ ok, hub, file, text, hash, updatedAt }` |
| `/api/v2/claude-memory/history` | GET | `?hub=&file=` | `{ ok, history: [{ commit, at, who, subject }] }` (30 at most) |
| `/api/v2/claude-memory/search` | GET | `?q=` (2+ characters) | `{ ok, hits: [{ hub, title, file, name, description }] }` (40 at most) |
| `/api/v2/claude-memory/note` | POST | `{ op: "save", hub, file, text, base }`, `{ op: "delete", hub, file, base }` or `{ op: "restore", hub, file, commit, base }` | `{ ok, hash?, committed, created?, indexed? }` |

`base` is the hash the editor loaded (SHA-256 of the file bytes, upper-case hex, the same value `memory-sync.ps1` uses). A save, delete or restore whose `base` is not the file's current hash is refused with 409 `{ ok: false, error, current }`, so a PC sync and this screen can never overwrite each other silently. A new note needs no `base` (an existing name without one is a 409) and also gets a line in the hub's `MEMORY.md`; deleting a note removes its index line; `MEMORY.md` itself cannot be deleted. Hub and file names are checked against a fixed pattern (no paths), notes are capped at 64 KB, and every edit is one git commit (`committed: false` means the file is written but the commit failed; the host's auto-commit picks it up). Each edit is also an entry on the Security screen's audit log.

### Attach model

`scope` is `everywhere`, `project:<project name>` or `chat:<session file path>` (before the chat has a session file: `chat:<live id>`).
`type` is `skill|workflow|memory|project`, `mode` is `on|off`. The closest scope wins: chat, then project, then everywhere.
`resolved` rows are `{ type, id, state, source }`:

- `ticked`: switched on at the level being viewed (the chat if `chat` was given, else the project, else everywhere)
- `inherited`: on, from a broader scope (`source` says which)
- `excluded`: switched off here or above. Only a chat or project can exclude something a broader scope turned on

`summarize` (used for the Library's parent views, not yet an endpoint) adds `partial` with `children: { on, total }`.

A chat has no session file until Claude reports one (a fresh idle chat has none, so its scope is `chat:<live id>`). Live ids restart with
the server, so the server moves `chat:<id>` to `chat:<file>` the first time it sees the file. The front end should use `info().file` for
the scope key as soon as it is set and the live id before that.

New chats: `{ type: "create", ..., attach: [{ type, id, mode }] }` saves those items as the chat's own scope and puts a one-line preamble
(`[Byx] Attached to this chat. skills: ...`) in front of the first prompt when anything applies. With nothing attached the prompt is untouched.

Workflow sessions (`s.wf`) and terminal sessions are never sent notes or preambles: workflows carry their own instructions.

## WebSocket

Send `{ type: "v2_sync" }` once after connecting. Reply, in this order:

```
{ type: "usage_all", accounts: [...], at, stale }
{ type: "v2_settings", settings: { accent, theme, density } }
{ type: "attach_pending", pending: [{ chat, file, text, changes }] }   // notes still waiting for a chat
```

Pushed to every client without asking:

```
{ type: "usage_all", accounts, at, stale }                            // after each successful poll, about every 60 s
{ type: "attach_note", chat, file, at, text, changes, pending }       // chat = live session id, file = session file or null
  pending: true                  queued: show a chip ("Attached skill ui-check, waiting")
  pending: false, delivered: true   the agent has been told
  pending: false, cancelled: true   attach then detach before it was delivered: remove the chip
```

`changes` is `[{ op: "attach"|"detach", type, id }]`. `text` is the sentence the agent gets, for example `Attached skill ui-check; detached memory notes`.
Delivery: a chat that is running hears it right after its next pause (`agent_settled`) as a short prompt (`[Byx] note ...; no reply needed`).
An idle chat hears it together with the next message the person sends (slash commands are never prefixed).

Account rows in `usage_all` and `/api/v2/usage`:
`{ id: "default"|"work"|"spare"|"glm"|"github", kind: "claude"|"glm"|"github"|"other", name, subtitle?, pct5h, resetAt?, pct7d, resetAt7d?, meters: [{ label, percent, resetAt? }], error?, suggest }`
(`suggest` is the server's move suggestion for that account, `{ from, to, fromPct, toPct, reason }` or `null`; the page only reads it)
(percentages are whole numbers 0-100 or `null`, times are epoch milliseconds). If the usage source is unavailable the list is empty and `stale` is true.

## Earlier chats and account swap

**Earlier chats.** Earlier chats are read-only history. The console does not start, resume or control any agent process for them; every chat is a
Claude Code terminal. What the old agent left behind is read straight from its session files (`earlier-history.js`, `~/.byx/sessions/<folder>/<id>.jsonl`, or the
folder named by `BYX_SESSIONS_DIR`): `GET /api/v2/earlier-chats` lists them and `GET /api/v2/earlier-chats/<id>` returns one as a bounded, read-only transcript
(thinking and the system prompt are dropped, long texts and big files are cut, bad lines are skipped, an id is only a lookup key and is never turned into a path).
The sidebar shows them under "Earlier chats". **Continue in Claude Code** sends `v2_term_continue`: `opContinue` in `terminal-bridge.js` starts a NEW terminal
the same way New chat does, on the chat's last account if it is signed in (else the usual default), in the chat's folder only when that is a registered project or home
(else home, and the note says so), with a first message built by `earlierHandoffText` in `terminal-move.js` from the last turns (the same `composeHandoff` the account swap uses).
The reader is async: the list stats every file (cached, concurrent scans share one) but opens only the newest 300 and caches rows by path, size and mtime; a read looks the id up
in that index and only on a miss looks for that one file name (never a full rescan); a retried `v2_term_continue` with the same request id returns the first answer instead of
starting a second terminal. The host's `POST /api/new` and the console's New chat share one folder rule (`allowedFolder` in `terminal-bridge.js`: home, or inside a registered project).

**Account swap.** `terminal-move.js` is the one operation for Claude Code terminals: `move(id, to, { reason: "user"|"guard"|"rate_limit"|"not_logged_in" })`.
   It checks the target (a Claude account in the table, not the current one, logged in, under the usage limit), copies the transcript
   (`terminals.copyTranscript`; if that fails a NEW terminal starts on the target with a hand-off note and the old one is left alone),
   stops the old process only after a good copy, resumes the same terminal id on the target keeping its allowed/disallowed tools, waits
   until Claude is ready (rolling back to the old account if it never starts), and broadcasts the `v2_term_swap` steps plus a
   `{ type: "swap" }` marker for every reason. A carry-on prompt follows for `guard`, `rate_limit` and `not_logged_in`, never for `user`.
   Callers: the swap route in `v2/terminal-bridge.js` (`user`), `terminal-guard.js` (`guard`, which compacts before it asks) and
   `workflow/termsession.js` (`rate_limit`/`not_logged_in`; `workflow/accountpool.js` only DECIDES which account).

The old `swap.js` planner (a pure "how would this chat move" function) was never wired in and is gone. The "Compact into a new chat" option
(a crosstalk-style summary handoff to a linked chat) is not implemented.

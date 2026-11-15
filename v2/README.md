# v2 server pieces

Server side of the v2 console (`web/` is the front end, built into `public/v2/`). Everything here is additive: new files plus a few
marked lines in `server.js`. The HTTP routes sit after the identity and step-up gates, and every POST also needs `writeAllowed(req)`
(same-origin plus `x-pi-web: 1` plus a JSON content type).

| File | What it does |
|---|---|
| `attachments.js` | Attach model: scopes, closest-wins resolver, `summarize` for parent scopes, change notes, new-chat preamble, the JSON store |
| `skills.js` | Lists skills from `~/.claude*/skills` and `<project>/.claude/skills` (name, description, where found; never paths) |
| `usage.js` | Normalises usage sections, the 60 s poller, `suggestSwap` |
| `settings.js` | Accent, theme, density per Tailscale login |
| `index.js` | `createV2(...)`: HTTP routes, the ws `v2_` message, hooks used by `server.js` |

Data goes to `PI_WEB_DATA` (default `data/`, git-ignored): `attachments.json`, `settings.json`.

## HTTP

All JSON. Errors are `{ ok: false, error }` with 400 (bad input), 401 (step-up locked), 403 (identity or write guard), 404, 405.

| Route | Method | Body / query | Reply |
|---|---|---|---|
| `/api/v2/skills` | GET | | `{ ok, skills: [{ id, name, description, sources: [{ kind: "user"\|"project", root }] }] }` |
| `/api/v2/attachments` | GET | optional `?project=<name>` and/or `?chat=<session file or live id>` | `{ ok, data, resolved? }`. `data` is the raw store. `resolved` is the list for that view (see below) |
| `/api/v2/attachments` | POST | `{ scope, type, id, mode }` (`mode` null removes it) or `{ scope, items: [...] }` (replaces the scope) | `{ ok, scope, items, notified }`. `scope` is echoed after canonicalising (`chat:<live id>` becomes `chat:<session file>` when the file is known). `notified` is how many running or idle chats were queued a note |
| `/api/v2/usage` | GET | optional `?current=<account id>` | `{ ok, accounts, at, stale, suggestion }`. `suggestion` is `null` or `{ from, to, fromPct, toPct, reason }` |
| `/api/v2/settings` | GET | | `{ ok, settings: { accent, theme, density, updatedAt? } }` |
| `/api/v2/settings` | POST | any of `accent` (`#rrggbb`), `theme` (`dark\|light\|system`), `density` (`compact\|comfortable`) | `{ ok, settings }`. Unknown keys or bad values give 400 and change nothing |

### Attach model

`scope` is `everywhere`, `project:<project name>` or `chat:<session file path>` (before the chat has a session file: `chat:<live id>`).
`type` is `skill|workflow|memory|project`, `mode` is `on|off`. The closest scope wins: chat, then project, then everywhere.
`resolved` rows are `{ type, id, state, source }`:

- `ticked`: switched on at the level being viewed (the chat if `chat` was given, else the project, else everywhere)
- `inherited`: on, from a broader scope (`source` says which)
- `excluded`: switched off here or above. Only a chat or project can exclude something a broader scope turned on

`summarize` (used for the Library's parent views, not yet an endpoint) adds `partial` with `children: { on, total }`.

A chat has no session file until pi reports one (a fresh idle chat has none, so its scope is `chat:<live id>`). Live ids restart with
the server, so the server moves `chat:<id>` to `chat:<file>` the first time it sees the file. The front end should use `info().file` for
the scope key as soon as it is set and the live id before that.

New chats: `{ type: "create", ..., attach: [{ type, id, mode }] }` saves those items as the chat's own scope and puts a one-line preamble
(`[pi-web] Attached to this chat. skills: ...`) in front of the first prompt when anything applies. With nothing attached the prompt is untouched.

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
Delivery: a chat that is running hears it right after its next pause (`agent_settled`) as a short prompt (`[pi-web] note ...; no reply needed`).
An idle chat hears it together with the next message the person sends (slash commands are never prefixed).

Account rows in `usage_all` and `/api/v2/usage`:
`{ id: "spare"|"work"|"personal"|"glm"|"github", kind: "claude"|"glm"|"github"|"other", name, subtitle?, pct5h, resetAt?, pct7d, resetAt7d?, meters: [{ label, percent, resetAt? }], error?, suggest }`
(`suggest` is the server's move suggestion for that account, `{ from, to, fromPct, toPct, reason }` or `null`; the page only reads it)
(percentages are whole numbers 0-100 or `null`, times are epoch milliseconds). If the usage source is unavailable the list is empty and `stale` is true.

## Account swap (terminals are built; the pi-chat half is notes for a later task)

There are two different things called a chat, and they swap differently.

1. **pi chats (the Sessions screen).** `usage-popup/accounts.ts` documents it: pi-claude-code-provider launches `claude` fresh for every
   request with `CLAUDE_CONFIG_DIR` taken from the pi process's own environment. The `/acc <name>` command changes that variable inside
   that one pi process, so the NEXT request is served by the other login. Pi keeps the conversation and replays it, so the same chat
   carries on; only the prompt cache restarts. `sessions.js` already does this for new chats (`runInit`: `rpc(s, { type: "prompt", message: "/acc <name>" })`).
   A swap is therefore the same call on an existing session, sent when the agent is idle (so for a running chat: wait for `agent_settled`).
   No transcript copy is needed. Caveats found while reading:
   - `/acc` also writes `~/.pi/agent/account.json`, which is only the startup default of NEW pi processes. Swapping one chat changes what the next new chat starts on.
   - `sessions.js` `info(s).acc` falls back to that global file for a chat with no account of its own; a chat that was given one (`init.acc`,
     or `/acc <name>` typed in it, kept by `session-accounts.js`) reports its own, with `accKnown: true`. A swap task should record `s.account` per session
     after each swap through the registry.
2. **Claude Code terminals.** `terminal-move.js` is the one operation: `move(id, to, { reason: "user"|"guard"|"rate_limit"|"not_logged_in" })`.
   It checks the target (a Claude account in the table, not the current one, logged in, under the usage limit), copies the transcript
   (`terminals.copyTranscript`; if that fails a NEW terminal starts on the target with a hand-off note and the old one is left alone),
   stops the old process only after a good copy, resumes the same terminal id on the target keeping its allowed/disallowed tools, waits
   until Claude is ready (rolling back to the old account if it never starts), and broadcasts the `v2_term_swap` steps plus a
   `{ type: "swap" }` marker for every reason. A carry-on prompt follows for `guard`, `rate_limit` and `not_logged_in`, never for `user`.
   Callers: the swap route in `v2/terminal-bridge.js` (`user`), `terminal-guard.js` (`guard`, which compacts before it asks) and
   `workflow/termsession.js` (`rate_limit`/`not_logged_in`; `workflow/accountpool.js` only DECIDES which account).

The old `swap.js` planner (a pure "how would this chat move" function) was never wired in and is gone. The "Compact into a new chat" option
(a crosstalk-style summary handoff to a linked chat) is not implemented.

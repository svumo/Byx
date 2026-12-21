# v2 terminal bridge and web push (contract)

The bridge (`terminal-bridge.js`, with `transcript.js` and `push.js`) talks to the terminals of `terminals.js` through `terms.get(id)`, `terms.submit`, `terms.write`,
`terms.create`, `terms.resume` and `terms.kill`. The raw terminal is `/term-ws?id=<terminal id>` (xterm.js); the bridge adds a structured view of the same CLI process.

Gates: HTTP routes sit after the identity and step-up gates in `server.js`; every POST also needs `writeAllowed(req)` (same origin,
`x-byx: 1`, JSON). The ws messages arrive on the existing authenticated `/ws`.

## What a real Claude Code terminal writes (captured from one real run on one account, 2026-11-15)

Claude Code `claude-sonnet-5-5`, default permission mode, started by `terminals.js`. Fixtures are in `test/fixtures/v2-term/`.

**Hook events** (`<dataDir>/terminals/<id>.events.jsonl`, one JSON per line, written by `terminal-hook.js`):
`{ t, session_id, transcript_path, cwd, hook_event_name, ... }` plus per event:

| `hook_event_name` | extra fields seen |
|---|---|
| `SessionStart` | `source:"startup"`, `model` |
| `UserPromptSubmit` | `prompt_id`, `permission_mode`, `prompt` |
| `Stop` | `prompt_id`, `permission_mode`, `last_assistant_message`, `stop_hook_active`, `effort:{level}` |
| `Notification` | `prompt_id`, `message:"Claude needs your permission"`, `notification_type:"permission_prompt"` |
| `StopFailure` | not seen live; `terminals.js` reads `error`, `error_details`, `message` (`rate_limit`, `billing_error`, auth text) |

`transcript_path` is `<account config dir>\projects\<cwd with : \ / replaced by ->\<session id>.jsonl`.

**Transcript lines** (`<session id>.jsonl`). Only four `type`s matter; the rest are bookkeeping and are ignored
(`attachment`, `last-prompt`, `mode`, `permission-mode`, `session-owner`, `atis-latch`, `ai-title` (used for a title), `file-history-snapshot`,
`file-history-delta`, `api-request`, `api-request-blob`, `api-request-shape`, `tools-used`, `system/stop_hook_summary`, `system/informational`):

- `user` with `message.content` a **string** = what the person typed (`promptId`, `uuid`, `timestamp`, `origin.kind:"human"`).
- `user` with `message.content` an **array** holding `{ type:"tool_result", tool_use_id, content }` = a tool's answer (also `toolUseResult`,
  `permissionDecision:{ decision:"accept", source:"user_temporary", grantScope:"once" }`).
- `assistant` with `message.id`, `message.content` = an array of **one** block per line (`text`, `tool_use{ id, name, input }`, `thinking`).
  Several lines can share one `message.id` (one per block); `message.usage` has `input_tokens`, `output_tokens`,
  `cache_creation_input_tokens`, `cache_read_input_tokens`. `isSidechain:true` marks a subagent's lines.
- `system` with `subtype:"turn_duration"` (`durationMs`). Compaction is written as `system/compact_boundary` and a user line with
  `isCompactSummary:true`: handled from Claude Code's documented names, **not seen in the live capture** (the fixture for it is synthetic).

**The permission dialog** is a numbered menu drawn in the TUI (no hook says which keys are valid):
`Do you want to create probe.txt?  ❯ 1. Yes   2. Yes, and switch to accept edits (...) for this session (shift+tab)   3. No   Esc to cancel`.
Pressing the digit alone selects it (**`1` verified live**; `2` and `3` follow from the screen but were not pressed). The option numbers differ
per tool (a Bash prompt has "Yes, and don't ask again for ..."; some prompts have only Yes/No), so the bridge reads them from the screen.

**The PermissionRequest hook (answers from the chat without keys).** Claude Code 2.1.329 runs a `PermissionRequest` hook when a permission dialog is about to show, beside the
dialog (the dialog still draws; the first answer wins). The hook (`terminal-perm-hook.js`, protocol in `terminal-perm.js`) gets `tool_name`, `tool_input` and
`permission_suggestions` and may print `{ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow"|"deny", message?, updatedPermissions? } } }`; printing nothing leaves the
dialog to Claude Code. Byx's hook holds the step (up to ~5 min), the chat card is drawn from the request (Yes / Yes for this session when Claude offered a session-scoped suggestion / No / Answer in the
terminal instead) and the answer is written back through plain files in `<dataDir>/<id>.perm/`. It never holds `AskUserQuestion` or `ExitPlanMode` (answering those would answer for the person), and it
answers nothing at all when the server's heartbeat file is stale. Verified live with an interactive Claude Code in a pty: allow, defer (the real dialog shows), an answer typed in the raw Terminal tab
(the hook is released once the dialog was seen and is gone). Screen reading stays as the fallback for everything the hook does not hold.

## The normalised stream

`items` is an ordered array. Every item has `id` (stable; the same id replaces the old item), `type` and `at` (ms since epoch).

```jsonc
{ "type": "message", "id": "msg_011C...", "role": "assistant", "at": 1794709905782, "model": "claude-sonnet-5-5",
  "sidechain": false,
  "blocks": [
    { "type": "text", "text": "hi" },
    { "type": "thinking", "text": "..." },
    { "type": "image", "mediaType": "image/png" },                       // pixels are never sent
    { "type": "tool_use", "id": "toolu_01...", "name": "Write", "label": "probe.txt", "input": { "file_path": "...", "content": "hi" },
      "status": "running" | "done" | "error",
      "result": { "text": "File created successfully ...", "isError": false, "decision": "once" | "session" | "denied" | null,
                  "images": [{ "name": "t1-123456789012-a1b2c3.png", "mediaType": "image/png" }], "imagesLeft": 1 } }      // images/imagesLeft only when the tool returned pictures
  ],
  "usage": { "input": 2, "output": 152, "cacheWrite": 24639, "cacheRead": 38726 } }            // assistant only
{ "type": "message", "id": "68289cb3-...", "role": "user", "at": ..., "blocks": [{ "type": "text", "text": "Reply with exactly: hi" }] }
{ "type": "turn_end", "id": "...", "at": ..., "durationMs": 2811 }
{ "type": "compact", "id": "...", "at": ..., "text": "summary..." }
```

Rules: a `tool_result` is merged into the `tool_use` block it answers (`status`/`result`), so the stream has no separate tool-result
messages; an unmatched result becomes a user message with a `{ "type":"tool_result", "toolUseId", "text", "isError" }` block. Long
strings are clamped (`input` strings 4000 chars, results 8000) with `"truncated": true` on the block. A tool's pictures (a Read of a .png, an MCP screenshot) are
never sent as bytes: the bridge saves each one into `<data>/term-images` (named by its content) and `result.images` names it, fetched from `GET /api/v2/term-images/<name>`
like a pasted picture; at most 4 a result, the rest (or any that is not a real PNG, JPEG, GIF or WebP) counted in `imagesLeft`. Sidechain (subagent) messages are
included with `sidechain: true`; fold them under the tool call that started them or hide them. Bookkeeping, hook attachments, `isMeta` lines
and Claude's own system reminders are never sent.

## Background work (Claude Code)

A chat whose turn is over can still have a **sub-agent** (Agent with `run_in_background`), a **background job** (Bash with `run_in_background`) or a **Monitor** running. The status stays `idle`
(note delivery, the model chips and the cap all read it); `summary.background = { agents, jobs, monitors }` says what is open, present only while the total is above 0, and the pages show
such a chat as Running with "Running · 1 sub-agent, 2 background jobs" (agents, jobs, monitors in that order). The same field rides on `v2_term_state`. The ledger is
`createLedger` in `src/terminals/transcript/claude.ts`, fed by a light scan of the session file in `src/terminals/bridge/transcript-tail.ts` (`readBackground`: whether or not anyone has the chat
open); the lines it reads are in `test/fixtures/v2-term/claude-background.jsonl` (real line shapes, trimmed and redacted: ids, paths and prompts are made up).

| | Launch line (a user line with a `tool_result`; the field is on the line's `toolUseResult`) | End line |
|---|---|---|
| Bash job | `toolUseResult.backgroundTaskId` (the same id is in the result text: "Command running in background with ID: ...") | a `<task-notification>` with that `<task-id>` and a `<status>` |
| Agent | `toolUseResult.isAsync: true`, `status: "async_launched"`, `agentId` | the same, `<task-id>` = the agent id |
| Monitor | `toolUseResult.taskId`, `timeoutMs`, `persistent` | the same, when its stream ends or it expires; each event before that is a `<task-notification>` with an `<event>` and **no** `<status>` (the watch goes on) |

The end line is a user line whose `message.content` is the text `<task-notification>\n<task-id>..</task-id>\n<tool-use-id>..</tool-use-id>\n<output-file>..</output-file>\n<status>completed</status>\n<summary>..</summary>\n</task-notification>`
(`origin.kind: "task-notification"`); when it arrived while a turn ran it is a `{ type: "attachment", attachment: { type: "queued_command", prompt: "<task-notification>..." } }` line instead. Both close the id.
`<status>` is `completed`, `failed`, `killed` (stopped from /tasks, or by Claude) or `stopped`. The text of a notification is never shown in the chat (base.ts INJECTED).
Provenance: the line shapes were read from real Claude Code 2.1.x session files (Bash and Agent launches, Monitor start, `completed`, `killed`, `failed` and `stopped` notifications, and the "N background tasks" footer from the captured screens); the fixture is a trimmed, made-up
chat in those shapes. A fresh live run of a /tasks kill was not recorded, so a kill that writes no end line is covered by the footer guard only.
A launch older than the process (`terminals.launchedAt`) belongs to an earlier run and is not counted; an exit, a resume and a restart clear the ledger, because background work dies with its process.
A server start reads the newest 4 MiB of the file.

**Footer guard** (`v2/screen-background.js`): Claude Code's footer line says it too: `⏵⏵ auto mode on · 2 background tasks · /tasks to see subagents · ↓ to manage` (`test/fixtures/v2-term/claude-background-footer.txt`).
`backgroundOfRows(rows)` reads the counts off it (`null` when no footer is on the screen: a dialog covers it). It can only clear: after the footer is visible with no background words on 3 reads at least 1 s apart, the
ledger is cleared (a kill from /tasks may write no end line, and an end line may be missed). It never adds work. The footer's word for a Monitor was not captured live.

What this is not: it does not stop background work (use /tasks in the Terminal tab), it polls nothing, and Codex and Copilot are not covered (docs/codex.md, docs/copilot.md).
A mode or model change asked for while background work runs is queued (`{ queued: true }`) and applied when it has ended (a restart would end it). "Finished its turn" is pushed once per turn: at the Stop when nothing
is open, otherwise when the last item ends. `keepReason` (capacity.ts) is "background work running" while anything is open, so the idle close, recycling and the memory watchdog leave the chat alone.

## Status

`status` is one of:

| value | meaning | colour in the design |
|---|---|---|
| `starting` | process up, `SessionStart` not seen yet | grey, pulsing |
| `running` | a turn is in progress (`UserPromptSubmit` seen, no `Stop` yet) | green, pulsing |
| `idle` | at the prompt | grey |
| `needs_you` | a permission or question dialog is open (`needs`) | amber |
| `failed` | the last turn ended with `StopFailure` (`failure`) | red |
| `stopped` | no process (killed, exited, or the server restarted); `resume` brings it back | hollow grey |

`needs`: `{ kind:"permission"|"question"|"plan"|"review", message, at, question, options:[{ n, label, choice }], choices:["allow_once","allow_task","deny"] }`.
Dialogs are read from the PTY screen (`v2/screen.js` + `v2/dialog.js`, `@xterm/headless`), so they are found even when no hook fires; a dialog is confirmed by 2 reads and ended by 2 misses. Extra fields: `page` (`{header,multi,tabs,cursor,submitRow}`) and `form` (`{questions:[{question,header,multiSelect,options:[{label,description}]}]}`, or null when the whole form is not known) for `question`; `review` (`{answers,warning}`) for `review`; `plan` (text, when the transcript has it) for `plan`. Claude Code writes its AskUserQuestion call to the transcript only after it is answered, so `form` comes from the screen: a one-question form is its own page, a form with several questions is paged through once (Right to the last tab, Left back) before the card shows. No emulator (package missing): the old raw-byte read of permission menus.
`choices` lists what this particular dialog offers; `options` is every numbered line so a free-form question can still be answered with
`{ choice:"option", n }`. `failure`: `{ kind:"rate_limit"|"auth"|"billing"|"error", message, at }`. A new prompt clears `failure`.

`summary` (used in lists and in every status message):
`{ id, name, cwd, project, account, model, permissionMode, source, status, needs, failure, live, pid, turns, sid, title, createdAt, lastActiveAt, exitCode, outside, needsLogin }`,
plus `closedIdle`, `memWarn`, `signedInAt`, `credentialNotes` and `background` (see Background work) when there is something to say (`TermSummary` in `src/protocol.ts`).
`project` is the registered project folder name that contains `cwd` (or null).
`permissionMode` is the mode Claude Code is really in, not only the launch mode: the footer line of the screen (`v2/screen-mode.js`: plan / accept edits / bypass permissions / auto / manual mode on, confirmed by 2 reads) or, with no footer, the hook's `permission_mode`. When it differs from the record, `terms.noteMode` updates and persists it without a restart (answering a plan with another mode, Shift+Tab in the raw tab). It never widens the picker: `modes` still leaves out bypass unless BYX_ALLOW_BYPASS=1 or Byx Desktop's "Allow Bypass perms" switch is on.

## WebSocket (on `/ws`; every reply echoes `rid` when the request had one)

| Send | Reply / what follows |
|---|---|
| `{ type:"v2_term_list" }` | `{ type:"v2_term_list", terminals:[summary], accounts:[{ name, modes }], modes }`. `modes` is what the server offers; each account's own `modes` is the part of it that account may be given (no `auto` for Copilot, Codex, provider or routed accounts). A chat on a Linked Server is offered only its account's list. |
| `{ type:"v2_term_open", id, limit? }` | `{ type:"v2_term_snapshot", id, summary, items, truncatedBefore, stats }` then, until `v2_term_close` or the socket closes: `{ type:"v2_term_items", id, upserts:[item] }` and `{ type:"v2_term_status", id, summary }` |
| `{ type:"v2_term_close", id }` | nothing |
| `{ type:"v2_term_send", id, text, images?:[{ mimeType, data }] }` | `{ type:"v2_term_ack", id, op:"send" }`. Images (png/jpeg/webp/gif, base64, at most 4 and 6 MB each) are saved under the data dir and their paths are put in front of the text. |
| `{ type:"v2_term_attach_image", id, images:[{ mimeType, data }] }` | `{ type:"v2_term_ack", id, op:"attach_image", paths:[...] }`. For a picture pasted into the raw Terminal tab: the images (same rules as `send`, at least one) are saved under the data folder and their server paths come back; the page then types `[image: <path>] ` into the terminal over `/term-ws` (no Enter). Not a message: nothing is submitted and no change notes are delivered. Refused with `not_running` for a stopped terminal (nothing saved), `no_such_terminal`, `bad_request` for a bad or missing image. |
| `{ type:"v2_term_interrupt", id }` | ack, then a `v2_term_status` with `status:"idle"` |
| `{ type:"v2_term_answer", id, choice:"allow_once"\|"allow_task"\|"deny"\|"option", n? }` | ack, then `v2_term_status` (`running`). The bridge presses the digit the open dialog assigns to that choice. |
| `{ type:"v2_term_answer", id, choice:"form", answers:[{ picks:[option index], other? }], page? }` | fills in an AskUserQuestion form key by key (`v2/form-answer.js`), checks the review page against the picks, then submits. The questions are the server's own; the page only sends picks. `page:true` answers just the one question on screen. Errors: `bad_request` (answer does not fit), `no_prompt` (screen no longer matches; nothing more is sent, finish in the Terminal tab). |
| `{ type:"v2_term_create", cwd?, project?, account, model?, permissionMode?, name?, worktree?, text? }` | `{ type:"v2_term_created", terminal: summary, worktree: { branch, dir } \| null }`. The folder is `project` (a registered project name, or `"~"` for home) or a `cwd` that is home or inside a registered project: never an arbitrary path. `account` empty means the server's active account. `worktree: true` or `{ name }` makes a git worktree `<home>\byx-worktrees\<short>` (`BYX_WT_ROOT` overrides the root) on a new branch `byx/<short>` and starts the terminal there (the same sub-folder if `cwd` was inside the repo). `text` is sent as the first message once Claude is ready. |
| `{ type:"v2_term_resume", id }` / `{ type:"v2_term_stop", id }` | ack + `v2_term_status` |
| `{ type:"v2_term_model", id, model }` | ack with `changed`. Types `/model <alias>` into an idle terminal (Claude aliases for Claude accounts, `glm-*` ids for glm), answers Claude Code's "Switch model?" question with Yes, then records the model. Asked while the terminal is working, waiting for an answer or starting, it is queued (ack `queued: true`) and typed once the turn ends. Refused with `busy` while it is restarting. Note: Claude Code itself saves the choice as that account's default model. |
| `{ type:"v2_term_mode", id, mode:"plan"\|"acceptEdits"\|"auto"\|"default" }` | ack with `changed`. The mode is a launch flag, so the terminal is stopped and resumed with the new `--permission-mode` (same terminal id, same session; a terminal with no conversation yet restarts fresh). After a restart of a Claude terminal the footer is read once (never for Copilot or Codex, whose footers do not say the mode): if Claude Code really started in another mode (no Auto on this account or version), that mode is recorded and the ack is `{ mode, restarted: true, notAvailable: true, wanted }`; with no footer on the screen the ack is the plain one. `auto` is for Claude accounts only (Copilot, Codex and provider accounts refuse it). While Claude works, Shift+Tab is never used for Auto, in or out (whether Auto is in the cycle depends on the account and version, so a key cannot be proven safe): Auto, and a change away from Auto, waits for the restart at idle. Plan, Edits allowed and Bypass go in with Shift+Tab as they always did. A failed restart goes back to the old mode. A stopped terminal only records the mode for its next start. Asked while the terminal is working, waiting for an answer or starting, it is queued (ack `queued: true`): while Claude works with no question on the screen it goes in live with Shift+Tab until the footer shows it (no restart); whatever is still owed at idle restarts as above. `bypassPermissions` asked while a permission request waits allows that request first (ack `answered: true`). |

`v2_term_mode_note` (server to page, `{ id, mode, wanted, notAvailable: true }`, sent to the chat's subscribers) says Auto did not take when no ack can carry it: a mode queued while Claude worked and restarted at idle, a chat started in Auto (`v2_term_create` with `permissionMode: "auto"`, read once after its first ready), a stopped chat that was set to Auto and then resumed (`v2_term_resume`, same single read), and a chat that dropped out of Auto by itself within 20 seconds of being told it was in Auto (read by the footer follow, no polling; not when the person pressed a key in the Terminal tab since). What was asked for at create or resume is what is compared, not what the bridge tick has recorded since. A mode the account cannot have (Auto on Copilot, Codex, provider or routed accounts) starts in `default` whichever door asked, because the terminal manager itself (`create`) checks it, so `POST /api/terminals/new` and `POST /api/new` too. `accounts[].modes` of `v2_term_list` is worked out once and kept until the account table, the Bypass switch or a minute changes.

`v2_term_model` is only acked (and the model only recorded) once Claude Code printed "Set model to ..."; otherwise it answers `failed`. While a model or mode change is running, `v2_term_send`, `v2_term_answer` and `v2_term_interrupt` are refused with `busy`; the page keeps a queued message and tries again. A failed `v2_term_mode` says what is really running: the old mode when the old process would not stop, the new mode when the new process is up but its account is signed out.

After a `v2_term_interrupt`, the next `v2_term_send` first clears the input box (Ctrl+U), because Claude Code puts a prompt that was stopped before it answered back into the box.

`v2_term_send` with `force:true` is "Send now". When the terminal is working it presses Escape once (inside the same one-writer-at-a-time lock as every other paste), waits up to `interruptMs + 1500` ms for the turn to end, clears the box, and sends; the ack then carries `interrupted:true`. A terminal that is already idle gets no Escape (a second Escape would open Claude Code's rewind menu). It is refused with `busy` while a dialog is open (Escape would answer the dialog with a denial) and when Claude does not stop in time, in which case nothing is typed.

`stats` is `{ tokens, window, pct, model, title, partial }`: the context size of the newest main-thread assistant message (window is a guess from the model name),
the Claude-written title, and `partial:true` when the session file was so large (over 12 MB) that only its newest part was read. The transcript of a terminal is
only tailed while someone has it open (or asked for it in the last minute); if the session file changes every open client gets a fresh
`v2_term_snapshot`. `v2_term_send` is refused with `busy` while a dialog is open (answer it first) and `not_running` for a stopped terminal.

Errors: `{ type:"v2_term_error", id?, op, error, code }`; `code` is one of `no_such_terminal`, `not_running`, `bad_request`, `busy`,
`no_prompt`, `not_offered`, `not_git`, `unknown_account`, `failed`.

Broadcast to every client (no open needed): `{ type:"v2_term_state", id, status, needs, failure, turns, name, project }` whenever a status changes.

## HTTP

| Route | Method | Body | Reply |
|---|---|---|---|
| `/api/v2/term` | GET | | `{ ok, terminals:[summary], accounts }` |
| `/api/v2/term/<id>/transcript` | GET | `?limit=300` | `{ ok, summary, items, truncatedBefore, stats }` |
| `/api/v2/push/key` | GET | | `{ ok, publicKey }` (VAPID, application server key) |
| `/api/v2/push/subscribe` | POST | `{ subscription:{ endpoint, keys:{ p256dh, auth } } }` | `{ ok, subscribed:true }` |
| `/api/v2/push/unsubscribe` | POST | `{ endpoint }` | `{ ok }` |
| `/api/v2/push/status` | GET | | `{ ok, publicKey, subscriptions:n, prefs:{ needsYou, failed, review, anyFinish } }` (prefs with the defaults filled in) |
| `/api/v2/push/test` | POST | | sends a test notification to this person's subscriptions: `{ ok, sent, failed }` |

Per-login settings gain an optional `notify`: `POST /api/v2/settings { notify:{ needsYou:true, failed:true, review:true, anyFinish:false } }`
(any subset). It is only present in `GET /api/v2/settings` once it has been set; `/api/v2/push/status` always returns the resolved prefs.

## Web push

- Keys: one VAPID pair, generated on first use into `<dataDir>/push-vapid.json` (`data/` is git-ignored). Only the public key is ever returned.
- Subscriptions are stored per Tailscale login in `<dataDir>/push-subs.json` (at most 10 per login; a browser that subscribes under another login moves to
  it); an endpoint that answers 404/410 is deleted. Only https endpoints on the real push services are accepted (`*.googleapis.com`,
  `*.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com`), because the server POSTs to whatever the browser hands it.
- `web-push` is loaded lazily: on a host that has not run `npm ci`, the server still starts and `/api/v2/push/key` and `/status` answer 503.
  The VAPID `subject` is `mailto:byx@localhost.invalid` unless `BYX_PUSH_SUBJECT` is set.
- Sent for: `needs_you` and `failed` (terminals), `link` (a Byx Desktop asks to link; it follows the `needsYou` choice) and `finished` only if `anyFinish`. The
  `review` kind and its choice are accepted by `notify()`; Byx sends none itself. The payload is `{ title, body, url, tag, kind }` (`url` opens the chat or the
  page the notification is about); it never contains transcript text. The same (tag) is not sent twice within 60 s.
- Service worker: `/v2/sw.js` (from `web/public/sw.js`), push + notificationclick only. `web/src/lib/push.js` exports
  `pushSupported()`, `enablePush()`, `disablePush()`. It needs a secure context: the tailnet HTTPS address, not plain `http://127.0.0.1`.
- A real notification cannot be tested without a real device. The server side is tested with a fake push sender.

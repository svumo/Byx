> **Contributor notes, partly out of date.** Written in the private codebase. Usage polling, the usage guard, moving a chat to another account, the deploy script and workflows are not part of Byx 1.0.0, and the routes and messages below that mention them do not exist. The code is the source of truth.

# v2 terminal bridge and web push (contract)

Lane D2. Everything here is additive: new files under `v2/` (`transcript.js`, `terminal-bridge.js`, `push.js`), a few marked lines in `v2/index.js`
(`// D2`), two extra arguments in the `createV2(...)` call in `server.js` (`termAccounts`, `defaultAccount`; the bridge uses the `terminals` argument the task core already gets) and `ws` added to the
context `server.js` hands to `V2.handleWs`. `v2/settings.js` gains the `notify` key. `terminals.js` is not changed. The bridge talks to the existing terminals through `terms.get(id)`
(the same object `terminals.js` keeps), `terms.submit`, `terms.write`, `terms.create`, `terms.resume`, `terms.kill`,
`terms.copyTranscript`. The raw terminal is still `/term-ws?id=<terminal id>` (xterm.js); the bridge adds a structured view of the
same Claude Code process.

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
{ "type": "swap", "id": "swap-1794710000000", "at": 1794710000000, "from": "spare", "to": "work" }
```

Rules: a `tool_result` is merged into the `tool_use` block it answers (`status`/`result`), so the stream has no separate tool-result
messages; an unmatched result becomes a user message with a `{ "type":"tool_result", "toolUseId", "text", "isError" }` block. Long
strings are clamped (`input` strings 4000 chars, results 8000) with `"truncated": true` on the block. A tool's pictures (a Read of a .png, an MCP screenshot) are
never sent as bytes: the bridge saves each one into `<data>/term-images` (named by its content) and `result.images` names it, fetched from `GET /api/v2/term-images/<name>`
like a pasted picture; at most 4 a result, the rest (or any that is not a real PNG, JPEG, GIF or WebP) counted in `imagesLeft`. Sidechain (subagent) messages are
included with `sidechain: true`; fold them under the tool call that started them or hide them. Bookkeeping, hook attachments, `isMeta` lines
and Claude's own system reminders are never sent.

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
`{ id, name, cwd, project, account, model, permissionMode, source, status, needs, failure, live, pid, turns, sid, title, createdAt, lastActiveAt, exitCode }`.
`project` is the registered project folder name that contains `cwd` (or null).
`permissionMode` is the mode Claude Code is really in, not only the launch mode: the footer line of the screen (`v2/screen-mode.js`: plan / accept edits / bypass permissions / auto / manual mode on, confirmed by 2 reads) or, with no footer, the hook's `permission_mode`. When it differs from the record, `terms.noteMode` updates and persists it without a restart (answering a plan with another mode, Shift+Tab in the raw tab). It never widens the picker: `modes` still leaves out bypass unless BYX_ALLOW_BYPASS=1.

## WebSocket (on `/ws`; every reply echoes `rid` when the request had one)

| Send | Reply / what follows |
|---|---|
| `{ type:"v2_term_list" }` | `{ type:"v2_term_list", terminals:[summary], accounts:[...] }` |
| `{ type:"v2_term_open", id, limit? }` | `{ type:"v2_term_snapshot", id, summary, items, truncatedBefore, stats }` then, until `v2_term_close` or the socket closes: `{ type:"v2_term_items", id, upserts:[item] }` and `{ type:"v2_term_status", id, summary }` |
| `{ type:"v2_term_close", id }` | nothing |
| `{ type:"v2_term_send", id, text, images?:[{ mimeType, data }] }` | `{ type:"v2_term_ack", id, op:"send" }`. Images (png/jpeg/webp/gif, base64, at most 4 and 6 MB each) are saved under the data dir and their paths are put in front of the text. |
| `{ type:"v2_term_attach_image", id, images:[{ mimeType, data }] }` | `{ type:"v2_term_ack", id, op:"attach_image", paths:[...] }`. For a picture pasted into the raw Terminal tab: the images (same rules as `send`, at least one) are saved under the data folder and their server paths come back; the page then types `[image: <path>] ` into the terminal over `/term-ws` (no Enter). Not a message: nothing is submitted and no change notes are delivered. Refused with `not_running` for a stopped terminal (nothing saved), `no_such_terminal`, `bad_request` for a bad or missing image. |
| `{ type:"v2_term_interrupt", id }` | ack, then a `v2_term_status` with `status:"idle"` |
| `{ type:"v2_term_answer", id, choice:"allow_once"\|"allow_task"\|"deny"\|"option", n? }` | ack, then `v2_term_status` (`running`). The bridge presses the digit the open dialog assigns to that choice. |
| `{ type:"v2_term_answer", id, choice:"form", answers:[{ picks:[option index], other? }], page? }` | fills in an AskUserQuestion form key by key (`v2/form-answer.js`), checks the review page against the picks, then submits. The questions are the server's own; the page only sends picks. `page:true` answers just the one question on screen. Errors: `bad_request` (answer does not fit), `no_prompt` (screen no longer matches; nothing more is sent, finish in the Terminal tab). |
| `{ type:"v2_term_create", cwd?, project?, account, model?, permissionMode?, name?, worktree?, text? }` | `{ type:"v2_term_created", terminal: summary, worktree: { branch, dir } \| null }`. The folder is `project` (a registered project name, or `"~"` for home) or a `cwd` that is home or inside a registered project: never an arbitrary path. `account` empty means the server's active account. `worktree: true` or `{ name }` makes a git worktree `<home>\byx-worktrees\<short>` (`BYX_WT_ROOT` overrides the root) on a new branch `byx/<short>` and starts the terminal there (the same sub-folder if `cwd` was inside the repo). `text` is sent as the first message once Claude is ready. |
| `{ type:"v2_term_resume", id }` / `{ type:"v2_term_stop", id }` | ack + `v2_term_status` |
| `{ type:"v2_term_model", id, model }` | ack with `changed`. Types `/model <alias>` into an idle terminal (Claude aliases for Claude accounts, `glm-*` ids for glm), answers Claude Code's "Switch model?" question with Yes, then records the model. Asked while the terminal is working, waiting for an answer or starting, it is queued (ack `queued: true`) and typed once the turn ends. Refused with `busy` while it is moving or restarting. Note: Claude Code itself saves the choice as that account's default model. |
| `{ type:"v2_term_mode", id, mode:"plan"\|"acceptEdits"\|"default" }` | ack with `changed`. The mode is a launch flag, so the terminal is stopped and resumed with the new `--permission-mode` (same terminal id, same session; a terminal with no conversation yet restarts fresh). A failed restart goes back to the old mode. A stopped terminal only records the mode for its next start. Asked while the terminal is working, waiting for an answer or starting, it is queued (ack `queued: true`): while Claude works with no question on the screen it goes in live with Shift+Tab until the footer shows it (no restart); whatever is still owed at idle restarts as above. `bypassPermissions` asked while a permission request waits allows that request first (ack `answered: true`). |

`v2_term_model` is only acked (and the model only recorded) once Claude Code printed "Set model to ..."; otherwise it answers `failed`. While a model or mode change is running, and while the usage guard is `pausing`, `compacting` or `moving` the terminal, `v2_term_send`, `v2_term_answer` and (for a change in flight) `v2_term_interrupt` are refused with `busy`; the page keeps a queued message and tries again. A failed `v2_term_mode` says what is really running: the old mode when the old process would not stop, the new mode when the new process is up but its account is signed out.

After a `v2_term_interrupt`, the next `v2_term_send` first clears the input box (Ctrl+U), because Claude Code puts a prompt that was stopped before it answered back into the box.

`v2_term_send` with `force:true` is "Send now". When the terminal is working it presses Escape once (inside the same one-writer-at-a-time lock as every other paste), waits up to `interruptMs + 1500` ms for the turn to end, clears the box, and sends; the ack then carries `interrupted:true`. A terminal that is already idle gets no Escape (a second Escape would open Claude Code's rewind menu). It is refused with `busy` while a dialog is open (Escape would answer the dialog with a denial) and when Claude does not stop in time, in which case nothing is typed.

`stats` is `{ tokens, window, pct, model, title, partial }`: the context size of the newest main-thread assistant message (window is a guess from the model name),
the Claude-written title, and `partial:true` when the session file was so large (over 12 MB) that only its newest part was read. The transcript of a terminal is
only tailed while someone has it open (or asked for it in the last minute); if the session file changes (an account swap) every open client gets a fresh
`v2_term_snapshot`. `v2_term_send` is refused with `busy` while a dialog is open (answer it first) and `not_running` for a stopped terminal.

Errors: `{ type:"v2_term_error", id?, op, error, code }`; `code` is one of `no_such_terminal`, `not_running`, `bad_request`, `busy`,
`no_prompt`, `not_offered`, `not_git`, `unknown_account`, `failed`.

Broadcast to every client (no open needed): `{ type:"v2_term_state", id, status, needs, failure, name, project }` whenever a status changes, and
`{ type:"v2_term_swap", id, step:"copying"|"stopping"|"resuming"|"done"|"failed", from, to, error? }` while a swap runs.

## HTTP

| Route | Method | Body | Reply |
|---|---|---|---|
| `/api/v2/term` | GET | | `{ ok, terminals:[summary], accounts }` |
| `/api/v2/term/<id>/transcript` | GET | `?limit=300` | `{ ok, summary, items, truncatedBefore, stats }` |
| `/api/v2/term/<id>/swap` | POST | `{ to, reason?, carryOn? }` (`carryOn:true` on a user move also asks the new account to carry on with the last message) | `{ ok, id, from, to, resumed, marker }` or `{ ok:false, error, code }` (HTTP 404 `no_such_terminal`, 400 `bad_request`/`unknown_account`, 409 `busy`/`not_logged_in`/`over_limit`/`no_prompt`, 500 `failed`). The work is `terminal-move.js` (see v2/README.md, Account swap). The terminal id, session id, allowed/disallowed tools and everything attached to it stay the same. The target must be a Claude account, logged in and under the usage limit (`not_logged_in`, `over_limit` otherwise). A user swap needs a terminal that is idle, failed or stopped (`busy` while it is running, starting or waiting for you). If resuming on the new account fails, the terminal is put back on the old account (`failed`). A stopped terminal is only moved (`resumed:false`); Resume starts it on the new account. **Hand-off fallback:** when `copyTranscript` cannot copy (for example no transcript yet), a NEW terminal starts on the new account with a hand-off note (last request and last reply from the transcript) as its first message and the old terminal is left running on its old account: `{ ok, id:<new id>, previousId, from, to, resumed:false, handoff:true, marker }`. `reason` is `"user"` (default) or `"guard"`: with `guard` the call answers the usage guard's question for that terminal (phase `choose`), `to` is the account to carry on with and `""` means stay; the guard then compacted first and a carry-on prompt is typed after the move. |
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
- Sent for: `needs_you` and `failed` (terminals), `review` (called by the tasks lane: `V2.push.notify({ kind:"review", title, body, tag })`),
  and `finished` only if `anyFinish`. The payload is `{ title, body, url:"/v2/#/tasks/needs-you", tag, kind }`; it never contains transcript text.
  The same (tag) is not sent twice within 60 s.
- Service worker: `/v2/sw.js` (from `web/public/sw.js`), push + notificationclick only. `web/src/lib/push.js` exports
  `pushSupported()`, `enablePush()`, `disablePush()`. It needs a secure context: the tailnet HTTPS address, not plain `http://127.0.0.1`.
- A real notification cannot be tested without a real device. The server side is tested with a fake push sender.
- The `web-push` dependency is new: `deploy.ps1` refuses on changed dependencies, so run `npm ci` on the host before deploying.

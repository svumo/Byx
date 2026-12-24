# MCP

Byx keeps your MCP servers in one file. The Library lists them, says what each one needs and whether it is ready, and chats get them as launch flags when they start. Nothing is written into any tool's folder.

## Byx's one MCP file

- File: `~/.byx/mcp.json` by default (`<data>/mcp.json` on Byx Desktop); set `BYX_MCP` to use another one. Format: an `mcpServers` map, the same as Claude Code's `.mcp.json` (`url` + `headers`, or `command` + `args` + `env`).
- Secrets do not belong in the file. Use `${NAME}` references; the page shows only the names and whether each is set, never a value. An http server can use `headersHelper` (a command that prints the headers) so no token is stored at all.
- You edit the file yourself. Byx writes it in one case only: when you adopt a server (below), and when you undo that.

## Adopting a server an account already has

After you allowed the scan ([library.md](library.md#scan)), My setup lists the servers each Claude Code and Codex account has: for Claude Code the `mcpServers` key and the `projects[<path>].mcpServers` keys of `.claude.json`, for Codex the `[mcp_servers.*]` tables of `config.toml`. Nothing else in those files is used. The list shows names of variables and headers, and a hint with secret-looking parts hidden. A value never leaves the server.

**Adopt** copies one server into Byx's file:

- The server is read again from the account's own file, never from what the page sent.
- Every `env` and header value becomes a `${NAME}` reference, unless it is clearly not a secret (a switch, a short number, one plain word, a path, an address with no login). The value itself is dropped: not written, not logged, not answered.
- On the command line, the word after a long flag that names a secret becomes a reference named after the flag: `--pw x` becomes `--pw ${PW}`, `--api-key=x` becomes `--api-key=${API_KEY}`. This is for flags whose name ends in pw, pass, password, passphrase, token, secret, key, apikey, auth, cred, credential, otp, pin or bearer. When the server also has a variable of that name, the reference gets `_ARG` at the end. The map shows such a value as dots.
- Any other secret in the command line, the url or the headers helper refuses the server ("Add this one by hand"), because nothing there says what to call it: a word after a short flag (`-p x`), a word on its own, an address with a login (`user:password@host`), a command typed as one line. So does a flag that only holds such a word (`--max-tokens`, `--key-file`, `--pwd`, `--session-id`) or a switch (`--no-auth`): its value is dots and nothing is swapped for a variable. The rule refuses too much on purpose: a long file name with several digits can be refused as well.
- The command line is judged word by word, and a word passes only when it is clearly harmless: a flag (`-y`, `--port`), a plain word, a number, a lower-case package or file name, a path, an address with no login, a `${NAME}` reference. Anything else could be a plain password (`-pSECRET`, a word after `-u` or `-k`, a word of letters and digits after any flag, `user:password`, a word with punctuation), so it is shown as dots and the server is not adopted. The same rule decides what the map, the MCP list and the Library's list show of a command line.
- A headers helper is a command line too, and goes through the same word-by-word rule: a word of it that is not clearly harmless refuses the server, with the command line's own reason. PowerShell's own switches (`-NoProfile`, `-NoLogo`, `-NonInteractive`, `-ExecutionPolicy`, `-File`) count as flags, so a helper started as `powershell -NoProfile -ExecutionPolicy Bypass -File <path>` is adopted.
- Only the fields a server has are copied (type, command, args, env, url, headers, headersHelper). Other keys in the account's entry are left behind.
- The account's own `.claude.json` or `config.toml` is **never written**. The server stays there too, and the map says "also set in" that account.
- When Byx's file already has that name with other settings, the adopt answers 409; adopting it under another name keeps both. "Adopt all" skips such a server.
- The answer names the variables the server needs. Add each under Library > Credentials with "Load into the chat's environment", or set it on the machine.

An adopt can be undone: the entry is removed from Byx's file only while it is still what the adopt wrote. A server you changed since is kept. Byx's file is not in any git history, since it may hold values you typed; the undo works from Byx's own list of what it added.

## Use only Byx's MCP servers

A setting with three states: not decided, on, off. The first adopt turns it on and says so. Once you set it yourself, an adopt never changes it again. Undoing the adopt that turned it on puts it back to "not decided".

While it is on, a chat **started in Byx** gets:

| Tool | What the chat gets |
|---|---|
| Claude Code | `--strict-mcp-config --mcp-config <file>`, where the file (one per chat, owner-only, beside the chat's other state in `<data>/terminals`, removed with the chat) holds Byx's servers plus this project's approved ones. Strict turns every other source off, so the account's own servers do not load in that chat. A server whose `${NAME}` is set neither on the machine nor as a loadable credential is left out |
| Codex | one `-c mcp_servers={...}` override with Byx's servers that need no secret, and `enabled=false` for each server the account's own `config.toml` names. Codex has no strict flag and merges an override into its config key by key, so this is how the account's servers are turned off. A name both have is given only when both say the same thing; otherwise it is off |
| Copilot | not covered: it gets what it got before |

- **Codex needs the scan allowed.** Turning the account's servers off needs their names, which are read from `config.toml` at chat start. While the scan is not allowed, or the file cannot be read, a Codex chat keeps the flags it had before the setting.
- **Project servers need your yes.** A server passed by flag skips Claude Code's own "trust this project's servers" question, so a cloned repository could otherwise run a command unasked. Byx lists the servers in a project's `.mcp.json` (from the chat's folder up to the repository's top), and one is passed only after you turn on "Use in Byx chats" for it. The yes is pinned to the definition: when the file changes, the server is off again until you allow it again. Every worktree of one repository shares the yes. On a name both have, the project's server wins.
- **A server that is left out is always said.** Each time a chat starts, Byx's log has one line per server the chat does not get, with the reason (names only, never a value): a variable that is not set, a name Codex does not take, an SSE server (Codex has none), a server that needs a secret, or a name the Codex account's own `config.toml` has with other settings. The page says it too: a server's row names the Codex accounts that do not get it and why, and a project server's row says "Needs NAME" for a variable that is not set.
- **Chats started outside Byx are not changed.** A running chat keeps its servers until its next start or resume.
- If the chat's file cannot be written, a Claude Code chat starts strict with no servers of Byx's. A failure never opens the account's own servers up again.

While the setting is off or not decided, chats get what they got before: with Share my setup on and its MCP item ticked, Byx's servers are added beside the account's own ([accounts.md](accounts.md#share-my-setup-between-accounts)).

Checked with codex-cli 0.172.0 on a temporary `CODEX_HOME` (`codex mcp list`); not checked against a signed-in Codex.

Code: `server/mcp.js`, `v2/setup-mcp.js`, `web/src/lib/mcpView.js`. Routes: `GET /api/v2/mcp`, `GET/POST /api/v2/setup/mcp` (adopt, adopt-all, only, approve, undo). State: `<data>/setup/mcp.json` (the setting, the approvals, the list of adopts). If that file cannot be read it is kept as `mcp.json.broken` and a new one is started.

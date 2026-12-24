# 0006: The setup scan may read inside login folders, after one explicit yes

## Decision

Until now Byx read nothing inside a login folder beyond a few named things:

- the signed-in email
- session files of a chat
- `lstat` and `readlink` of the items Share my setup links
- the Library's skill list: the first 8 KB of each `skills/*/SKILL.md`, for the name and description (`v2/skills.js`, no yes asked)
- Project memory, once the person turned it on in Share my setup: the list of `projects/` and the memory notes there
 The setup scan relaxes that, in one bounded way.

After the person presses **Scan my setup**, and only then, Byx may read these files in each Claude Code and Codex account folder, and in tool folders it found that are not accounts yet:

- `skills/*/SKILL.md` and the files of a skill folder (for a content hash)
- `plugins/installed_plugins.json` and the skills of an installed plugin that lies inside `plugins`
- `CLAUDE.md`, `AGENTS.md`, `commands/**/*.md`, `agents/*.md`
- the `mcpServers` key and the `projects[<path>].mcpServers` keys of `.claude.json`, and the `[mcp_servers.*]` tables of Codex's `config.toml`
- the notes in `projects/<project>/memory`

The yes is off until pressed, is saved in `<data>/setup/consent.json` (once per Byx install, with who and when), is written to the audit log, and can be taken back at any time. With it off, the scan, every adopt that reads a login folder (items, MCP servers, memory) and the undo of a memory adopt answer 403 with the code `consent`, and the kept scan result is dropped.

What stays forbidden, with or without the yes:

- A tool's own login files are never opened: `.credentials.json`, `auth.json`, token files, and no `oauth` key is used by the scan.
- Session and transcript files are not read by the scan.
- A secret is never stored, shown, logged or answered. Of an MCP server only the names of its variables and headers leave the module that read it, plus a hint with the secret-looking parts hidden and a count. On adopt a value becomes a `${NAME}` reference or the server is refused.
- An account's own `.claude.json` and `config.toml` are never written.
- No path comes from a request. Every path is built from the account table and fixed names.
- Nothing is changed by a scan. A change needs its own button press (Adopt), backs the original up first and can be undone.

## Why

A person with two or three accounts already has skills, MCP servers, instructions and memory spread over their login folders. Showing them as one map, and letting each be moved into one store, cannot be done from names alone: it needs the content (to say "same" or "differs") and the server definitions. One clear question, asked once and easy to take back, is more honest than reading quietly or not offering the feature.

## Left out

Copilot folders, Codex custom prompts, Codex's memory database (seen by file name only, shown as not adoptable), and anything on another machine.

## Consequences

- "Byx never reads inside a login folder" is no longer true as a blanket sentence. The docs now say: only after you press Scan my setup, and never a login, and they name the two older reads that need no yes (the Library's skill list and Project memory).
- The Library's skill list still reads the top of each `SKILL.md` without the yes. Putting it behind the yes would be a change in behaviour and is not part of this decision.
- Share my setup itself is unchanged: it still only looks at the few names it links.
- While "Use only Byx's MCP servers" is on, starting a Codex chat reads the server names from that account's `config.toml`, and only while the yes stands. Without it a Codex chat keeps the servers it had before the setting.
- The spec called this ADR 0005. That number was taken by the Workflows ADR in the meantime, so it is 0006.

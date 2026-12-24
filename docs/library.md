# Library

The Library page lists what your chats can use, and where each thing applies. It also holds **My setup**: a map of what your accounts already have, and one store they can all read from.

## What the page lists

- **Skills**: every `SKILL.md` found in your Claude config folders (`~/.claude*/skills`) and in each project's `.claude/skills`. Only the name, the description and where it was found are read for the list. Tick a skill for everywhere, one project, or one chat.
- **MCP servers**: the servers in Byx's one MCP file (see [MCP](mcp.md)).
- **Credentials**: the secrets a chat may use, as references into a password manager (1Password, Dashlane, Bitwarden, Doppler), an environment variable or a hint; never values. Ticked like a skill. Kept per machine in `<library>/credentials.json`. See [SETTINGS.md](SETTINGS.md#credentials).
- **Prompts**: text you save once and paste into a chat. Kept per login in Byx's data folder.
- **Prompt library**: an optional folder of saved skills, commands, agents, MCP definitions and plugins, read-only. Set `BYX_LIBRARY` to its path (default `~/byx-library`). Folders: `skills/<name>/SKILL.md`, `commands/*.md`, `agents/*.md`, `mcp/*.json`, `plugins/<tag>/installed_plugins.json`. Secrets in MCP definitions are masked on screen.

Code: `server/library.js`, `v2/skills.js`, `v2/attachments.js`, `v2/prompts.js`, `web/src/ui/library.js`. Routes: `GET /api/library`, `GET /api/library/item`, `GET /api/v2/skills`, `/api/v2/attachments`, `/api/v2/prompts`.

## My setup

Three steps, each started by you: **scan** (look), **adopt** (move one thing into the store), **undo**.

### Scan

Nothing inside a login folder is read until you press **Scan my setup**. That yes is saved once per Byx install (`<data>/setup/consent.json`), goes into the audit log, and can be taken back; taking it back drops the scan result and stops every adopt, but undoes nothing. Why this is allowed, and what stays forbidden, is in [ADR 0006](adr/0006-setup-scan-reads-login-folders.md).

A scan looks in every Claude Code and Codex account, and in tool folders Byx found that are not accounts yet (those are listed, never adoptable). Copilot folders are not scanned. It lists five things:

| Kind | Claude Code account | Codex account |
|---|---|---|
| Skills | `skills/*/SKILL.md`, and installed plugins' skills | `skills/*/SKILL.md` |
| Instructions | `CLAUDE.md` | `AGENTS.md` |
| Commands, agents | `commands/**/*.md` (3 levels), `agents/*.md` | not scanned |
| MCP servers | `mcpServers` and `projects[<path>].mcpServers` in `.claude.json` | the `[mcp_servers.*]` tables of `config.toml` |
| Memory | the notes in `projects/<project>/memory` | one row: Codex keeps its memory in a database, not adoptable |
| Project folders | the project paths in `.claude.json` that exist, plus Byx's own project list | none |

It never opens a tool's login files (`.credentials.json`, `auth.json`), token files, or session and transcript files. A scan changes nothing. Its result is kept in memory only, so after Byx restarts you scan again.

Each item says where it was found and carries flags:

- **in the store**: the store (or Byx's MCP file, or the memory store) already has it.
- **duplicate**: found in several places, every copy the same. **differs**: at least two copies are not the same.
- **from plugin**: it comes from an installed plugin. A plugin skill is never adoptable or editable, and it is marked when it has the same name as a skill of your own.
- **typed only**: a skill with `disable-model-invocation: true`, which the model does not start by itself.
- **match**: adopting needs no choice from you: every copy that can be adopted equals the store's, or the store has none and all copies agree. "Adopt all that match" means exactly these.

Limits: 500 entries per folder; a skill of more than 200 files or 2 MB is not compared and counts as "differs"; an instructions, command or agent file is read up to 64 KB. A name with characters outside letters, digits and `. _ ~ @ -` is listed but not adoptable.

A Read only device gets counts only: no items, no paths, no text.

### The store

The store is one folder: `~/.byx/shared` (`BYX_SHARED` to use another; on Byx Desktop `<data>/shared`). It is the same folder Share my setup links from ([accounts.md](accounts.md#share-my-setup-between-accounts)).

```
<store>/
  instructions.md              the shared instructions (CLAUDE.md and AGENTS.md link here)
  instructions-<account>.md    a differing copy, kept side by side
  skills/<name>/               one folder per skill
  skills/<name>-<account>/     a differing copy, kept side by side
  commands/<path>.md
  agents/<name>.md
```

It is a git repository of its own, made on first use. Every adopt and every edit is one commit. Byx's commits do not use your git settings (no signing, no hooks), and a change a chat made through a link is committed as "changed outside Byx" before the next change, so no undo swallows it.

**Using a folder you already have.** When two or more accounts already link into one folder of yours, the scan reports it and you can choose it as the store. Nothing is moved; the folder gets a `.git` of its own. This is not offered when `BYX_SHARED` is set, when Byx's store already holds items, when the folder is inside another git repository, or when it is a login folder, holds one, lies inside one, or is or holds your home folder. Undo goes back to Byx's own store folder and leaves the `.git` where it is.

### Adopt

Adopt is never automatic: one button per item, or "Adopt all that match". It works for skills, instructions, commands and agents here; MCP servers and memory have their own rules ([mcp.md](mcp.md), [memory.md](memory.md)). Project folders are only listed.

What one adopt does, in this order:

1. **Plan.** Refusals come first and change nothing. The original is hashed.
2. **Copy** into the store, never over anything. The copy must hash the same.
3. **Commit** in the store. If git says no, the copy is removed and the account was never touched.
4. **Back up.** The original is moved to `<data>/setup/backups/`. It is never deleted.
5. **Link.** The original's place gets a link to the store's copy: a symbolic link, a junction for a folder on Windows, or a hard link for a file where Windows refuses a symbolic link.
6. **Verify.** The account's path must now read the store's copy with the same hash. Anything else puts the backup back.

Outcomes: **adopted** (moved in and linked), **linked** (the store already had the same bytes), **side by side** (the store's copy differs, so yours is kept as `<name>-<account>` and your account links to that), **already** (it is a link into the store), **skipped** ("Adopt all" met a copy that differs and left it for you).

Two accounts with different copies of one skill each keep their own, so nothing changes for either until you **pick** one. Picking points every link of the item at the chosen copy; the other copy stays in the store, unused. Nothing is deleted.

Not adoptable, with the reason said:

- the account's whole `skills` (or `commands`, `agents`) folder is already a link to another folder: use that folder as the store, or unlink it
- a skill without a `SKILL.md`, with a git repository inside it, or with a relative link to something outside itself
- on Windows, a skill that holds a link (git for Windows would follow it into the store's history)
- a file or folder over the size limits, a name Byx's store cannot hold, or a Windows device name (`CON`, `NUL` and the like)

If Byx is stopped half way, the unfinished change is finished or put back from what is on disk, when Byx starts and before any other change. Until then other changes answer "An interrupted change has to be finished first."

### Undo

Every adopt, pick, edit and store choice has an Undo. Undo of an adopt removes the link only while it is still the one Byx made, moves the backup back so the account folder is what it was, and drops the store's copy when Byx made it and nothing else uses it. A store copy that was edited since is kept, and the answer says so. Changes to one item are undone newest first: an older one answers "Undo the later change first".

### Editing a store item

A text file of a store item can be read and saved (200 KB at most). A save carries the hash the editor loaded; when the file is no longer that, the save is refused with HTTP 409 and nothing is overwritten. Each save is one commit and can be undone. Files are written in place, because an account's file may be a hard link to it. Plugin and project items cannot be edited.

Code: `v2/setup-scan.js`, `v2/setup-adopt.js`, `v2/shared-setup.js`. Routes: `GET/POST /api/v2/setup` (consent, scan), `GET/POST /api/v2/setup/adopt` (adopt, adopt-all, pick, save, undo, use-store, recover), `GET /api/v2/setup/item`. State: `<data>/setup/consent.json`, `adopt.json` and `backups/`.

# Library

The Library page lists what your chats can use, and where each thing applies. It also holds **My setup**: a map of what your accounts already have, and one store they can all read from.

## What the page lists

- **Skills**: every `SKILL.md` found in your Claude config folders (`~/.claude*/skills`) and in each project's `.claude/skills`. Only the name, the description and where it was found are read for the list. Tick a skill for everywhere, one project, or one chat.
- **MCP servers**: the servers in Byx's one MCP file (see [MCP](mcp.md)).
- **Credentials**: the secrets a chat may use, as references into a password manager (1Password, Dashlane, Bitwarden, Doppler), an environment variable or a hint; never values. Ticked like a skill. Kept per machine in `<library>/credentials.json`. See [SETTINGS.md](SETTINGS.md#credentials).
- **Prompts**: text you save once and paste into a chat. Kept per login in Byx's data folder.
- **Prompt library**: an optional folder of saved skills, commands, agents, MCP definitions and plugins, read-only. Set `BYX_LIBRARY` to its path (default `~/byx-library`). Folders: `skills/<name>/SKILL.md`, `commands/*.md`, `agents/*.md`, `mcp/*.json`, `plugins/<tag>/installed_plugins.json`. Secrets in MCP definitions are masked on screen. The page only reads this folder. The code that copies one of its MCP definitions into a project's MCP file (`install()` in `server/library.js`, which no route calls today) never copies silently: a secret in a variable or header becomes a `${NAME}` reference, a value that is plainly a secret on the command line, in the address or in the headers helper refuses the copy, and any other word the command-line rule cannot call harmless (a bare password looks like a port pair or a query does) is answered with "needs confirm" and the places as dots. Only a second call that carries `confirm: true` copies the definition as it is. Only the fields a server has are copied (type, command, args, env, url, headers, headersHelper), and a definition that is not in that form is not copied at all.

Code: `server/library.js`, `v2/skills.js`, `v2/attachments.js`, `v2/prompts.js`, `web/src/ui/library.js`. Routes: `GET /api/library`, `GET /api/library/item`, `GET /api/v2/skills`, `/api/v2/attachments`, `/api/v2/prompts`.

## My setup

Three steps, each started by you: **scan** (look), **adopt** (move one thing into the store), **undo**.

### Where it is on screen

**My setup** is the first tab of the Library, and the one a new browser opens on (`#/library/map`).

- **Before a scan** the tab shows one card, "Scan my setup", with what the scan reads. Nothing is read until you press it.
- **New chat** has the same step for a first run: a "Scan my setup" row under "Your setup", with "Not now" beside it. After the scan it says what was found, with "Open the map". It goes away once you allowed the scan or pressed "Not now"; the Library tab stays the way in.
- **After a scan** the tab is the map. On top: what was found and when, "Scan again", "Adopt all that match (N)". Under it, one quiet line says where adopted items are kept ("Adopted items are kept in Byx's own folder, ~/.byx/shared."), with the small link "Turn off scanning" (takes your yes back; nothing is undone; it does not stop a scan that is running). Below, one group per kind: Skills, MCP servers, Instructions, commands and agents, Memory, Project folders.
- **A row** is one item: its name, the accounts it was found in, and its state ("Adopted", "In the store", "Same in 2 accounts", "Differs", "From plugin", "Duplicates a local skill", "Typed only", "Linked elsewhere", "Broken link", "Not adoptable"). Its buttons: "Adopt" (a memory folder has "Merge" and a "Merge into" choice), "Undo", and "Edit" once the store holds it. When two accounts differ, "Adopt" opens a menu: one account's copy, or "Keep both".
- **Pick a row** to see where it was found, copy by copy, and why a copy cannot be adopted (a link to another folder says "This is a link to another folder, so it stays where it is."). From 1100 px wide this is a pane beside the map; on a narrower screen it opens as a sheet. An item kept as two copies has "Use this copy everywhere" here, and its row says "2 copies in the store".
- **"Adopt all that match"** first shows how many of each kind it will take. Memory folders are left out while there is no memory store; a banner then offers "Open Memory".
- **MCP servers** has the switch "Use only Byx's MCP servers", and under "In a project's .mcp.json" one "Use in Byx chats" switch per project server ([mcp.md](mcp.md)). A row says "Needs NAME" when a variable is not set.
- **"Recent changes"**, at the bottom, lists every change with "Undo". A change that cannot be undone says why.
- **The store is Byx's own folder.** When several accounts already link into one folder of yours and that folder can be used, the small link "Use a folder you already share instead" sits under the summary. It asks first ("Use this folder as the store?"). There is no banner for it.
- **Edit** opens the item as plain text in a sheet: a "File" choice for a skill with several files, "Save", and "Undo last save". When the file changed since you opened it ("This changed since you opened it"), your text is kept and you choose "Load the newer version" or "Keep my text".

A Read only device sees counts only.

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
- **duplicate**: found in several places, every copy the same. **differs**: at least two copies are not the same. A copy too big to hash counts as different from a copy in another folder.
- One folder or file reached by several names is **one copy**: an account's own skill and another account's link to it (or to the whole `skills` folder), or two links to the same folder. Such an item is neither a duplicate nor a difference, however big it is.
- **from plugin**: it comes from an installed plugin. A plugin skill is never adoptable or editable, and it is marked when it has the same name as a skill of your own.
- **typed only**: a skill with `disable-model-invocation: true`, which the model does not start by itself.
- **match**: adopting needs no choice from you: every copy that can be adopted equals the store's, or the store has none and all copies agree. "Adopt all that match" means exactly these.

Limits: 500 entries per folder; a skill of more than 200 files or 2 MB is not compared by the scan and counts as "differs" (its files are still counted, by name and size only); an instructions, command or agent file is read up to 64 KB. Adopt has its own, higher limit for a skill: up to 5,000 files and 200 MB. The store's own list counts a big item's files whole, by name; past 5,000 it says "5,000+". It reads the whole skill when you press Adopt, checks the store's copy file by file, and only then makes the link. A skill over that limit, or an instructions, command or agent file over 64 KB, has no Adopt: the map says it is too big. A name with characters outside letters, digits and `. _ ~ @ -` is listed but not adoptable.

A Read only device gets counts only: no items, no paths, no text.

Messages between sessions come from a plugin of its own; My setup only links to it: [Crosstalk](accounts.md#crosstalk).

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

**Ignore rules are kept.** Byx never forces a file into the store's history. A file that a `.gitignore` keeps out (in the store, or inside a skill) still moves with its skill and still works, but it is not committed: no Undo can bring it back from history, and a later push of that folder does not publish it. An edit of such a file is saved, and has no Undo.

**Using a folder you already have.** Byx's own folder is the store, and the one to use unless you have a reason. When two or more accounts already link into one folder of yours, the scan reports it and you can choose it as the store with "Use a folder you already share instead". Nothing is moved; the folder gets a `.git` of its own. This is not offered when `BYX_SHARED` is set, when Byx's store already holds items, when the folder is inside another git repository, or when it is a login folder, holds one, lies inside one, or is or holds your home folder. Undo goes back to Byx's own store folder and leaves the `.git` where it is.

### Adopt

Adopt is never automatic: one button per item, or "Adopt all that match". It works for skills, instructions, commands and agents here; MCP servers and memory have their own rules ([mcp.md](mcp.md), [memory.md](memory.md)). Project folders are only listed.

What one adopt does, in this order:

1. **Plan.** Refusals come first and change nothing. The original is hashed.
2. **Copy** into the store, never over anything. The copy must hash the same. A big skill is read and copied in pieces, and Byx goes on answering between them, so a large adopt does not hold up your chats.
3. **Commit** in the store. If git says no, the copy is removed and the account was never touched. A git that runs past its time limit (three minutes for a big item) is stopped, and the `index.lock` it left in the store's own `.git` is removed, so the next change is not refused. A lock that was there before, or one that shows up while Byx's git only reads, is someone else's and is left alone.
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

An adopt can always be undone. One case needs a word: you edited the item in the Library, and a chat then changed the same file through its link. That edit can no longer be undone ("This changed since that edit"), so it does not hold the adopt back: Undo of the adopt puts the original back and keeps the changed copy in the store.

### Editing a store item

A text file of a store item can be read and saved (200 KB at most). A save carries the hash the editor loaded; when the file is no longer that, the save is refused with HTTP 409 and nothing is overwritten. Each save is one commit and can be undone. Files are written in place, because an account's file may be a hard link to it. Plugin and project items cannot be edited.

Code: `v2/setup-scan.js`, `v2/setup-adopt.js`, `v2/shared-setup.js`. Routes: `GET/POST /api/v2/setup` (consent, scan), `GET/POST /api/v2/setup/adopt` (adopt, adopt-all, pick, save, undo, use-store, recover), `GET /api/v2/setup/item`. State: `<data>/setup/consent.json`, `adopt.json` and `backups/`.

# Memory

The Memory page browses and edits the **memory store**: a folder of plain-text notes that your Claude sessions can read. One folder per project (a **hub**), one `.md` note per fact, plus an index line in `MEMORY.md`.

- Folder: `~/byx-memory` by default; set `BYX_MEMORY` to use another one. If it does not exist the page says so and offers "Create the memory store". Nothing is created before that.
- Every save is committed to a git repository in that folder when `git` is available (without git, reads and writes still work).
- A save made against an out-of-date version is refused (HTTP 409) instead of overwriting. Edits need the same-origin write header and are listed on the Security screen.
- A note's earlier versions can be listed and restored.
- Notes are shown as text, never rendered as markup.

## Sharing it between Claude accounts

Settings > Shared setup > "Project memory" (off by default) links each Claude account's `projects/<project>/memory` folder to the project's hub, so every Claude account reads and writes the same notes. "Merge into shared" there **moves** an account's own notes in. See [accounts.md](accounts.md#share-my-setup-between-accounts).

## Adopting a memory folder the scan found

After you allowed the scan ([library.md](library.md#scan)), My setup lists each Claude account's project memory folders that hold notes of their own. `MEMORY.md` is the index, not a note: the row counts the notes, and says separately how many index lines the hub does not have yet. A folder is done (no "Merge") when no note is new, none differs and the index has nothing to add; a note the hub keeps as `<name>-<account>.md` from an earlier merge counts as the same. Adopt **copies** the notes into the store. It is the gentle way in: the account's folder is left exactly as it was, with no move, no delete and no link.

**Which hub.** One project can have two names (the same repository under two home folders, say). The store keeps an alias table for that, in `hubs.json` beside the host names (`"aliases": { "<folder name>": "<hub>" }`). The hub for a folder is the first of:

1. the alias you saved for that name
2. a hub with exactly that name
3. the one hub that is the same project under another known home folder
4. a new hub with that name

You can name another hub when you adopt; that choice is saved as an alias. An alias can also be set or removed by itself.

**What is copied.**

- A note the hub already has, byte for byte, is counted and not copied.
- A note with the same name and other text is kept beside the hub's own as `<name>-<account>.md`, and its line in `MEMORY.md` points at that name.
- The `MEMORY.md` lines the hub does not have yet are added.
- A folder that also holds something that is not a note is not adopted at all; the answer names what is in the way.
- Run twice, the second run copies nothing.

Each adopt is one commit in the store. "Adopt all" makes one commit per folder, so each can be undone by itself.

**Undo** takes back exactly what that adopt added: its notes, its index lines, its alias. A note is kept, and named in the answer, when it was edited since, when the account's own folder no longer holds the same note (undo never removes the only copy), or when another adopt counted on it. Because it checks the account's folder, undo needs the scan to be allowed.

Refused: a memory folder that is already a link, one whose real place is outside the account's folder, a hub that is a link, and the names `hubs.json`, `MEMORY.md` and `__proto__`. With no memory store the answer is "There is no memory store yet. Create it on the Memory page."

Codex keeps its memory in a database. The scan shows one row for it, "not adoptable", from the file's name alone.

Code: `v2/claude-memory.js`, `v2/setup-memory.js`, `web/src/ui/claudeMemory.js`. Routes: `/api/v2/claude-memory` (list, notes, note, history, search, create), `GET/POST /api/v2/setup/memory` (adopt, adopt-all, alias, undo). State: `<data>/setup/memory.json`.

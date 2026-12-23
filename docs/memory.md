> **STALE DOCUMENTATION — to be replaced.**

# Memory

The Memory page browses and edits a folder of plain-text notes that your Claude sessions can read: one folder per project, one `.md` note per fact, plus an index line in `MEMORY.md`.

- Folder: `~/byx-memory` by default; set `BYX_MEMORY` to use another one. If it does not exist the page says so and nothing is created.
- Every save is committed to a git repository in that folder when `git` is available (without git, reads and writes still work).
- A save made against an out-of-date version is refused (HTTP 409) instead of overwriting. Edits need the same-origin write header and are listed on the Security screen.
- Notes are shown as text, never rendered as markup.
- Settings > Shared setup > "Project memory" (off by default) links each Claude account's `projects/<project>/memory` folder to the project's folder here, so every Claude account reads and writes the same notes. "Merge into shared" moves an account's own notes in and commits them like a save (only when this folder is a git repo of its own); a note that differs from the one here is kept beside it as `<name>-<account>.md`. Notes a chat writes through such a link are committed on "Check again" in Shared setup. See [accounts.md](accounts.md).

Code: `v2/claude-memory.js`, `web/src/ui/claudeMemory.js`. Routes: `/api/v2/claude-memory` (list, notes, note, history, search).

# 2. Finding projects on disk and in chat history

Status: accepted (2026-12-14)

## Context

A project was a git repo under a project folder. A new user whose work is in plain folders, or in repos kept elsewhere, saw an empty list and had to type
paths.

## Decision

- **Two sources.** The project folders, two levels deep (`server/discover.js`), and the folders Claude Code and Codex chats ran in
  (`server/chat-folders.js`). A folder counts when it has `.git` or a project file. A folder found only in chat history is offered if it still exists.
- **Only the folder and time are read from history.** From each session file at most the first 16 KB are read, and only the working folder, a time and a count
  are kept. No chat text is kept, only `.jsonl` session files are opened (never a login, credential or settings file), and links are not followed.
- **Only when asked.** Discovery runs when the first run opens, when Settings › Project folders opens and on "Look again". No timer, no watcher, no polling.
  The ordinary project list reads no history.
- **A budget, for the offer list only.** 3000 folders, 20000 session files and 2 seconds for the first-run and Settings found list. When one is reached the answer is partial and says so.
  The everyday project list and the "is it a project" check have no budget.
- **What is listed.** Git repos in the project folders are listed by themselves; unticking one adds it to `hidden`. Local folders, and anything outside the
  project folders, are listed once ticked (`picked`). `project-folders.json` also writes `picked` as `extras`, its older name, so an older Byx reads it.
- **Turn on Git** runs `git init -b main` only on a listed local folder, only from Settings, after a second press, and writes an audit line.

## Consequences

A chat in a local folder has no worktree (`not_git`). A folder a chat ran in that has no project file can be added from the list, and stays until removed.

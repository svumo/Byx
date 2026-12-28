# 0009: A message sent while Claude Code works goes into Claude Code's own queue

## Decision

In a Claude Code chat, Send types the message at once, also while Claude works, so it waits in Claude Code's queue. Codex, Copilot and an older Server keep Byx's queue in the page.

- **What waits** is read from the session file (`queue-operation` lines and the `queued_command` attachment), matched by order, then text: an enqueue line has no id (`src/terminals/bridge/claude-queue.ts`).
- **It is saved before it is typed**, in `term-queue.json` in the data folder, owner-only. If it cannot be saved, nothing is typed.
- **Byx never sends a saved message by itself.** After Stop, or when the terminal ends, what Claude did not take comes back into the message box. A page claims it, puts it in the box, then confirms; only then is the copy deleted.
- **Stop acts on proof, not on time.** When the box is empty and says "Press up to edit queued messages", Byx presses Up before Esc, so the queue cannot go on by itself. A message comes back once a `popAll` line or the box shows it left the queue. With neither, after a few idle seconds it comes back saying that Byx cannot tell. The Stop is noted in `term-queue.json`, so a restart finishes it.
- **A Stop while a message is still being typed** means Enter is not pressed: the pasted text is cleared and the message stays with the page.
- **The same message is never typed twice.** A retry with the same id is answered without typing; ids of taken messages are remembered for ten minutes.
- **No note starts a turn after a Stop** until the person's next message.
- The file is written off the event loop, one write at a time.
- **In doubt it comes back.** If the lines that say what became of a message are missing, it is returned with a note to check the chat, never sent again and never dropped.

## Known gaps

- A question that opens between Byx's last look at the screen and its Enter can still catch the Enter.
- A returned message in the box is a normal draft: a page reload loses it. Messages Byx itself still holds are in page memory.
- Esc pressed in the Terminal tab leaves the texts in the Terminal's input box; the saved copy stays until they are sent or the terminal ends.
- The line shapes were taken from Claude Code 2.1.358 session files. The screen (Esc with queued messages, pictures, files, long pastes) has not been captured. Up and Esc rest on the hint Claude Code shows (captured in `test/fixtures/v2-term/input-queued.raw`) and on a fake TUI in the tests; try them on the real CLI.
- The stall of a save on Windows has not been measured.

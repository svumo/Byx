# 0009: A message sent while Claude Code works goes into Claude Code's own queue

## Decision

In a Claude Code chat, Send types the message at once, also while Claude works, so it waits in Claude Code's queue. Codex, Copilot and an older Server keep Byx's queue in the page.

- **What waits** is read from the session file (`queue-operation` lines and the `queued_command` attachment), matched by order, then text: an enqueue line has no id (`src/terminals/bridge/claude-queue.ts`). A line without text is nearly always one of Claude Code's own prompts, so it never stands for a person's message. While Byx is still typing a message, only a line with exactly its text can say that Claude has it.
- **A session file with a past** (Continue, `/resume`, a copy in another account): of the lines in it when it becomes the chat's, only those written since the chat was first watched, or since the last look at its former file, count. They are told by their own time; one without a time does not count.
- **It is saved before it is typed**, in `term-queue.json` in the data folder, owner-only. If it cannot be saved, nothing is typed. This also holds for a message sent right behind another one, before Claude Code has said that its turn began.
- **Byx never sends a saved message by itself.** After Stop, or when the terminal ends, what Claude did not take comes back into the message box. A page claims it, puts it in the box, then confirms; only then is the copy deleted.
- **The file is bounded**: 50 messages and 2 million characters for a chat, 10 million characters for all. A message over that is refused and stays in the message box. One typed in the Terminal tab over that is only in Claude Code's queue: Byx neither shows nor returns it.
- **One Up and one Esc for a Stop**, also when it is pressed on two devices within a second.
- **A line belongs to the oldest message it can be about.** A message typed into an idle chat is not kept, but its line is still owed, so the same words sent again right behind it are not taken for it. A send that was held back is forgotten and typed when it is tried again.
- **Messages Claude had taken and a Stop put back into the input box** (several at once, in any order) are known as Byx's own and cleared before the next send: the chat shows them already.
- **Stop acts on proof, not on time.** When the box is empty and says "Press up to edit queued messages", Byx presses Up before Esc, so the queue cannot go on by itself. A message comes back once a `popAll` line or the box shows it left the queue. With neither, after a few idle seconds it comes back saying that Byx cannot tell. The Stop is noted in `term-queue.json`, so a restart finishes it.
- **A Stop while a message is still being typed** means Enter is not pressed: the pasted text is cleared and the message stays with the page.
- **A message Claude Code runs again is shown once.** Stop pressed after Claude took a message and before it answered: Claude Code queues that message again by itself and runs it. Its new prompt line has the `uuid` that the `queued_command` attachment names as `source_uuid`, so the chat shows the message once, where it runs. The same words sent again by the person have an id of their own and are a second message.
- **The same message is never typed twice.** A retry with the same id is answered without typing; ids of taken messages are remembered for ten minutes.
- **No note starts a turn after a Stop** until the person's next message.
- The file is written off the event loop, one write at a time.
- **In doubt it comes back.** If the lines that say what became of a message are missing, it is returned with a note to check the chat, never sent again and never dropped.

## Known gaps

- A question that opens between Byx's last look at the screen and its Enter can still catch the Enter.
- A returned message in the box is a normal draft: a page reload loses it. Messages Byx itself still holds are in page memory.
- Esc pressed in the Terminal tab leaves the texts in the Terminal's input box; the saved copy stays until they are sent or the terminal ends.
- Stop does not hold back a message Claude had already taken but not answered: Claude Code runs it again by itself.
- The line shapes and their order were taken from Claude Code 2.1.358 session files. Tried with the real program on Linux (tmux): a message sent while it works, Stop with one and with three messages (Up before Esc), the next message after Stop, and Byx killed after a message was sent. Not tried with the real program: a message still waiting during a restart of Byx, a restart on Windows, macOS, and pictures, files and long pastes in the queue.
- The stall of a save on Windows has not been measured.

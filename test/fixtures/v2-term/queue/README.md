Session file lines of a message queued in Claude Code while it works. Hand-written from the line shapes and the line order of real Claude Code 2.1.358 session files
(keys and types only); every text, id and path is made up.

- `enqueue`: the message waits.
- `taken-mid-turn`: Claude takes it while it works. The attachment is written before the "remove" line.
- `stop-after-taken`: Stop pressed after Claude took it and before it answered. Claude Code queues the message again by itself and runs it as an ordinary prompt. That
  prompt line has the uuid the attachment names as its `source_uuid`: it is one message, not two.

Not captured: the screen rows, pictures, files, long pastes, and a message still waiting when the terminal ends.

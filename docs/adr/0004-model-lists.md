# Model lists come from files and listing commands

Byx reads each account's model list from Claude Code's catalogue file, `codex debug models` and `copilot help config`.

We did not use the Codex app server or Copilot's ACP mode, although they return richer data (such as cost labels): both are programmatic ways of driving the tools, which docs/COMPLIANCE.md rules out. The cost is no Copilot cost labels, and a list may include a model the account cannot use. The formats are not a public interface, so a changed shape keeps the last good list, else the built-in one.

A list can also be behind the tool. A resume therefore treats a version as gone only when the list was read in the last day and the tool made it after the chat's last answer. Codex's `--bundled` list never counts: it is what that program was built with, so it is shown when there is nothing better, but it moves no resume, refuses no model and never replaces a full list.

A chat saved before Byx kept its running model has only its session file to go by. What it said before the current run counts as history: it can pin the version the chat last ran, never an older one (a stopped chat's file is read from its end before its first resume), and the first matching answer of the current run replaces that pin.

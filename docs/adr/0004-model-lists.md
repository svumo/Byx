# Model lists come from files and listing commands

Byx reads each account's model list from Claude Code's catalogue file, `codex debug models` and `copilot help config`.

We did not use the Codex app server or Copilot's ACP mode, although they return richer data (such as cost labels): both are programmatic ways of driving the tools, which docs/COMPLIANCE.md rules out. The cost is no Copilot cost labels, and a list may include a model the account cannot use. The formats are not a public interface, so a changed shape keeps the last good list, else the built-in one.

# 0010: Sub-agents are shown by name, read only

## Decision

A Claude Code chat names its running sub-agents, background jobs and monitors, and can show one sub-agent's conversation in the chat's own window.

- **A new list beside the counts.** The summary's `work` carries the names. The three counts and what rests on them (status, done sound, Finished notice, idle closing) are unchanged. A missing list tells the page that a Server is older.
- **What is read**: the chat's session file, and `<session>/subagents/agent-*.jsonl` and `agent-*.meta.json` beside it. Not `workflows/`: a workflow is one job.
- **An agent known only from its folder** counts as running only while the turn it started in runs, so a killed agent does not look busy for ever.
- **An agent id from a page is matched against that chat's folder listing**, never joined into a path. Links are refused.
- **An agent's file is read from its newest 4 MB**, with its task read apart. What an agent does now is read only while the list is open.
- **Read only.** The one known way to write to a sub-agent moves through a list on Claude Code's screen with keys, where agents can share a name.

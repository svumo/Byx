# 0010: Sub-agents are shown by name, read only

## Decision

A Claude Code chat names its running sub-agents, background jobs and monitors, and can show one sub-agent's conversation in the chat's own window.

- **A new list beside the counts.** The summary's `work` carries the names. The three counts and what rests on them (status, done sound, Finished notice, idle closing) are unchanged. A missing list tells the page that a Server is older.
- **One strip on the message box, with two buttons**: Main chat, and what runs in few words ("3 sub-agents · 1 job"), which opens the list. The first version had a chip per sub-agent with "+N more"; it was too much on a phone, and agents often share a name. From the second on, a repeated name gets a number. A background command is shown in a few words, with the start of the command in its tooltip (its first line, masked, at most 80 characters).
- **The strip never leaves the message box.** A question's card joins on top of it and takes one outline with both. A notice or a queued message stands apart above it.
- **What is read**: the chat's session file, and `<session>/subagents/agent-*.jsonl` and `agent-*.meta.json` beside it. Not `workflows/`: a workflow is one job.
- **An agent known only from its folder** counts as running only while the turn it started in runs, so a killed agent does not look busy for ever.
- **An agent id from a page is matched against that chat's folder listing**, never joined into a path. Links are refused.
- **An agent's file is read from its newest 4 MB**, with its task read apart. What an agent does now is read only while the list is open.
- **Read only.** Nothing written, pasted or dropped in that view goes to Claude, and Esc only goes back. The one known way to write to a sub-agent moves through a list on Claude Code's screen with keys, where agents can share a name.

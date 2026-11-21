> **STALE DOCUMENTATION — to be replaced.**

# Library

The Library page lists what is available to your chats. It only reads; nothing here installs or runs anything.

- **Skills**: every `SKILL.md` found in your Claude config folders (`~/.claude*/skills`) and in each project's `.claude/skills`. Tick a skill for everywhere, one project, or one chat.
- **MCP servers**: the servers in one JSON file (see [MCP](mcp.md)).
- **Prompt library**: an optional folder of saved skills, commands, agents, MCP definitions and plugins, read-only. Set `BYX_LIBRARY` to its path (default `~/byx-library`). Folders: `skills/<name>/SKILL.md`, `commands/*.md`, `agents/*.md`, `mcp/*.json`, `plugins/<tag>/installed_plugins.json`. Secrets in MCP definitions are masked on screen.

Code: `library.js`, `v2/skills.js`, `web/src/ui/library.js`. Routes: `GET /api/library`, `GET /api/library/item`, `GET /api/v2/skills`.

> **STALE DOCUMENTATION — to be replaced.**

# Library

The Library page lists what is available to your chats. It only reads; nothing here installs or runs anything.

- **Skills**: every `SKILL.md` found in your Claude config folders (`~/.claude*/skills`) and in each project's `.claude/skills`. Tick a skill for everywhere, one project, or one chat.
- **MCP servers**: the servers in one JSON file (see [MCP](mcp.md)).
- **Credentials**: the secrets a chat may use, as references into a password manager (1Password, Dashlane, Bitwarden, Doppler), an environment variable or a hint; never values. Ticked like a skill (everywhere, a project, a chat). Kept per machine in `<library>/credentials.json`. Chats get a short note with the names, references and read commands; with **Load into the chat's environment** on, Byx reads the value at the chat's start and resume and puts it only into that chat's environment. See [SETTINGS.md](SETTINGS.md#credentials).
- **Prompt library**: an optional folder of saved skills, commands, agents, MCP definitions and plugins, read-only. Set `BYX_LIBRARY` to its path (default `~/byx-library`). Folders: `skills/<name>/SKILL.md`, `commands/*.md`, `agents/*.md`, `mcp/*.json`, `plugins/<tag>/installed_plugins.json`. Secrets in MCP definitions are masked on screen.

Code: `server/library.js`, `v2/skills.js`, `web/src/ui/library.js`. Routes: `GET /api/library`, `GET /api/library/item`, `GET /api/v2/skills`.

> **STALE DOCUMENTATION — to be replaced.**

# MCP

The MCP list on the Library page shows the servers you have defined, what each one needs, and whether it is ready. It is read-only: Byx never edits the file.

- File: `~/.byx/mcp.json` by default; set `BYX_MCP` to use another one. Format: an `mcpServers` map, the same as Claude Code's `.mcp.json` (`url` + `headers`, or `command` + `args` + `env`).
- Secrets do not belong in the file. Use `${NAME}` references; the page shows only the names and whether each is set in the server's environment, never a value. An http server can use `headersHelper` (a command that prints the headers) so no token is stored at all.
- Servers are never taken from Claude Code's own `~/.claude.json` (Settings → Accounts reads only the signed-in email from it, see accounts.md).

Code: `server/mcp.js`, `web/src/lib/mcpView.js`. Route: `GET /api/v2/mcp`.

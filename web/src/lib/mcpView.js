// One MCP server row (wf_overview.mcp) -> what the Library list and detail show. DOM-free (unit-tested in node).
// `ready` = it can start: the definition has a command or url, and every ${ENV} it needs is set on the server.
export function mcpView(s) {
  const missing = s.missingEnv || [], ready = s.valid !== false && !missing.length;
  return { id: s.name, name: s.name, type: "mcp", desc: (s.transport === "http" ? "HTTP · " : "Command · ") + (s.hint || ""), ready, status: s.valid === false ? "Definition has no command or url" : missing.length ? "Missing " + missing.join(", ") : "Ready", raw: s };
}

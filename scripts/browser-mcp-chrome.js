"use strict";
// open_my_chrome, one more tool of the byx-browser MCP server (browser-mcp.js): opens the person's own Chrome profile for this chat's account (Byx Desktop).
// Listed only when Byx set BYX_BROWSER_CHROME in the chat's environment at start. It takes no argument: the engine decides the account (v2/chrome-tool.js).
const TOOL = { name: "open_my_chrome", description: "Open the person's own Google Chrome, in the profile they set up for this chat's account. Use it only when the person asks for their own Chrome, not for ordinary browsing. They are asked every time.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false } };
module.exports = { TOOL, enabled: (env) => env.BYX_BROWSER_CHROME === "1" };

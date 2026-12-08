// The sidebar toggle: always on screen in a chat header and the split toolbar, and Ctrl+\ does the same.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { viewSource } = require("./helpers/web-src");

test("the sidebar toggle is wired: the button, the chat header, the split toolbar and the shortcut", () => {
  const comp = rd("web/src/components.js"), tv = viewSource("termView"), mx = rd("web/src/ui/mux.js"), app = rd("web/src/app.js");
  assert.ok(comp.includes("export const sidebarToggle") && comp.includes('"byx:sidebar"'), "the button asks app.js to hide or show the sidebar");
  assert.ok(tv.includes("const menuBtn = sidebarToggle();"), "the chat header has it at every width");
  assert.ok(mx.includes('h("div", { class: "mux-bar" }, sidebarToggle(),'), "so does the split toolbar");
  assert.ok(app.includes('e.key === "\\\\"') && app.includes('.closest(".raw-screen")'), "Ctrl+\\ toggles it, except inside the raw terminal where it is SIGQUIT");
});

test("the sidebar folds its Machines and Projects, and the destinations list has a handle", () => {
  const sb = viewSource("sidebar"), css = rd("web/src/sidebar.css");
  // R6 (spec 6.1): the ssh host section is "Machines" (LINKED_TITLE) on both modes; each head takes a count for its folded bubble; the Link card sits above the footer
  assert.ok(sb.includes('secToggle("servers", LINKED_TITLE, count)') && rd("web/src/ui/sidebarMachines.js").includes('LINKED_TITLE = "Machines"') && sb.includes('secToggle("projects", "Projects", '), "both titles fold their section");
  assert.ok(sb.includes("top, navEl, navGrip, scroll, linkBox, foot"), "the handle sits right under the destinations");
  assert.ok(css.includes(".sb-grip") && css.includes(".sec-toggle[aria-expanded=\"false\"]"), "both are styled");
});

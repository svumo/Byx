"use strict";
// The page's views that are split over several files: the source-reading tests read a view as all of its files together,
// so a check like "the chat header has the sidebar toggle" does not depend on which of them holds the line.
const fs = require("fs"), path = require("path");
const UI = path.join(__dirname, "..", "..", "web", "src", "ui");
const VIEWS = {
  termView: ["termView.js", "termHead.js", "termBanners.js", "termChips.js", "termNeeds.js", "termFollowUps.js"],
  sidebar: ["sidebar.js", "sidebarNav.js", "sidebarToggles.js", "sidebarServers.js", "sidebarGroups.js", "sidebarRows.js", "sidebarFoot.js"],
};
/** The source of a split view (or of one plain file under web/src/ui), its files joined in order. */
function viewSource(name) {
  const files = VIEWS[name] || [name + ".js"];
  return files.map((f) => fs.readFileSync(path.join(UI, f), "utf8")).join("\n");
}
module.exports = { VIEWS, viewSource, UI };

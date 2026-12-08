// The project colour, everywhere: app.js calls setProjectColors() whenever the layout or the project list changes; every screen asks projColor(path or name)
// for the colour to paint a project's dot, chip or folder icon. The default is the theme's --proj.
import { h } from "./dom.js";
import { colorMap, colorFor, normPath } from "./sidebarPrefs.js";
import { sessionProject } from "./group.js";
let map = new Map(), projects = [];
export function setProjectColors(lay, list) { map = colorMap(lay || {}); projects = Array.isArray(list) ? list : []; }
/** A CSS colour for a project folder path or a project name. */
export const projColor = (pathOrName) => colorFor(map, projects, pathOrName) || "var(--proj)";
/** The colour the person picked for the project (#rrggbb), or null when it has the default. */
export const projColorSet = (pathOrName) => colorFor(map, projects, pathOrName);
/** The name of the project a folder belongs to (the longest match), or "" when it is in none. */
export function projName(pathOrName) {
  const v = String(pathOrName || ""), n = normPath(v); if (!n) return "";
  let best = null, len = -1;
  for (const p of projects) { const k = p && normPath(p.path); if (k && (n === k || n.startsWith(k + "/")) && k.length > len) { best = p; len = k.length; } }
  if (best) return best.name || "";
  const byName = projects.find((p) => p && p.name === v);
  return byName ? byName.name : "";
}

/** A chat's project as { name, path, key } (key: what to look its colour up by, its folder else its name), or null when it is in none. A chat the server recorded under a project counts as in it. */
export function chatProject(session) { const p = sessionProject(session, projects); return p ? { name: p.name || "", path: p.path || "", key: p.path || p.name || "" } : null; }

const WORD = { running: "running", needs: "needs you", failed: "failed", stopped: "ended", idle: "idle", ready: "ready to view" };
/**
 * A chat's status dot in its project's colour. Running: the colour inside a flashing green ring. Idle and ready: filled with the colour.
 * Ended (stopped): only an outline in the colour. Needs you and failed keep their amber and red (they ask for the person). No colour picked:
 * the plain status dot (a running chat still gets the ring around the theme's project colour). Hovering it names the project.
 * who: the chat (so a chat recorded under a project is found by it) or just its folder. A Linked Server's row (loc set, lib/machines.js remoteRows) goes by
 * its Server's colour (pcolor) and project name, never by this computer's projects: no colour there, the plain dot.
 */
export function chatDot(status, who) {
  const obj = !!who && typeof who === "object", remote = obj && !!who.loc;
  const cp = obj && !remote ? chatProject(who) : null, cwd = obj ? who.cwd : who;
  const st = WORD[status] ? status : "idle", c = remote ? who.pcolor || null : projColorSet(cp ? cp.key : cwd), name = remote ? who.project || "" : cp ? cp.name : projName(cwd), label = name ? name + " · " + WORD[st] : WORD[st];
  let cls = "dot dot--" + st;
  if (st === "running") cls += " dot--ring";
  else if (c && (st === "idle" || st === "ready")) cls += " dot--pfill";
  else if (c && st === "stopped") cls += " dot--pout";
  const d = h("span", { class: cls, title: label, role: "img", "aria-label": label });
  if (st === "running" || c) d.style.setProperty("--pc", c || "var(--proj)");
  return d;
}

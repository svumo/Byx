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
/** The project a Memory hub belongs to, or null. A hub is named after the folder its sessions started in (Claude Code's slug: every character that is
 * not a letter or digit becomes "-"), often on another machine, so it is inferred, first match wins:
 *   1. the project whose folder slugs to the hub's name (the same folder here)
 *   2. a project whose folder name ends the hub's name after a "-" (another machine's path: ...-github-my-app), the longest such name
 *   3. a project whose name is the hub's title (any case)
 *   4. a project whose folder name equals the hub folder's last part, ignoring case and - _ . (sunny-side -> sunnyside)
 *   5. a project whose name starts with the hub folder's last part and a "-" (inbox -> inbox-node)
 *   6. a project whose folder name appears whole inside the hub's name (Local-Sites-shopsite-local-app -> shopsite), the longest such name
 * General folders (a home, Desktop, Documents/github) match nothing: their last part is not a project's. */
export function projectForHub(id, title) {
  const slug = (s) => String(s || "").replace(/[^A-Za-z0-9]/g, "-"), flat = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const hid = String(id || ""), t = String(title || "").toLowerCase(), ps = projects.filter((p) => p && p.path);
  const base = (p) => String(p.path).replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  const exact = ps.find((p) => slug(p.path) === hid); if (exact) return exact;
  const tail = (b) => { const s = slug(b).toLowerCase(); return s.length > 2 && hid.toLowerCase().endsWith("-" + s) ? s : ""; };
  const byTail = ps.filter((p) => tail(base(p))).sort((x, y) => base(y).length - base(x).length)[0]; if (byTail) return byTail;
  const byName = ps.find((p) => String(p.name || "").toLowerCase() === t); if (byName) return byName;
  const last = hid.replace(/^.*-(?:github|Documents|projects|src|code|Desktop)-/i, "").toLowerCase();
  const same = ps.find((p) => last.length > 2 && flat(base(p)) === flat(last)); if (same) return same;      // sunny-side -> sunnyside
  const pre = ps.find((p) => last.length > 2 && flat(base(p)).startsWith(flat(last)) && slug(base(p)).toLowerCase().startsWith(last + "-")); if (pre) return pre;
  const inside = ps.filter((p) => { const s = slug(base(p)).toLowerCase(); return s.length > 3 && ("-" + hid.toLowerCase() + "-").includes("-" + s + "-"); })
    .sort((x, y) => base(y).length - base(x).length)[0];
  return inside || null;
}
/** A project's folder by its name ("" when there is no project of that name): what its colour is saved under. */
export function projPath(name) { const p = projects.find((x) => x && x.name === name && x.path); return p ? p.path : ""; }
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

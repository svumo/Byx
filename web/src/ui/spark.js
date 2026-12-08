// A small line chart (Settings > Server usage): one polyline per run of known values, over a faint baseline. Built element by element with createElementNS
// (no markup is parsed); every coordinate is a whole number from sparkPoints (lib/usageData.js), so nothing from the server reaches it as text.
import { sparkPoints } from "../lib/usageData.js";

const NS = "http://www.w3.org/2000/svg";
const svg = (tag, attrs) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v)); return el; };

/** values: numbers or null (a gap). w, h: the drawing's own size (the element stretches to its box). max: the top of the scale. cls: extra class (the colour). */
export function sparkline(values, { w = 240, h = 40, max, cls = "" } = {}) {
  const W = Math.round(w), H = Math.round(h);
  const runs = sparkPoints(values, { w: W, h: H - 2, max }).map((run) => (run.length === 1 ? [run[0], [run[0][0] + 1, run[0][1]]] : run));      // a lone point still shows as a dot
  const el = svg("svg", { class: "spark" + (cls ? " " + cls : ""), width: W, height: H, viewBox: "0 0 " + W + " " + H, preserveAspectRatio: "none", "aria-hidden": "true" });
  el.append(svg("line", { class: "spark-b", x1: 0, y1: H - 1, x2: W, y2: H - 1, "vector-effect": "non-scaling-stroke" }));
  for (const run of runs) el.append(svg("polyline", { class: "spark-l", points: run.map(([x, y]) => x + "," + (y + 1)).join(" "), "vector-effect": "non-scaling-stroke" }));
  return el;
}

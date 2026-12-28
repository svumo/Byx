"use strict";
// The private capability gate in tests (spec 4). A screen ticket renders its screen with and without the private capabilities and checks that
// nothing of Workflows, Tasks, Move-to-account or usage meters shows unless web/src/lib/features.js featureOn() says so.
//
//   const gate = require("./helpers/private-gate");
//   const r = await gate.render((ctx) => buildMyScreen(ctx), gate.CTX.publicServer);   // { el, text, labels, nav, traces }
//   gate.assertNoTrace(r, "my screen, public");                                        // fails on any trace word
//   for (const c of await gate.matrix(build)) ...                                      // every case of CTX, with featureOn's answer per feature
//
// render() installs test/helpers/mini-dom.js for the call, so a builder that uses web/src/lib/dom.js h() works in node.
const path = require("path"), fs = require("fs");
const { pathToFileURL } = require("url");
const dom = require("./mini-dom.js");

const ROOT = path.join(__dirname, "..", "..");
const features = () => import(pathToFileURL(path.join(ROOT, "web", "src", "lib", "features.js")).href);

/** The gate cases: what the engine reports, Web console or Byx Desktop, linked or not, the Settings › Servers switch. */
const ALL = ["workflows", "tasks", "move", "usage"];
const CTX = Object.freeze({
  publicServer: { features: [], mode: "server", linked: false, switchOn: false },
  publicDesktop: { features: [], mode: "desktop", linked: false, switchOn: false },
  publicDesktopLinkedOn: { features: [], mode: "desktop", linked: true, switchOn: true },
  privateServer: { features: ALL, mode: "server", linked: false, switchOn: false },
  privateDesktopUnlinked: { features: ALL, mode: "desktop", linked: false, switchOn: true },
  privateDesktopLinkedOff: { features: ALL, mode: "desktop", linked: true, switchOn: false },
  privateDesktopLinkedOn: { features: ALL, mode: "desktop", linked: true, switchOn: true },
});

/** The words that give a private feature away, per feature (visible text, labels, titles and nav entries). /btw is public (owner, 2026-11-29). */
const TRACES = Object.freeze({
  workflows: [/workflow/i, /\bAutomated\b/],
  tasks: [/\bTasks\b/, /Needs you inbox/i, /\bNew task\b/i, /Project settings/i],
  move: [/Move (this chat )?to another account/i, /\bMove to account\b/i],
  usage: [/\b(5 ?h|7 ?d) (usage|limit)\b/i, /usage meter/i],
});

/** This computer's own Workflows (public, API keys only) say their name: their nav entries, their Settings section and their page are no trace of a private
 *  feature for that one word. Everything else in them is read like any other screen (tasks, move, usage). */
const isLocalFlows = (el) => el.getAttribute("data-sec") === "flows" || el.getAttribute("data-dest") === "flows" || /(^|\s)(flw-set|flows)(\s|$)/.test(el.getAttribute("class") || "");
const isHidden = (el) => el.hidden || el.getAttribute("aria-hidden") === "true" || (el.style && el.style.display === "none");
const OWN_NAME = /\bworkflows?\b/gi;

/** The text a person sees: text nodes outside hidden / aria-hidden parts, joined with spaces. */
function visibleText(el) {
  const out = [];
  (function go(n, own) {
    if (n.nodeType === 3) { const t = (own ? n.data.replace(OWN_NAME, "") : n.data).trim(); if (t) out.push(t); return; }
    if (n.nodeType !== 1 || isHidden(n)) return;
    for (const c of n.childNodes) go(c, own || isLocalFlows(n));
  })(el, false);
  return out.join(" ");
}
/** Accessible labels and tooltips (aria-label, title, placeholder) of the shown parts: a screen reader or a hover gives them away too. */
function labels(el) {
  const out = [];
  (function go(n, own) {
    if (n.nodeType !== 1 || isHidden(n)) return;
    const mine = own || isLocalFlows(n);
    for (const a of ["aria-label", "title", "placeholder"]) { const v = n.getAttribute(a); if (v) out.push(mine ? v.replace(OWN_NAME, "") : v); }
    for (const c of n.childNodes) go(c, mine);
  })(el, false);
  return out;
}
/** Nav entries: links, tabs, menu items and buttons, each as its label (aria-label, else its text). */
function navEntries(el) {
  return el.querySelectorAll("a, button, [role=tab], [role=menuitem], [role=link]").filter((n) => !isHidden(n) && !isLocalFlows(n))
    .map((n) => (n.getAttribute("aria-label") || visibleText(n)).trim()).filter(Boolean);
}
/** Which private features leave a trace in these strings. */
function tracesIn(strings) {
  const s = [].concat(strings).join("\n");
  return Object.entries(TRACES).filter(([, res]) => res.some((re) => re.test(s))).map(([k]) => k);
}

/** Build a screen with this gate ctx in a fresh mini DOM and read it. build(ctx, featureOn) returns an element (or a promise of one). */
async function render(build, ctx) {
  const { featureOn } = await features();
  const restore = dom.install();
  try {
    const el = await build(ctx, (name) => featureOn(name, ctx));
    const text = visibleText(el), lab = labels(el), nav = navEntries(el);
    return { el, text, labels: lab, nav, traces: tracesIn([text, ...lab, ...nav]) };
  } finally { restore(); }
}

/** Fail when a render shows any private feature that featureOn did not allow for its ctx. */
async function assertNoTrace(r, what, ctx) {
  const { featureOn } = await features();
  const bad = r.traces.filter((f) => !(ctx && featureOn(f, ctx)));
  if (bad.length) throw new Error((what || "screen") + " shows a trace of " + bad.join(", ") + " without the capability:\n" + r.text.slice(0, 400));
}

/** Render every case of CTX; each result also says which features featureOn allowed there. */
async function matrix(build) {
  const { featureOn } = await features();
  const out = [];
  for (const [name, ctx] of Object.entries(CTX)) {
    const r = await render(build, ctx);
    out.push({ name, ctx, allowed: ALL.filter((f) => featureOn(f, ctx)), ...r });
  }
  return out;
}

/** The strings of the local console build (public/v2/assets/*.js), for a check that a trace word is not even shipped. */
function bundleSource() {
  const dir = path.join(ROOT, "public", "v2", "assets");
  return fs.readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
}

module.exports = { CTX, ALL, TRACES, visibleText, labels, navEntries, tracesIn, render, assertNoTrace, matrix, bundleSource, features };

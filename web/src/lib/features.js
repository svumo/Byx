// The private capability gate (spec 4): the one place that decides whether a private-only feature shows at all.
// Screens call featureOn(name, ctx) and draw nothing (no nav entry, no teaser, no locked page) when it is false.
//
//   featureOn(name, ctx)   true when the feature may show on this screen
//   gateCtx(o)             a normalised ctx from loose inputs (what the screens pass in)
//   PRIVATE_FEATURES       the names that need the engine's capability
//
// ctx: { features: the capability names the engine reports in its hello (empty or absent in public Byx),
//        mode: "server" (the Web console of the engine it talks to) | "desktop" (Byx Desktop),
//        linked: on Desktop, the engine is a Linked Server, switchOn: Settings › Servers switch for private features (off by default) }
// Owner decision 2026-11-29: /btw is built natively in public Byx (it types "/btw <question>" into the chat's own Claude Code terminal),
// so "btw" is always on. Tasks, Move-to-account and usage meters stay private (hidden unless the capability is reported), like Workflows.

/** Settings › Servers: the switch for a Linked Server's private features (switchOn above; off by default, kept in this browser). The public build draws no such switch:
 *  a private build adds its row through ui/linkedServers.js serverRows, shown only when that Server reports the capability. */
export const SWITCH_ON_KEY = "byx.v2.servers.privateOn";
/** The switch's state from a storage (localStorage): on only when it was switched on. @param {{ getItem(k: string): string | null } | null | undefined} storage */
export function privateSwitchOn(storage) { try { return !!storage && storage.getItem(SWITCH_ON_KEY) === "1"; } catch { return false; } }

/** Feature names that only a private engine reports. */
export const PRIVATE_FEATURES = Object.freeze(["workflows", "tasks", "move", "usage"]);
/** Feature names that public Byx has natively. */
export const PUBLIC_FEATURES = Object.freeze(["btw"]);

/**
 * @typedef {{ features: string[], mode: "server" | "desktop", linked: boolean, switchOn: boolean }} GateCtx
 * @param {{ features?: unknown, mode?: unknown, linked?: unknown, switchOn?: unknown } | null | undefined} o
 * @returns {GateCtx}
 */
export function gateCtx(o) {
  const src = o || {};
  const features = Array.isArray(src.features) ? src.features.filter((f) => typeof f === "string").slice(0, 40) : [];
  return { features, mode: src.mode === "desktop" ? "desktop" : "server", linked: src.linked === true, switchOn: src.switchOn === true };
}

/**
 * Should this feature show here?
 * @param {string} name  workflows | tasks | btw | move | usage (anything else: false)
 * @param {Parameters<typeof gateCtx>[0]} ctx
 */
export function featureOn(name, ctx) {
  if (PUBLIC_FEATURES.includes(name)) return true;
  if (!PRIVATE_FEATURES.includes(name)) return false;
  const c = gateCtx(ctx);
  if (!c.features.includes(name)) return false;          // only a Server running the private build reports it
  if (c.mode === "desktop") return c.linked && c.switchOn;  // Desktop: linked to that Server and switched on in Settings › Servers
  return true;                                            // that Server's own Web console: the capability is enough
}

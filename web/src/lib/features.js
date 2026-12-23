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
// so "btw" is always on. The others (PRIVATE_FEATURES) are hidden unless the engine reports them.

/** Settings › Servers: the switch for a Linked Server's extra features (switchOn above; off by default, kept in this browser). The public build draws no such switch:
 *  a build that has one adds its row through ui/linkedServers.js serverRows, shown only when that Server reports the capability. */
export const SWITCH_ON_KEY = "byx.v2.servers.privateOn";
/** The switch's state from a storage (localStorage): on only when it was switched on. @param {{ getItem(k: string): string | null } | null | undefined} storage */
export function privateSwitchOn(storage) { try { return !!storage && storage.getItem(SWITCH_ON_KEY) === "1"; } catch { return false; } }

/**
 * Settings › Servers, in the desktop app: the per-Server switch "Show this Server's extra features" (off by default, kept in this browser by the Server's address).
 * Drawn only for a Linked Server whose hello names a private capability (offersPrivate); with it off nothing of those features shows for that Server.
 */
export const SERVER_SWITCH_KEY = "byx.v2.servers.extrasOn";
/** @param {{ getItem(k: string): string | null } | null | undefined} storage @returns {string[]} */
function switchedOn(storage) { try { const v = storage ? JSON.parse(storage.getItem(SERVER_SWITCH_KEY) || "[]") : []; return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 50) : []; } catch { return []; } }
/** Is this Server's switch on? @param {{ getItem(k: string): string | null } | null | undefined} storage @param {string} origin */
export const serverSwitchOn = (storage, origin) => typeof origin === "string" && !!origin && switchedOn(storage).includes(origin);
/** Turn one Server's switch on or off. @param {{ getItem(k: string): string | null, setItem(k: string, v: string): void } | null | undefined} storage @param {string} origin @param {boolean} on */
export function setServerSwitch(storage, origin, on) {
  if (!storage || typeof origin !== "string" || !origin) return;
  const rest = switchedOn(storage).filter((o) => o !== origin);
  try { storage.setItem(SERVER_SWITCH_KEY, JSON.stringify(on ? [...rest, origin] : rest)); } catch { /* no storage: it stays off */ }
}
/** Does a Server whose hello names these features offer any private one (so its switch is drawn)? @param {unknown} features */
export const offersPrivate = (features) => PRIVATE_FEATURES.some((n) => featureOn(n, { features, mode: "server" }));
/** A Linked Server's address: the provider's origin, or a lib/machines.js machine's baseUrl. @param {{ origin?: string, baseUrl?: string } | null | undefined} m */
export const serverOrigin = (m) => (m ? String(m.origin || m.baseUrl || "") : "");
/** Still linked (not removed by its Server, not a request waiting): the provider's state, or a lib/machines.js machine's status. @param {{ state?: string, status?: string } | null | undefined} m */
export const serverLinked = (m) => !!m && (m.state ? m.state === "linked" && m.status !== "revoked" : m.status !== "revoked");
/** The gate ctx of one Linked Server on Byx Desktop: its own capabilities, linked, and its own switch. @param {any} m @param {any} storage */
export const serverGate = (m, storage) => gateCtx({ features: m ? m.features : [], mode: "desktop", linked: serverLinked(m), switchOn: serverLinked(m) && serverSwitchOn(storage, serverOrigin(m)) });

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

/** This computer's own Workflows: on when its engine's switch is (GET /api/v2/flows enabled). Apart from every capability above, which is a private engine's. */
/** @param {{ flowsOn?: boolean } | null | undefined} st */
export const localFlowsOn = (st) => !!(st && st.flowsOn);

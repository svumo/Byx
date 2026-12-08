// Message bus: the app emits every parsed /ws message by its type, views subscribe with on(type, fn) -> off().
// The message types are in src/protocol.ts: on("v2_term_status", fn) hands fn a ServerMessageOf<"v2_term_status">. A type the protocol does not name gets its message untyped.
/** @typedef {import("../../../src/protocol.ts").WsServerType} WsServerType */
/** @template {WsServerType} K @typedef {import("../../../src/protocol.ts").ServerMessageOf<K>} ServerMessageOf */
/** @template {string} K @typedef {K extends WsServerType ? ServerMessageOf<K> : any} MessageOf */
export function createBus() {
  /** @type {Map<string, Set<(m: any) => void>>} */
  const subs = new Map();
  const bus = {
    /** @template {string} K @param {K} type @param {(m: NoInfer<MessageOf<K>>) => void} fn @returns {() => boolean} */
    on(type, fn) { if (!subs.has(type)) subs.set(type, new Set()); /** @type {Set<(m: any) => void>} */ (subs.get(type)).add(fn); return () => /** @type {Set<(m: any) => void>} */ (subs.get(type)).delete(fn); },
    /** @template {string} K @param {K} type @param {(m: NoInfer<MessageOf<K>>) => void} fn @returns {() => boolean} */
    once(type, fn) { const off = this.on(type, (m) => { off(); fn(m); }); return off; },
    /** @template {string} K @param {K} type @param {NoInfer<MessageOf<K>>} m */
    emit(type, m) { const s = subs.get(type); if (s) for (const f of [...s]) f(m); },
  };
  return bus;
}

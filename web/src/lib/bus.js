// Message bus: the app emits every parsed /ws message by its type, views subscribe with on(type, fn) -> off().
export function createBus() {
  const subs = new Map();
  return {
    on(type, fn) { if (!subs.has(type)) subs.set(type, new Set()); subs.get(type).add(fn); return () => subs.get(type).delete(fn); },
    once(type, fn) { const off = this.on(type, (m) => { off(); fn(m); }); return off; },
    emit(type, m) { const s = subs.get(type); if (s) for (const f of [...s]) f(m); },
  };
}

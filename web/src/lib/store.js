// A very small observable store: set(patch) merges and notifies subscribers once per microtask.
export function createStore(initial) {
  let state = { ...initial }, queued = false;
  const subs = new Set();
  const flush = () => { queued = false; for (const f of subs) f(state); };
  return {
    get: () => state,
    set(patch) { state = { ...state, ...patch }; if (!queued) { queued = true; queueMicrotask(flush); } },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

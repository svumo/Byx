// The Refresh buttons (Fleet > Accounts, the chat header, the sidebar) all do the same thing: ask the server for a fresh poll with the ws message
// usage_refresh. The server polls at most once per 15 s; a sooner request just re-sends the cached state with a note. bind() is called once by app.js.
let sendFn = null, store = null, timer = 0;

export function bindUsageRefresh({ send, store: s }) { sendFn = send; store = s; }

/** Ask for a fresh poll. Does nothing while one is already pending, except { force: true, account } (that account's login just changed): the server skips its 15 s limit for it and re-reads that login. */
export function refreshUsage(opts = {}) {
  const force = !!(opts && opts.force && opts.account);
  if (!sendFn || !store || (store.get().usageBusy && !force)) return;
  store.set({ usageBusy: true, usageNote: "" });
  sendFn(force ? { type: "usage_refresh", force: true, account: String(opts.account) } : { type: "usage_refresh" });
  clearTimeout(timer); timer = setTimeout(() => { if (store.get().usageBusy) store.set({ usageBusy: false }); }, 20000);   // no answer (socket down): let the button work again
}

/** The server's answer to usage_refresh: { refreshed, note }. */
export function usageRefreshed(m) {
  if (!store) return;
  clearTimeout(timer);
  store.set({ usageBusy: false, usageNote: (m && m.note) || "" });
}

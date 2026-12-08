// How an ssh server from GET /api/servers reads on screen. status is null until the server has been checked, then { state: "online" | "offline" | "error", error?, at }.
// (The old screens read `status.ok`, which the API never sends, so every checked server showed as not reachable.)
export function serverState(s) {
  const st = s && s.status, tried = !!st, ok = !!st && st.state === "online";
  const why = st && st.error ? " (" + st.error + ")" : "";
  return { ok, tried, label: ok ? "reachable" : tried ? "not reachable" + why : "not checked yet", at: st && st.at ? st.at : 0 };
}

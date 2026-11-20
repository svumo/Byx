"use strict";
// Stops browsers a cancelled or timed-out CI run left behind on the runner. They keep the shared Chrome profile folders, and the next run's browser tests then wait for
// a debugging port that never opens (one such run held the single runner for 25 minutes). Only the test profile folders are touched, never the owner's own Chrome.
const { dirFor, killHolders } = require("../chrome-profile");
const KINDS = ["shots", "quick", "livetest"];
(async () => {
  for (const k of KINDS) { try { await killHolders(dirFor(k)); } catch (e) { console.log("ci-clean: " + k + ": " + e.message); } }
  console.log("ci-clean: test browser profiles released (" + KINDS.join(", ") + ")");
})();

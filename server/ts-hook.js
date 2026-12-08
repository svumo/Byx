"use strict";
// node --require ./server/ts-hook.js server/server.js: the engine's .ts files load from the pre-stripped cache (prestrip.js), so Node's TypeScript stripper never loads in the server.
// A missing or stale cache is rebuilt first in a child node; a .ts the cache still does not match loads the normal way. npm start and the service add it unless BYX_PRESTRIP=0.
require("./prestrip").installHook();

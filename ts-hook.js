"use strict";
// node --require ./ts-hook.js server.js: the engine's .ts files load from the pre-stripped cache (prestrip.js), so Node's TypeScript stripper never loads in the server.
// A missing or stale cache is rebuilt first in a child node; a .ts the cache still does not match loads the normal way. BYX_PRESTRIP=1 makes npm start and the service add it.
require("./prestrip").installHook();

import { defineConfig } from "vite";

// The build lands in ../public/v2 so the existing static handler in server.js serves it at /v2/ with its
// CSP, nosniff and no-store headers, behind the identity gate and the second factor. The folder is git-ignored:
// CI and scripts/deploy.ps1 build it, nothing built is ever committed.
export default defineConfig({
  base: "/v2/",
  build: {
    outDir: "../public/v2",
    emptyOutDir: true,            // required because outDir is outside the Vite root
    sourcemap: false,
    modulePreload: { polyfill: false },   // server.js sends script-src 'self': no inline script may be needed
  },
  server: { port: 5173, strictPort: true },
});

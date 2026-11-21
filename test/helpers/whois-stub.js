// A stand-in for `tailscale whois --json <ip>` (auth.js runs it with node when NODE_ENV=test and BYX_WHOIS_STUB points here). Output is what tailscale prints, cut down to what auth.js reads.
// BYX_TEST_WHOIS (JSON { "<ip>": { "login": "...", "device": "..." } }) overrides the answers; with it set, an IP not in it is "no match" (exit 1), like a real stranger.
// Without it: 100.9.9.9 is evil@example.com, any other 100.x.y.z is me@example.com on a device named after the address (d-100-1-1-1), anything else is "no match".
const ip = process.argv[4] || "";
let table = null; try { table = process.env.BYX_TEST_WHOIS ? JSON.parse(process.env.BYX_TEST_WHOIS) : null; } catch { table = null; }
let hit = null;
if (table) hit = table[ip] || null;
else if (ip === "100.9.9.9") hit = { login: "evil@example.com", device: "laptop" };
else if (/^100\.\d+\.\d+\.\d+$/.test(ip)) hit = { login: "me@example.com", device: "d-" + ip.replace(/\./g, "-") };      // one device per address, like a real tailnet
if (!hit) { process.stderr.write("no match for " + ip + "\n"); process.exit(1); }
process.stdout.write(JSON.stringify({ Node: { ComputedName: hit.device, Name: hit.device + ".example.ts.net." }, UserProfile: { LoginName: hit.login } }));

// The desktop profile's startup contract with Byx Desktop's shell (spec 4.4 and 5, step 3). A Server (BYX_PROFILE unset or "server") never calls any of this,
// except listenPort, which gives a Server exactly the port it always had.
//   takeLaunchSecret(env)       reads BYX_LAUNCH_SECRET once and deletes it from env straight away (also when it is refused), so nothing started later can inherit it.
//                               child-env.js drops every BYX_* name from children as a second net. Throws (code "no_secret") unless it is exactly 64 hex characters
//                               (32 random bytes, which is what the shell makes), so a weak or hand-typed secret never starts an engine.
//                               It travels in the X-Byx-Launch header (local-auth.js). The one place the engine reads the secret: there is no other helper.
//                               What deleting cannot do: the environment block the OS gave the process at launch (/proc/<pid>/environ on Linux, the PEB on Windows)
//                               still holds it, readable by the same OS user, which is the boundary on the desktop profile anyway (spec 5).
//   launchSecret()              the secret, kept in this module's memory for the local gate. Never logged, never written anywhere.
//   refuseTailnet(env)          the Server's tailnet settings mean nothing on the desktop profile: one that is set refuses the start (code "tailnet_setting"), so a mix-up is loud
//   listenPort(env, profile)    a Server: PORT, else 8601 (PORT=0 is 8601 too, as always). Desktop: PORT, else 0, and 0 is a free port the OS picks (code "bad_port" for anything else)
//   readyLine(port)             "BYX_READY <port>": the one line the engine prints on stdout, once it is listening; the shell waits for it before it opens the window
//   stopOnStdinEnd(stdin, stop) the shell's Quit closes the engine's stdin: end of input (or a broken pipe) calls stop(why, quit) once. Windows has no SIGTERM to send.
//                               quit: the shell wrote the line "quit" first (its Quit, which asked the person); false when the pipe just went (the shell died)
import type { Env } from "../platform/types.ts";
import type { Profile } from "../profile.ts";

/** 32 random bytes, hex-encoded: 64 characters. Nothing shorter, longer or not hex is taken. */
export const SECRET_BYTES = 32;
export const SECRET_HEX = /^[0-9a-fA-F]{64}$/;
export const TAILNET_SETTINGS: readonly string[] = ["BYX_ALLOWED", "BYX_DEVICES", "BYX_HTTPS_ORIGIN", "BYX_HOSTS", "BYX_STEP_HOURS"];
export const SERVER_PORT = 8601;

let secret: string | null = null;

/** Reads and deletes BYX_LAUNCH_SECRET. Throws (code "no_secret") when it is missing or not exactly 64 hex characters; the message never contains the value. */
export function takeLaunchSecret(env: Env): string {
  const v = env.BYX_LAUNCH_SECRET;
  delete env.BYX_LAUNCH_SECRET;
  const n = typeof v === "string" ? v.length : 0;
  if (typeof v !== "string" || !SECRET_HEX.test(v)) {
    throw Object.assign(new Error("the desktop profile needs BYX_LAUNCH_SECRET (64 hex characters: " + SECRET_BYTES + " random bytes, a new one per launch; Byx Desktop's app passes it)" + (v ? ": the one given is " + n + " characters" + (n === 64 ? ", not all hex" : "") : "") + ". Refusing to start."), { code: "no_secret" });
  }
  secret = v;
  return v;
}

/** The launch secret taken at startup, or null on a Server (or before takeLaunchSecret). */
export const launchSecret = (): string | null => secret;

/** Throws (code "tailnet_setting") when any Server-only tailnet setting has a value. */
export function refuseTailnet(env: Env): void {
  const set = TAILNET_SETTINGS.filter((k) => String(env[k] ?? "").trim() !== "");
  if (set.length) throw Object.assign(new Error(set.join(", ") + (set.length === 1 ? " is a Server setting" : " are Server settings") + " (Tailscale logins and devices) and mean nothing on the desktop profile. Unset " + (set.length === 1 ? "it" : "them") + ". Refusing to start."), { code: "tailnet_setting" });
}

/** The port to listen on. A Server: +PORT || 8601, exactly as before. Desktop: 0 (any free port) unless PORT names one; anything that is not a port number throws (code "bad_port"). */
export function listenPort(env: Env, profile: Profile): number {
  if (profile !== "desktop") return +(env.PORT ?? "") || SERVER_PORT;
  const v = String(env.PORT ?? "").trim();
  if (v === "") return 0;
  if (!/^\d{1,5}$/.test(v) || +v > 65535) throw Object.assign(new Error("PORT=" + JSON.stringify(v.slice(0, 20)) + " is not a port number (0 picks a free one). Refusing to start."), { code: "bad_port" });
  return +v;
}

export const readyLine = (port: number): string => "BYX_READY " + port;

interface StdinLike { on(ev: string, fn: (...a: unknown[]) => void): unknown; resume(): unknown }
export const QUIT_LINE = "quit";
/** Calls stop(why, quit) once when stdin ends, closes or fails; quit is whether a line "quit" came first. Anything else the shell writes is dropped (only the start is kept). */
export function stopOnStdinEnd(stdin: StdinLike, stop: (why: string, quit: boolean) => void): void {
  let done = false, head = "";
  const once = (why: string) => () => { if (done) return; done = true; stop(why, head.split(/\r?\n/).slice(0, -1).includes(QUIT_LINE)); };
  stdin.on("data", (d) => { if (head.length < 64) head += String(d).slice(0, 64); });
  stdin.on("end", once("end of input"));
  stdin.on("close", once("closed"));
  stdin.on("error", once("error"));
  stdin.resume();
}

// Network constants shared by the request checks. auth.js and gate.js (SG-1) read the loopback addresses from here, so there is one list.
import { ReadOnlySet } from "./readonly-set.ts";

/** The socket addresses a connection from this computer has (IPv4, IPv4 on a dual-stack socket, IPv6). Exactly these; nothing else in 127.0.0.0/8. Read-only. */
export const LOOPBACK: ReadonlySet<string> = new ReadOnlySet(["127.0.0.1", "::ffff:127.0.0.1", "::1"]);

/** True when a socket's remoteAddress is one of LOOPBACK. Only the address: gate.js adds its own rule about identity headers on top. */
export const isLoopback = (address: unknown): boolean => typeof address === "string" && LOOPBACK.has(address);

// Network constants shared by the request checks. auth.js and gate.js (SG-1) read the loopback addresses from here, so there is one list.

const sealed = new WeakSet<object>();
/** A Set that cannot be changed once built: add, delete and clear throw. A shared security list must not be edited by one of the modules that reads it. */
class ReadOnlySet<T> extends Set<T> {
  constructor(items: Iterable<T>) { super(items); sealed.add(this); Object.freeze(this); }
  override add(v: T): this { if (sealed.has(this)) throw new TypeError("read-only set"); return super.add(v); }
  override delete(_v: T): boolean { throw new TypeError("read-only set"); }
  override clear(): void { throw new TypeError("read-only set"); }
}

/** The socket addresses a connection from this computer has (IPv4, IPv4 on a dual-stack socket, IPv6). Exactly these; nothing else in 127.0.0.0/8. */
export const LOOPBACK: ReadonlySet<string> = new ReadOnlySet(["127.0.0.1", "::ffff:127.0.0.1", "::1"]);

/** True when a socket's remoteAddress is one of LOOPBACK. Only the address: gate.js adds its own rule about identity headers on top. */
export const isLoopback = (address: unknown): boolean => typeof address === "string" && LOOPBACK.has(address);

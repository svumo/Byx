/** A Set that cannot be changed once built: add, delete and clear throw. For shared lists (loopback addresses, reserved names) that one reader must not edit for the others. */
const sealed = new WeakSet<object>();
export class ReadOnlySet<T> extends Set<T> {
  constructor(items: Iterable<T>) { super(items); sealed.add(this); Object.freeze(this); }
  override add(v: T): this { if (sealed.has(this)) throw new TypeError("read-only set"); return super.add(v); }      // the Set constructor itself calls add
  override delete(_v: T): boolean { throw new TypeError("read-only set"); }
  override clear(): void { throw new TypeError("read-only set"); }
}

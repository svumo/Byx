// A fixed-size ring for the Server usage history: the minute ring (the last hour) and the live ring (the last five minutes of 5 s samples).
// push() drops the oldest item once the ring is full; list() gives the items oldest first.
export interface Ring<T> {
  push(item: T): void;
  /** every item, oldest first (a new array) */
  list(): T[];
  /** the newest item, undefined when empty */
  last(): T | undefined;
  size(): number;
  clear(): void;
}

export function createRing<T>(cap: number): Ring<T> {
  if (!Number.isInteger(cap) || cap < 1) throw new Error("createRing: cap must be a whole number of 1 or more");
  let buf: T[] = [], head = 0;      // once full, head is the oldest item's index
  return {
    push(item) { if (buf.length < cap) buf.push(item); else { buf[head] = item; head = (head + 1) % cap; } },
    list: () => buf.slice(head).concat(buf.slice(0, head)),
    last: () => (buf.length ? buf[(head + buf.length - 1) % buf.length] : undefined),
    size: () => buf.length,
    clear() { buf = []; head = 0; },
  };
}

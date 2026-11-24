// Linux. For now the same as every other Unix-like (posix.ts); the Linux-only parts (/proc start times, process-group kills) come in here.
import { makePosix } from "./posix.ts";

const linux = makePosix("linux");

export default linux;

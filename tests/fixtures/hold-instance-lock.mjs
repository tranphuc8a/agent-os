// Holds the instance lock of the data directory given as argv[2] until the process is killed (tests only).
import { acquireInstanceLock } from "../../src/server/infrastructure/sqlite/instanceLock.js";

acquireInstanceLock(process.argv[2]);
process.stdout.write("LOCKED\n");
setInterval(() => undefined, 1 << 30);

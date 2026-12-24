import { boot } from "./boot";
import { closeDb } from "./db";
import { stopper } from "./shutdown";

// The job worker on its own, for when the web process runs with JOBS_IN_PROCESS=false.

const queue = await boot({ work: true });
console.log("worker running");

const stop = stopper({ stopQueue: () => queue.stop(), closeDb, exit: process.exit });
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

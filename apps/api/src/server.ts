import { boot } from "./boot";
import { config } from "./config";
import { closeDb } from "./db";
import { buildApp } from "./http/app";
import { stopper } from "./shutdown";

// The web process. Unless JOBS_IN_PROCESS=false it also runs the job worker,
// so one process is the whole backend.

const settings = config();
const queue = await boot({ work: settings.jobsInProcess });
const app = await buildApp();

const stop = stopper({ app, stopQueue: () => queue.stop(), closeDb, exit: process.exit });
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

await app.listen({ port: settings.port, host: settings.host });

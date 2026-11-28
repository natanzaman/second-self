import { boot, shutdown } from "./boot";
import { config } from "./config";
import { buildApp } from "./http/app";

// The web process. Unless JOBS_IN_PROCESS=false it also runs the job worker,
// so one process is the whole backend.

const settings = config();
const queue = await boot({ work: settings.jobsInProcess });
const app = await buildApp();

const stop = async () => {
  await app.close();
  await shutdown(queue);
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

await app.listen({ port: settings.port, host: settings.host });

import { boot, shutdown } from "./boot";

// The job worker on its own, for when the web process runs with JOBS_IN_PROCESS=false.

const queue = await boot({ work: true });
console.log("worker running");

const stop = async () => {
  await shutdown(queue);
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

import Fastify from "fastify";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { stopper } from "../src/shutdown";

// Stopping on SIGTERM: Render kills the process 30 seconds after asking, so
// nothing may hold it up, and what can finish cleanly does.

afterEach(() => vi.restoreAllMocks());

const limits = { headStartMs: 30, httpMs: 200, queueMs: 200, dbMs: 200 };
const never = () => new Promise<void>(() => undefined);

test("a paused media player does not hold up the stop", async () => {
  const app = Fastify();
  app.get("/media", (_request, reply) => reply.send(new Readable({ read() { this.push(Buffer.alloc(65536)); } })));
  await app.listen({ port: 0, host: "127.0.0.1" });
  const player = await new Promise<http.IncomingMessage>((resolve) => http.get({ host: "127.0.0.1", port: (app.server.address() as AddressInfo).port, path: "/media" }, resolve));
  player.pause();
  const cut = new Promise((resolve) => player.on("close", resolve));
  player.on("error", () => undefined);

  const steps: string[] = [];
  const started = Date.now();
  await stopper({
    app,
    stopQueue: async () => void steps.push(Date.now() - started < limits.httpMs ? "queue, while the player is open" : "queue, late"),
    closeDb: async () => void steps.push("db"),
    exit: (code) => void steps.push(`exit ${code}`),
    limits,
  })();
  expect(steps).toEqual(["queue, while the player is open", "db", "exit 0"]);
  expect(Date.now() - started).toBeLessThan(2000);
  player.resume();
  await cut;
});

test("requests under way finish before the queue stops, so what they saved is still queued", async () => {
  const steps: string[] = [];
  await stopper({
    app: { close: async () => void steps.push("http"), server: { closeAllConnections: () => void steps.push("cut") } },
    stopQueue: async () => void steps.push("queue"),
    closeDb: async () => void steps.push("db"),
    exit: () => void steps.push("exit"),
    limits,
  })();
  expect(steps).toEqual(["http", "queue", "db", "exit"]);
});

test("parts that hang or fail are passed over, and a second signal changes nothing", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const exit = vi.fn();
  const closeDb = vi.fn(never);
  const stop = stopper({ app: { close: () => Promise.reject(new Error("no")), server: { closeAllConnections: () => undefined } }, stopQueue: never, closeDb, exit, limits });
  await Promise.all([stop(), stop()]);
  expect(closeDb).toHaveBeenCalledTimes(1);
  expect(exit.mock.calls).toEqual([[0]]);
});

test("the default limits add up to less than Render's 30 seconds", async () => {
  vi.useFakeTimers();
  try {
    const exit = vi.fn();
    void stopper({ app: { close: never, server: { closeAllConnections: () => undefined } }, stopQueue: never, closeDb: never, exit })();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(exit).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

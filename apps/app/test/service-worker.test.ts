import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

// public/sw.js runs in the browser only, so it is run here with stand-ins for what it calls.

test("the shell is saved for offline use even when the page reads its copy first", async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const saved: Response[] = [];
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  runInNewContext(readFileSync(fileURLToPath(new URL("../public/sw.js", import.meta.url)), "utf8"), {
    URL,
    Response,
    fetch: async () => new Response("the new shell"),
    caches: { open: async () => (await opened, { put: async (_path: string, response: Response) => void saved.push(response) }) },
    self: { location: { origin: "https://journal.test" }, addEventListener: (name: string, handler: (event: unknown) => void) => (handlers[name] = handler) },
  });

  let answer!: Promise<Response>;
  const waits: Promise<unknown>[] = [];
  handlers.fetch!({
    request: { url: "https://journal.test/today", method: "GET", mode: "navigate" },
    respondWith: (response: Promise<Response>) => (answer = response),
    waitUntil: (work: Promise<unknown>) => waits.push(work),
  });
  expect(await (await answer).text()).toBe("the new shell"); // the page has read it
  open(); // and only now does the cache open
  await Promise.all(waits);
  expect(saved).toHaveLength(1);
  expect(await saved[0]!.text()).toBe("the new shell");
});

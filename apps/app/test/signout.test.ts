import { beforeEach, describe, expect, it, vi } from "vitest";

// Signing out: what is cleared from the device, and what happens when the
// server cannot be told. Storage is held in memory and the server is a stubbed fetch.

const fake = vi.hoisted(() => ({ stored: new Map<string, string>() }));

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("./storage", () => ({
  tokens: { get: async () => null, set: async () => undefined, clear: async () => undefined },
  getItem: async (name: string) => fake.stored.get(name) ?? null,
  setItem: async (name: string, value: string) => void fake.stored.set(name, value),
  removeItem: async (name: string) => void fake.stored.delete(name),
}));

import * as account from "../src/lib/api";

const server = { online: true, signedIn: true, deletes: 0, deleteStatus: 200 };

beforeEach(() => {
  fake.stored.clear();
  fake.stored.set("signed-in", "1");
  fake.stored.set("draft", "half a thought");
  Object.assign(server, { online: true, signedIn: true, deletes: 0, deleteStatus: 200 });
  vi.stubGlobal("fetch", async (_url: string, init: { method: string }) => {
    if (!server.online) throw new TypeError("Failed to fetch");
    if (init.method === "DELETE") {
      server.deletes++;
      if (server.deleteStatus !== 200) return Response.json({ error: server.deleteStatus === 401 ? "signed_out" : "error" }, { status: server.deleteStatus });
      server.signedIn = false;
    }
    if (init.method === "POST") server.signedIn = true;
    return Response.json({ state: server.signedIn ? "signed_in" : "signed_out", csrf_token: "fake" });
  });
});

describe("the clean-up steps", () => {
  it("runs every step, even after one throws or rejects", async () => {
    const ran: string[] = [];
    await account.runCleanUp([
      () => {
        ran.push("throws");
        throw new Error("no");
      },
      async () => {
        ran.push("rejects");
        throw new Error("no");
      },
      async () => void ran.push("works"),
    ]);
    expect(ran).toEqual(["throws", "rejects", "works"]);
  });
});

describe("signing out", () => {
  it("says the server confirmed, and clears the draft and the device's own steps", async () => {
    const step = vi.fn(async () => undefined);
    expect(await account.signOut([step])).toBe(true);
    expect(step).toHaveBeenCalledOnce();
    expect(fake.stored.has("draft")).toBe(false);
    expect(fake.stored.has("signed-in")).toBe(false);
  });

  it("says so when the server could not be told, and still clears the device", async () => {
    server.online = false;
    const step = vi.fn(async () => undefined);
    expect(await account.signOut([step])).toBe(false);
    expect(step).toHaveBeenCalledOnce();
    expect(fake.stored.has("draft")).toBe(false);
    expect(fake.stored.has("signed-in")).toBe(false);
  });

  it("counts a session the server had already ended as confirmed, but not a refusal", async () => {
    server.deleteStatus = 401;
    expect(await account.signOut()).toBe(true);
    server.deleteStatus = 403;
    expect(await account.signOut()).toBe(false);
  });

  it("ends a session left live by an offline sign-out instead of signing back in", async () => {
    server.online = false;
    await account.signOut();
    expect(await account.signOutPending()).toBe(true);
    server.online = true;
    expect((await account.loadSession()).state).toBe("signed_out");
    expect(server.deletes).toBe(1);
    expect(await account.signOutPending()).toBe(false);
  });

  it("does not end a session you signed in to afterwards", async () => {
    server.online = false;
    await account.signOut();
    server.online = true;
    await account.signIn({ email: "a@example.com", password: "fake" });
    expect((await account.loadSession()).state).toBe("signed_in");
    expect(server.deletes).toBe(0);
  });
});

import { describe, expect, test } from "vitest";
import { loadConfig } from "../src/config";

describe("settings that would start the wrong server", () => {
  test("an unknown NODE_ENV is refused, never run as development with its public secret", () => {
    for (const mode of ["prod", "Production", "staging", " production"]) expect(() => loadConfig({ NODE_ENV: mode })).toThrow(/NODE_ENV must be/);
    expect(loadConfig({}).env).toBe("development");
    expect(loadConfig({ NODE_ENV: "" }).env).toBe("development");
    expect(loadConfig({ NODE_ENV: "development" }).env).toBe("development");
  });

  test("PORT and JOB_CONCURRENCY must be positive whole numbers", () => {
    for (const value of ["0", "-1", "2.5", "many", "NaN"]) {
      expect(() => loadConfig({ PORT: value })).toThrow(/PORT must be a whole number/);
      expect(() => loadConfig({ JOB_CONCURRENCY: value })).toThrow(/JOB_CONCURRENCY must be a whole number/);
    }
    expect(() => loadConfig({ PORT: "70000" })).toThrow(/PORT must be/);
    expect(loadConfig({})).toMatchObject({ port: 3000, jobConcurrency: 2 });
    expect(loadConfig({ PORT: "10000", JOB_CONCURRENCY: "4" })).toMatchObject({ port: 10000, jobConcurrency: 4 });
  });
});

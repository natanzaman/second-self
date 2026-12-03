import type { BackupStatus } from "@second-self/shared";
import { describe, expect, it } from "vitest";
import { backupLine } from "../src/lib/backup";

// The one line Settings shows about backups. Times are formatted in en-US and
// UTC here so the test reads the same on any machine.

const format = { locale: "en-US", timeZone: "UTC" };
const on = (fields: Partial<BackupStatus>): BackupStatus => ({ enabled: true, last_run: null, last_success_at: null, overdue: false, ...fields });
const run = (status: "succeeded" | "failed" | "running" | "partial", at: string, files_failed = 0) => ({ status, started_at: at, finished_at: status === "running" ? null : at, files_failed });

describe("backupLine", () => {
  it("says backups are off, or that none has run yet", () => {
    expect(backupLine(undefined, format)).toBeNull();
    expect(backupLine({ enabled: false, last_run: null, last_success_at: null, overdue: false }, format)).toBe("Backups off");
    expect(backupLine(on({}), format)).toBe("No backup yet");
    expect(backupLine(on({ overdue: true }), format)).toBe("No backup yet. None has worked yet.");
  });

  it("gives the time of the last good one", () => {
    const at = "2026-12-02T03:17:00.000Z";
    expect(backupLine(on({ last_run: run("succeeded", at), last_success_at: at }), format)).toBe("Last backup: Dec 2, 3:17 AM");
  });

  it("says when the last one failed, and warns after 48 hours", () => {
    const good = "2026-11-30T03:17:00.000Z";
    expect(backupLine(on({ last_run: run("failed", "2026-12-02T03:17:00.000Z"), last_success_at: good }), format)).toBe(
      "Last backup failed (Dec 2, 3:17 AM). Last good one: Nov 30, 3:17 AM",
    );
    expect(backupLine(on({ last_run: run("failed", "2026-12-02T03:17:00.000Z"), last_success_at: good, overdue: true }), format)).toBe(
      "Last backup failed (Dec 2, 3:17 AM). Last good one: Nov 30, 3:17 AM. None has worked for over 48 hours.",
    );
    expect(backupLine(on({ last_run: run("failed", "2026-12-02T03:17:00.000Z"), overdue: true }), format)).toBe(
      "Last backup failed (Dec 2, 3:17 AM). None has worked yet.",
    );
  });

  it("says when the last one left files out", () => {
    const good = "2026-11-30T03:17:00.000Z";
    expect(backupLine(on({ last_run: run("partial", "2026-12-02T03:17:00.000Z", 2), last_success_at: good }), format)).toBe(
      "Last backup left 2 files out (Dec 2, 3:17 AM). Last full one: Nov 30, 3:17 AM",
    );
    expect(backupLine(on({ last_run: run("partial", "2026-12-02T03:17:00.000Z", 1) }), format)).toBe("Last backup left 1 file out (Dec 2, 3:17 AM)");
  });

  it("says when one is running", () => {
    expect(backupLine(on({ last_run: run("running", "2026-12-03T03:17:00.000Z") }), format)).toBe("Backing up now");
    // Running does not hide that the last good one is old.
    expect(backupLine(on({ last_run: run("running", "2026-12-03T03:17:00.000Z"), last_success_at: "2026-11-30T03:17:00.000Z", overdue: true }), format)).toBe(
      "Backing up now. Last backup: Nov 30, 3:17 AM. None has worked for over 48 hours.",
    );
  });
});

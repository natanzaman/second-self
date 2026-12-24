import type { BackupStatus } from "@second-self/shared";
import { BACKUP_OVERDUE_HOURS } from "@second-self/shared/values";

// The one line Settings shows about nightly backups.

export interface LineFormat {
  /** Undefined: the device's own. */
  locale?: string;
  timeZone?: string;
}

function when(iso: string, format: LineFormat): string {
  const date = new Date(iso);
  const day = date.toLocaleDateString(format.locale, { day: "numeric", month: "short", timeZone: format.timeZone });
  const time = date.toLocaleTimeString(format.locale, { hour: "numeric", minute: "2-digit", timeZone: format.timeZone });
  return `${day}, ${time}`;
}

/** Null when the server says nothing about backups (an older server). */
export function backupLine(backup: BackupStatus | undefined, format: LineFormat = {}): string | null {
  if (!backup) return null;
  if (!backup.enabled) return "Backups off";
  const last = backup.last_run;
  const good = backup.last_success_at ? when(backup.last_success_at, format) : null;
  const warning = backup.overdue ? (good ? `None has worked for over ${BACKUP_OVERDUE_HOURS} hours.` : "None has worked yet.") : null;
  const ended = last ? when(last.finished_at ?? last.started_at, format) : "";
  // Sentences joined with ". ", the last one without a full stop unless it is the warning.
  const say = (...parts: (string | null)[]) => {
    const kept = parts.filter((part): part is string => Boolean(part));
    return kept.map((part, index) => (index < kept.length - 1 && !part.endsWith(".") ? `${part}.` : part)).join(" ");
  };
  if (!last) return say("No backup yet", warning);
  if (last.status === "running") return say("Backing up now", good && `Last backup: ${good}`, warning);
  if (last.status === "failed") return say(`Last backup failed (${ended})`, good && `Last good one: ${good}`, warning);
  if (last.status === "partial") {
    const count = `${last.files_failed} file${last.files_failed === 1 ? "" : "s"}`;
    return say(`Last backup left ${count} out (${ended})`, good && `Last full one: ${good}`, warning);
  }
  return say(`Last backup: ${good ?? ended}`, warning);
}

import { BACKUP_OVERDUE_HOURS, type BackupStatus } from "@second-self/shared";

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
  const overdue = backup.overdue ? (good ? ` None has worked for over ${BACKUP_OVERDUE_HOURS} hours.` : " None has worked yet.") : "";
  if (!last) return "No backup yet";
  if (last.status === "running") return good ? `Backing up now. Last backup: ${good}` : "Backing up now";
  if (last.status === "failed") return `Last backup failed (${when(last.finished_at ?? last.started_at, format)}).${good ? ` Last good one: ${good}` : ""}${overdue && good ? "." : ""}${overdue}`;
  return `Last backup: ${good ?? when(last.finished_at ?? last.started_at, format)}${overdue ? `.${overdue}` : ""}`;
}

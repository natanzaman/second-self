// Capture is a tab that stays open for days, so the date it shows is either one
// the owner picked, which holds, or simply today, which follows the clock.

/** The date the capture screen should show now. */
export function followClock(current: string, picked: boolean, today: string): string {
  return picked ? current : today;
}

/** An imported file is dated by the file itself unless a date was picked. */
export function importDate(date: string, picked: boolean, fileDay: string): string {
  return picked ? date : fileDay;
}

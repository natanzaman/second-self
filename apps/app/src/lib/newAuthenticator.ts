import type { ConfirmNewAuthenticatorRequest } from "@second-self/shared";
import { ApiError, confirmNewAuthenticator, describe } from "./api";
import { getItem, removeItem, setItem } from "./storage";
import { enablePush, pushEnabled } from "./thisDevice";

// Switching to a new authenticator app, when the reply may be lost or the page
// closed: the server has then replaced the recovery codes, and nobody has seen
// the new ones. This device remembers that until codes are saved.

/** Set from just before a switch is sent until its new recovery codes are saved. Holds no secret. */
const UNSAVED = "new-recovery-codes-unsaved";

const watchers = new Set<() => void>();

export async function codesUnsaved(): Promise<boolean> {
  return (await getItem(UNSAVED)) !== null;
}

export async function setCodesUnsaved(unsaved: boolean): Promise<void> {
  await (unsaved ? setItem(UNSAVED, "1") : removeItem(UNSAVED));
  for (const changed of watchers) changed();
}

/** Calls back whenever the note is set or cleared; call what it returns to stop. */
export function watchCodesUnsaved(changed: () => void): () => void {
  watchers.add(changed);
  return () => void watchers.delete(changed);
}

export interface Attempt {
  /** An earlier confirm of this setup had no clear answer, so it may have gone through. */
  unsure: boolean;
  /** The note was there before this setup started, so a refusal does not clear it. */
  notedBefore: boolean;
}

export type SwitchResult = { codes: string[] } | { problem: string; startAgain: boolean; unsure: boolean };

export async function confirmSwitch(request: Omit<ConfirmNewAuthenticatorRequest, "session">, attempt: Attempt): Promise<SwitchResult> {
  await setCodesUnsaved(true);
  try {
    return { codes: (await confirmNewAuthenticator(request)).recovery_codes };
  } catch (error) {
    const refusal = error instanceof ApiError && error.status < 500 ? error.code : null;
    // The server looks at the code only while the setup still holds, so a wrong code means nothing has changed yet.
    const unsure = refusal === null || (attempt.unsure && refusal !== "invalid_code");
    if (!unsure && !attempt.notedBefore) await setCodesUnsaved(false);

    // After a switch the setup is used up, and in a browser the old session, with its CSRF token, is gone.
    if (attempt.unsure && (refusal === "reset_expired" || refusal === "csrf")) {
      return {
        problem: "The change may already have gone through. Sign in with a code from the new app, then make new recovery codes in Settings: the old ones no longer work.",
        startAgain: true,
        unsure,
      };
    }
    if (refusal === "reset_expired") return { problem: "This setup no longer works. Start again.", startAgain: true, unsure };
    return { problem: describe(error), startAgain: false, unsure };
  }
}

/**
 * A switch forgets every device that gets notifications, the lost phone among
 * them. If they are on here, this device registers again; nothing is asked,
 * since they were already allowed. False when that did not work.
 */
export async function keepNotifications(): Promise<boolean> {
  try {
    return !(await pushEnabled()) || (await enablePush()) === "enabled";
  } catch {
    return false;
  }
}

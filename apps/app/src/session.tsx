import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { SessionState, UpdateAccountRequest } from "@second-self/shared";
import { api, loadSession, OfflineError, signOutPending, whenSignedOut } from "./lib/api";
import { startOutbox } from "./lib/outbox";
import { getItem, removeItem, setItem, tokens } from "./lib/storage";

type Auth = "loading" | "setup" | "signed_out" | "signed_in";

export interface Session {
  auth: Auth;
  /** True when the server cannot be reached and the app is running from this device alone. */
  offline: boolean;
  email: string | null;
  recoveryCodesLeft: number | null;
  setupTokenRequired: boolean;
  refresh(): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("No session");
  return session;
}

const REMEMBERED = "signed-in";

/**
 * Tells the journal which time zone this device is in whenever it differs from
 * what the journal has, so "tomorrow at nine" and "today" mean yours. Runs
 * after sign-in and each time the app starts.
 */
function reportTimeZone(known: string | undefined) {
  let zone: string | undefined;
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return; // a runtime without time zone names: leave the journal's setting alone
  }
  if (!zone || zone === known) return;
  void api("/api/account", { method: "PATCH", body: { time_zone: zone } satisfies UpdateAccountRequest }).catch(() => undefined);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Omit<Session, "refresh">>({
    auth: "loading",
    offline: false,
    email: null,
    recoveryCodesLeft: null,
    setupTokenRequired: false,
  });

  const apply = useCallback((session: SessionState) => {
    const auth: Auth = session.state === "setup_required" ? "setup" : session.state;
    void (auth === "signed_in" ? setItem(REMEMBERED, "1") : removeItem(REMEMBERED));
    if (auth === "signed_in") reportTimeZone(session.user?.time_zone);
    setState({
      auth,
      offline: false,
      email: session.user?.email ?? null,
      recoveryCodesLeft: session.user?.recovery_codes_left ?? null,
      setupTokenRequired: session.setup_token_required,
    });
  }, []);

  const refresh = useCallback(async () => {
    try {
      apply(await loadSession());
    } catch (error) {
      // You signed out here and the server has not confirmed it yet: signed out all the same.
      if (await signOutPending()) {
        setState((current) => ({ ...current, auth: "signed_out", offline: true, email: null, recoveryCodesLeft: null }));
        return;
      }
      // No connection: if this device was signed in, capture still works. Whatever
      // is captured waits in the outbox and is sent once the server is back.
      const wasSignedIn = error instanceof OfflineError && ((await getItem(REMEMBERED)) !== null || (await tokens.get()) !== null);
      setState((current) =>
        wasSignedIn
          ? { ...current, auth: "signed_in", offline: true }
          : { ...current, auth: current.auth === "loading" ? "signed_out" : current.auth, offline: true },
      );
    }
  }, [apply]);

  useEffect(() => {
    void refresh();
    whenSignedOut(() => void refresh());
  }, [refresh]);

  useEffect(() => {
    if (state.auth !== "signed_in") return;
    return startOutbox();
  }, [state.auth]);

  // Come back from offline as soon as the server answers again.
  useEffect(() => {
    if (!state.offline) return;
    const timer = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(timer);
  }, [state.offline, refresh]);

  return <SessionContext.Provider value={{ ...state, refresh }}>{children}</SessionContext.Provider>;
}

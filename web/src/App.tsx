import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { loadSession, OfflineError, whenSignedOut } from "./lib/api";
import { startOutbox } from "./lib/outbox";
import type { SessionState } from "./types";
import { Shell } from "./components/Shell";
import { SetUp, SignIn } from "./screens/Auth";
import { Capture } from "./screens/Capture";
import { Timeline } from "./screens/Timeline";
import { EntryScreen } from "./screens/Entry";
import { Search } from "./screens/Search";
import { Settings } from "./screens/Settings";

type Auth = "loading" | "setup" | "signed_out" | "signed_in";

interface Session {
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

const REMEMBERED = "second-self:signed-in";

export function App() {
  const [state, setState] = useState<Omit<Session, "refresh">>({
    auth: "loading",
    offline: false,
    email: null,
    recoveryCodesLeft: null,
    setupTokenRequired: false,
  });

  const apply = useCallback((session: SessionState) => {
    const auth: Auth = session.state === "setup_required" ? "setup" : session.state;
    if (auth === "signed_in") localStorage.setItem(REMEMBERED, "1");
    else localStorage.removeItem(REMEMBERED);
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
      // No connection: if this device was signed in, capture still works. Whatever
      // is captured waits in the outbox and is sent once the server is back.
      if (error instanceof OfflineError && localStorage.getItem(REMEMBERED)) {
        setState((current) => ({ ...current, auth: "signed_in", offline: true }));
      } else {
        setState((current) => ({ ...current, auth: current.auth === "loading" ? "signed_out" : current.auth, offline: true }));
      }
    }
  }, [apply]);

  useEffect(() => {
    void refresh();
    whenSignedOut(() => void refresh());
    const online = () => void refresh();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [refresh]);

  useEffect(() => {
    if (state.auth !== "signed_in") return;
    return startOutbox();
  }, [state.auth]);

  if (state.auth === "loading") return null;

  return (
    <SessionContext.Provider value={{ ...state, refresh }}>
      {state.auth === "setup" && <SetUp />}
      {state.auth === "signed_out" && <SignIn />}
      {state.auth === "signed_in" && (
        <Shell>
          <Routes>
            <Route path="/" element={<Capture />} />
            <Route path="/timeline" element={<Timeline />} />
            <Route path="/entries/:id" element={<EntryScreen />} />
            <Route path="/search" element={<Search />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Shell>
      )}
    </SessionContext.Provider>
  );
}

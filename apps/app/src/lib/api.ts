import { Platform } from "react-native";
import type {
  ApiErrorBody,
  ChangePasswordRequest,
  ChangePasswordResponse,
  ConfirmNewAuthenticatorRequest,
  EndSessionsRequest,
  NewAuthenticatorRequest,
  NewAuthenticatorResponse,
  NewRecoveryCodesRequest,
  RecoveryCodesResponse,
  SessionsResponse,
  SessionState,
  SetupConfirmRequest,
  SetupConfirmResponse,
  SetupRequest,
  SetupResponse,
  SignInRequest,
} from "@second-self/shared";
import { getItem, removeItem, setItem, tokens } from "./storage";

// Every call the app makes goes through here.
//
// In the browser the app is served by the API itself: requests are same-origin,
// the session is an httpOnly cookie, and anything that changes something
// carries the CSRF token. On the iPhone the API lives at EXPO_PUBLIC_API_URL
// and the session is a bearer token kept in the Keychain; no CSRF token needed.

const native = Platform.OS !== "web";

/** Where the API is. Empty in the browser (same origin). */
export const API_BASE = native ? (process.env.EXPO_PUBLIC_API_URL ?? "").replace(/\/+$/, "") : "";

/** False only for a phone build that was made without an API address. */
export const apiConfigured = !native || /^https?:\/\//.test(API_BASE);

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The request never reached the server: offline, or the server is down. */
export class OfflineError extends Error {
  constructor() {
    super("Can't reach the journal right now.");
  }
}

/** What went wrong, in words for the screen. */
export function describe(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof OfflineError) return "Can't reach the journal. Check your connection and try again.";
  return "Something went wrong. Try again.";
}

let csrfToken = "";
let bearer: string | null = null;
let bearerLoaded = !native;
let onSignedOut: (() => void) | null = null;
/** True while this device's session is being swapped for a new one. */
let replacingSession = false;

/** What the current session authenticates with; it changes when the session does. */
const credential = () => (native ? bearer : csrfToken);

export function whenSignedOut(handler: () => void) {
  onSignedOut = handler;
}

/** Reads the saved token from the Keychain once, before the first request. */
async function ready(): Promise<void> {
  if (bearerLoaded) return;
  bearer = await tokens.get();
  bearerLoaded = true;
}

/**
 * True once there is something to authenticate a change with. The outbox
 * never sends before this: an app opened with no connection has no live
 * session yet, and a request made without one would be refused.
 */
export function canSend(): boolean {
  return native ? !!bearer : !!csrfToken;
}

/** Turns a path from the API ("/api/...") into something fetchable on this platform. */
export function absoluteUrl(pathOrUrl: string): string {
  return /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : `${API_BASE}${pathOrUrl}`;
}

/** The headers that authenticate a request made outside `api()`, such as an upload or a download. */
export function authHeaders(method = "GET"): Record<string, string> {
  if (native) return bearer ? { Authorization: `Bearer ${bearer}` } : {};
  return method === "GET" ? {} : { "X-CSRF-Token": csrfToken };
}

/** A request that has not finished by then never will: it counts as offline. */
const TIMEOUT_MS = 30_000;

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  await ready();
  const method = options.method ?? "GET";
  const sentWith = credential();
  const headers: Record<string, string> = { Accept: "application/json", ...authHeaders(method) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  let data: Partial<ApiErrorBody> & { csrf_token?: unknown };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    response = await fetch(absoluteUrl(path), {
      method,
      headers,
      credentials: native ? "omit" : "same-origin",
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    });
    data = (await response.json().catch(() => ({}))) as typeof data;
    if (controller.signal.aborted) throw new OfflineError(); // cut off part-way through the reply
  } catch {
    throw new OfflineError();
  } finally {
    clearTimeout(timer);
  }

  // A proxy or the service worker answering in the server's place is not an answer.
  if (response.status >= 502 && response.status <= 504) throw new OfflineError();

  if (typeof data.csrf_token === "string") csrfToken = data.csrf_token;

  if (!response.ok) {
    // Refused because a new session has taken the old one's place is not signed out.
    if (response.status === 401 && data.error === "signed_out" && !replacingSession && sentWith === credential()) {
      if (native && bearer) {
        bearer = null;
        await tokens.clear();
      }
      onSignedOut?.();
    }
    throw new ApiError(response.status, data.error ?? "error", data.message ?? "Something went wrong.");
  }
  return data as T;
}

async function keepToken(token: string | undefined) {
  if (!native || !token) return;
  bearer = token;
  bearerLoaded = true;
  await tokens.set(token);
}

/** Set from the moment you sign out until the server is known to have ended the session. */
const LEAVING = "signing-out";

/** True while you have signed out here but the server may still hold the session. */
export async function signOutPending(): Promise<boolean> {
  return (await getItem(LEAVING)) !== null;
}

/**
 * The session as the server has it. In the browser a sign-out made offline
 * leaves the cookie live, so that session is ended here, not signed back in to.
 */
export async function loadSession(): Promise<SessionState> {
  let session = await api<SessionState>("/api/session");
  if (await signOutPending()) {
    if (session.state === "signed_in") {
      await api("/api/session", { method: "DELETE" });
      session = await api<SessionState>("/api/session");
    }
    await removeItem(LEAVING);
  }
  return session;
}

/** Signs in. The phone asks for a token session; the browser gets its cookie. */
export async function signIn(credentials: Omit<SignInRequest, "session">): Promise<SessionState> {
  const session = await api<SessionState>("/api/session", {
    method: "POST",
    body: { ...credentials, session: native ? "token" : "cookie" } satisfies SignInRequest,
  });
  await removeItem(LEAVING); // this is a new session, not the one signed out of
  await keepToken(session.token);
  return session;
}

/** First run, step one. The phone asks for a token session here too, so no cookie is ever involved. */
export function startSetup(request: Omit<SetupRequest, "session">): Promise<SetupResponse> {
  return api<SetupResponse>("/api/setup", {
    method: "POST",
    body: { ...request, session: native ? "token" : "cookie" } satisfies SetupRequest,
  });
}

export async function confirmSetup(request: Omit<SetupConfirmRequest, "session">): Promise<SetupConfirmResponse> {
  const result = await api<SetupConfirmResponse>("/api/setup/confirm", {
    method: "POST",
    body: { ...request, session: native ? "token" : "cookie" } satisfies SetupConfirmRequest,
  });
  await keepToken(result.token);
  return result;
}

/** For a lost phone: starts setting up a new authenticator app. Changes nothing yet. */
export function startNewAuthenticator(request: Omit<NewAuthenticatorRequest, "session">): Promise<NewAuthenticatorResponse> {
  return api<NewAuthenticatorResponse>("/api/authenticator", {
    method: "POST",
    body: { ...request, session: native ? "token" : "cookie" } satisfies NewAuthenticatorRequest,
  });
}

/** Switches to the new app. Every session ends, and this device gets a new one in its place. */
export async function confirmNewAuthenticator(request: Omit<ConfirmNewAuthenticatorRequest, "session">): Promise<SetupConfirmResponse> {
  replacingSession = true;
  try {
    const result = await api<SetupConfirmResponse>("/api/authenticator/confirm", {
      method: "POST",
      body: { ...request, session: native ? "token" : "cookie" } satisfies ConfirmNewAuthenticatorRequest,
    });
    await removeItem(LEAVING); // as in signIn
    await keepToken(result.token);
    return result;
  } finally {
    replacingSession = false;
  }
}

/** Runs every step; one that fails does not stop the others. */
export async function runCleanUp(steps: (() => unknown)[]): Promise<void> {
  for (const step of steps) {
    try {
      await step();
    } catch {
      // The rest still has to be cleared.
    }
  }
}

/**
 * Signs this device out and clears what is yours from it: the saved text draft
 * (DRAFT in WritePanel.tsx) and whatever `steps` clear. Captures still waiting
 * in the outbox stay. False when the server did not confirm the session ended.
 */
export async function signOut(steps: (() => unknown)[] = []): Promise<boolean> {
  await setItem(LEAVING, "1");
  await runCleanUp([() => removeItem("draft"), ...steps]);
  const confirmed = await api("/api/session", { method: "DELETE" }).then(
    () => true,
    (error: unknown) => error instanceof ApiError && error.status === 401, // it had already ended
  );
  // Also when the server could not be told: this device no longer counts as
  // signed in when it is next opened offline (REMEMBERED in session.tsx).
  await removeItem("signed-in");
  if (native) {
    bearer = null;
    await tokens.clear();
  }
  return confirmed;
}

// --- the owner's account --------------------------------------------------------

/** Every device signed in to the journal, this one marked. */
export function listSessions(): Promise<SessionsResponse> {
  return api<SessionsResponse>("/api/account/sessions");
}

/** Signs one other device out, with a current code. (This device signs out with `signOut`.) */
export function endSession(id: number, proof: EndSessionsRequest): Promise<SessionsResponse> {
  return api<SessionsResponse>(`/api/account/sessions/${id}`, { method: "DELETE", body: proof });
}

export function endOtherSessions(proof: EndSessionsRequest): Promise<SessionsResponse> {
  return api<SessionsResponse>("/api/account/sessions", { method: "DELETE", body: proof });
}

/** Every other device is signed out once it is changed. */
export function changePassword(request: ChangePasswordRequest): Promise<ChangePasswordResponse> {
  return api<ChangePasswordResponse>("/api/account/password", { method: "POST", body: request });
}

/** The old codes stop working. The new ones are in this reply only. */
export function newRecoveryCodes(request: NewRecoveryCodesRequest): Promise<RecoveryCodesResponse> {
  return api<RecoveryCodesResponse>("/api/account/recovery-codes", { method: "POST", body: request });
}

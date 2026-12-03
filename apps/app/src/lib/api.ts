import { Platform } from "react-native";
import type {
  ApiErrorBody,
  ChangePasswordRequest,
  ChangePasswordResponse,
  EndSessionsRequest,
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
import { tokens } from "./storage";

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

let csrfToken = "";
let bearer: string | null = null;
let bearerLoaded = !native;
let onSignedOut: (() => void) | null = null;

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

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  await ready();
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json", ...authHeaders(method) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(absoluteUrl(path), {
      method,
      headers,
      credentials: native ? "omit" : "same-origin",
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new OfflineError();
  }

  // A proxy or the service worker answering in the server's place is not an answer.
  if (response.status >= 502 && response.status <= 504) throw new OfflineError();

  const data = (await response.json().catch(() => ({}))) as Partial<ApiErrorBody> & { csrf_token?: unknown };
  if (typeof data.csrf_token === "string") csrfToken = data.csrf_token;

  if (!response.ok) {
    if (response.status === 401 && data.error === "signed_out") {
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

export function loadSession(): Promise<SessionState> {
  return api<SessionState>("/api/session");
}

/** Signs in. The phone asks for a token session; the browser gets its cookie. */
export async function signIn(credentials: Omit<SignInRequest, "session">): Promise<SessionState> {
  const session = await api<SessionState>("/api/session", {
    method: "POST",
    body: { ...credentials, session: native ? "token" : "cookie" } satisfies SignInRequest,
  });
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

export async function signOut(): Promise<void> {
  await api("/api/session", { method: "DELETE" }).catch(() => undefined);
  if (native) {
    bearer = null;
    await tokens.clear();
  }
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

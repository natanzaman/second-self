import type { SessionState } from "../types";

// Every call the web app makes goes through here: same-origin JSON with the
// session cookie, and the CSRF token on anything that changes something.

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
let onSignedOut: (() => void) | null = null;

export function csrf(): string {
  return csrfToken;
}

export function whenSignedOut(handler: () => void) {
  onSignedOut = handler;
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") headers["X-CSRF-Token"] = csrfToken;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: "same-origin",
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new OfflineError();
  }

  // A proxy or the service worker answering in the server's place is not an answer.
  if (response.status >= 502 && response.status <= 504) throw new OfflineError();

  const data = await response.json().catch(() => ({}));
  if (data && typeof data.csrf_token === "string") csrfToken = data.csrf_token;

  if (!response.ok) {
    if (response.status === 401 && data.error === "signed_out") onSignedOut?.();
    throw new ApiError(response.status, data.error ?? "error", data.message ?? "Something went wrong.");
  }
  return data as T;
}

export async function loadSession(): Promise<SessionState> {
  return api<SessionState>("/api/session");
}

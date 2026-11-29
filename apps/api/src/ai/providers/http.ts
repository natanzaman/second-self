import { AiError, TransientError } from "../types";

// One JSON request to a hosted model's REST API, for the providers that need
// no SDK. Errors name the status only: a vendor's error message can quote the
// request, and the request is journal audio or text. Nothing is logged.

/** A request timeout, a rate limit and a server error are worth retrying; anything else is not. */
export function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export async function requestJson(vendor: string, url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new TransientError(`Could not reach ${vendor} (${errorName(error)})`);
  }

  // A timeout or a dropped connection can also strike while the body arrives.
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw new TransientError(`Lost the connection to ${vendor} (${errorName(error)})`);
  }
  if (isTransientStatus(response.status)) throw new TransientError(`${vendor} is unavailable right now (${response.status})`);
  if (!response.ok) throw new AiError(`${vendor} rejected the request (${response.status})`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AiError(`${vendor} returned something that is not a valid answer`);
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown error";
}

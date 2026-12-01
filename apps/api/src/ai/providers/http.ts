import { NotConfigured, TransientError, VendorRejected } from "../types";

// One JSON request to a hosted model's REST API, for the providers that need
// no SDK. Errors name the status only: a vendor's error message can quote the
// request, and the request is journal audio or text. Nothing is logged.
// Redirects are refused, so the key and the audio go only to the address given.

/** A request timeout, a rate limit and a server error are worth retrying; anything else is not. */
export function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** A refused key or an account out of credit: a setting to fix, like a missing key, not a fault of this recording. */
export function isKeyRefusal(status: number): boolean {
  return status === 401 || status === 402 || status === 403;
}

export interface RequestOptions {
  /** The setting that holds the key, named when the vendor refuses it. */
  keyName: string;
  /** The job's stop signal. */
  signal?: AbortSignal;
}

/** Thrown when the job's stop signal fires: the work is abandoned, and the job is retried later. */
export function stopped(vendor: string): TransientError {
  return new TransientError(`${vendor} stopped: the job was stopped`);
}

export async function requestJson(vendor: string, url: string, init: RequestInit, timeoutMs: number, options: RequestOptions): Promise<unknown> {
  if (options.signal?.aborted) throw stopped(vendor);
  const signal = options.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), options.signal]) : AbortSignal.timeout(timeoutMs);

  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: "error", signal });
  } catch (error) {
    if (options.signal?.aborted) throw stopped(vendor);
    throw new TransientError(`Could not reach ${vendor} (${errorName(error)})`);
  }

  // A timeout or a dropped connection can also strike while the body arrives.
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (options.signal?.aborted) throw stopped(vendor);
    throw new TransientError(`Lost the connection to ${vendor} (${errorName(error)})`);
  }
  if (isTransientStatus(response.status)) throw new TransientError(`${vendor} is unavailable right now (${response.status})`);
  if (isKeyRefusal(response.status)) throw new NotConfigured(`${vendor} refused the key or the account (${response.status}). Check ${options.keyName} and the account.`);
  if (!response.ok) throw new VendorRejected(`${vendor} rejected the request (${response.status})`, response.status);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new VendorRejected(`${vendor} returned something that is not a valid answer`, response.status);
  }
}

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown error";
}

/** A key from the environment, spaces trimmed; empty counts as unset. */
export function envKey(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

/**
 * The first of these settings that holds a key (spaces trimmed; empty or only
 * spaces counts as unset), with the name it was read from.
 */
export function envKeyFrom(...names: string[]): { name: string; key: string } | undefined {
  for (const name of names) {
    const key = envKey(name);
    if (key) return { name, key };
  }
  return undefined;
}

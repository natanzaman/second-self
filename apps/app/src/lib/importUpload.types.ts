import type { StartImportResponse } from "@second-self/shared";

/** Sends the zip. Rejects with StoppedError once `signal` is aborted. */
export type SendZip<F> = (target: StartImportResponse["direct_upload"], file: F, onProgress: (sentBytes: number) => void, signal: AbortSignal) => Promise<void>;

/** The upload was cancelled here; nothing went wrong. */
export class StoppedError extends Error {}

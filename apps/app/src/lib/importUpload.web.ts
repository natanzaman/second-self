import { ApiError, OfflineError } from "./api";
import { StoppedError, type SendZip } from "./importUpload.types";
import type { PickedFile } from "./pick.types";

export { StoppedError } from "./importUpload.types";

/** A connection can hang without ever failing: give up once nothing has moved for this long. */
const STALL_MS = 60_000;
/** Once it is all sent, the server may take a while to answer for a big file. */
const ANSWER_MS = 5 * 60_000;

export const zipSize = (file: PickedFile): number => file.blob?.size ?? 0;

// Like putBytes in outbox/device.web.ts, but it can be cancelled part-way: an export can be gigabytes.
export const sendZip: SendZip<PickedFile> = (target, file, onProgress, signal) =>
  new Promise((resolve, reject) => {
    const body = file.blob;
    if (!body) return reject(new Error("no file"));
    if (signal.aborted) return reject(new StoppedError());
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", target.url);
    Object.entries(target.headers).forEach(([name, value]) => xhr.setRequestHeader(name, value));

    let stalled: ReturnType<typeof setTimeout>;
    const waitFor = (ms: number) => {
      clearTimeout(stalled);
      stalled = setTimeout(() => xhr.abort(), ms);
    };
    const stop = () => xhr.abort();
    const over = () => {
      clearTimeout(stalled);
      signal.removeEventListener("abort", stop);
    };
    const lost = () => {
      over();
      reject(signal.aborted ? new StoppedError() : new OfflineError());
    };
    xhr.upload.onprogress = (event) => {
      waitFor(event.loaded >= body.size ? ANSWER_MS : STALL_MS);
      onProgress(event.loaded);
    };
    xhr.upload.onload = () => waitFor(ANSWER_MS);
    xhr.onload = () => {
      over();
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new ApiError(xhr.status, "upload", "The upload did not finish. Try again."));
    };
    xhr.onerror = lost;
    xhr.onabort = lost;
    signal.addEventListener("abort", stop);
    waitFor(STALL_MS);
    xhr.send(body);
  });

/** The browser reads the file where it is, so nothing was copied. */
export function dropPicked(_file: PickedFile): void {}

/** While an upload runs, closing or reloading the page asks first. Call what it returns when it ends. */
export function holdPage(): () => void {
  const ask = (event: BeforeUnloadEvent) => event.preventDefault();
  window.addEventListener("beforeunload", ask);
  return () => window.removeEventListener("beforeunload", ask);
}

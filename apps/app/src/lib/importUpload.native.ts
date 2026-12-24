import { File, Paths } from "expo-file-system";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { absoluteUrl, ApiError, OfflineError } from "./api";
import { StoppedError, type SendZip } from "./importUpload.types";
import type { PickedFile } from "./pick.types";

export { StoppedError } from "./importUpload.types";

export const zipSize = (file: PickedFile): number => (file.uri ? new File(file.uri).size : 0);

export const sendZip: SendZip<PickedFile> = async (target, file, onProgress, signal) => {
  if (!file.uri) throw new Error("no file");
  if (signal.aborted) throw new StoppedError();
  const zip = new File(file.uri);
  // The native upload keeps going if the app is put in the background part-way.
  const result = await zip
    .upload(absoluteUrl(target.url), {
      httpMethod: "PUT",
      headers: target.headers,
      sessionType: "background",
      signal,
      onProgress: ({ bytesSent }) => onProgress(bytesSent),
    })
    .catch(() => {
      if (signal.aborted) throw new StoppedError();
      if (!zip.exists) throw new Error("The zip can't be read any more. Choose it again.");
      throw new OfflineError();
    });
  if (result.status < 200 || result.status >= 300) throw new ApiError(result.status, "upload", "The upload did not finish. Try again.");
};

/** Removes the picker's own copy, which can be gigabytes. Only ever a file in the app's cache. */
export function dropPicked(file: PickedFile): void {
  if (!file.uri?.startsWith(Paths.cache.uri)) return;
  try {
    new File(file.uri).delete();
  } catch {
    // iOS empties the cache itself when it needs the room.
  }
}

const TAG = "import-upload";

/** While an upload runs, the phone does not lock itself. Call what it returns when it ends. */
export function holdPage(): () => void {
  void activateKeepAwakeAsync(TAG).catch(() => undefined);
  return () => void deactivateKeepAwake(TAG).catch(() => undefined);
}

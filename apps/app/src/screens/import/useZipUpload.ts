import type { ImportResponse, JournalImport, StartImportRequest, StartImportResponse } from "@second-self/shared";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, OfflineError } from "../../lib/api";
import { dropPicked, holdPage, sendZip, StoppedError, zipSize } from "../../lib/importUpload";
import type { PickedFile } from "../../lib/pick";

export interface ZipUpload {
  name: string;
  size: number;
  sent: number;
  /** sending -> arrived (the scan is being asked for). failed: send it again. unscanned: it arrived, but the scan could not be asked for. */
  phase: "sending" | "arrived" | "failed" | "unscanned";
  problem: string | null;
}

interface Job {
  file: PickedFile;
  size: number;
  stop: AbortController;
  id: number | null;
  phase: ZipUpload["phase"];
}

/** An upload that was given up: the server drops it. One it cannot be told about, it clears by itself. */
const forget = (id: number | null) => void (id !== null && api(`/api/imports/${id}`, { method: "DELETE" }).catch(() => undefined));

const why = (error: unknown) => {
  if (error instanceof OfflineError) return "The connection was lost, so the zip did not arrive.";
  return error instanceof Error && error.message ? error.message : "The upload did not finish.";
};

/** Asks for the scan. A request whose answer was lost may have started it all the same. */
async function scan(id: number): Promise<JournalImport> {
  try {
    return (await api<ImportResponse>(`/api/imports/${id}/scan`, { method: "POST" })).import;
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const now = await api<ImportResponse>(`/api/imports/${id}`).catch(() => null);
    if (now && now.import.status !== "uploading") return now.import;
    throw error;
  }
}

/** Sends a zip and asks for its scan. It lives with the page: leaving gives the upload up. */
export function useZipUpload(onScanning: (one: JournalImport) => void) {
  const [upload, setUpload] = useState<ZipUpload | null>(null);
  const current = useRef<Job | null>(null);
  const arrived = useRef(onScanning);
  arrived.current = onScanning;

  // Closes over nothing but refs, so it runs once, on leaving.
  useEffect(
    () => () => {
      const job = current.current;
      current.current = null;
      if (!job || job.phase === "arrived") return;
      job.stop.abort();
      if (job.phase === "unscanned") forget(job.id);
      dropPicked(job.file);
    },
    [],
  );

  function show(job: Job, part: Partial<ZipUpload>) {
    if (current.current !== job) return;
    if (part.phase) job.phase = part.phase;
    setUpload((now) => ({ name: job.file.name, size: job.size, sent: 0, phase: job.phase, problem: null, ...now, ...part }));
  }

  async function lookInside(job: Job) {
    show(job, { phase: "arrived", problem: null });
    try {
      const one = await scan(job.id!);
      if (current.current !== job) return;
      current.current = null;
      setUpload(null);
      arrived.current(one);
    } catch (error) {
      show(job, { phase: "unscanned", problem: error instanceof OfflineError ? "The zip has arrived, but the connection was lost before it could be looked through." : why(error) });
    }
  }

  async function send(file: PickedFile) {
    const job: Job = { file, size: 0, stop: new AbortController(), id: null, phase: "sending" };
    current.current = job;
    const release = holdPage();
    try {
      job.size = zipSize(file);
      show(job, { phase: "sending", size: job.size, sent: 0, problem: null });
      if (job.size === 0) throw new Error("That zip is empty, or can't be read.");
      const started = await api<StartImportResponse>("/api/imports", { method: "POST", body: { filename: file.name, byte_size: job.size } satisfies StartImportRequest });
      job.id = started.import.id;
      if (job.stop.signal.aborted) throw new StoppedError();
      let drawn = 0;
      await sendZip(
        started.direct_upload,
        file,
        (sent) => {
          // A fast connection reports many times a second; a big file's bar has no use for that.
          if (sent < job.size && Date.now() - drawn < 200) return;
          drawn = Date.now();
          show(job, { sent: Math.min(sent, job.size) });
        },
        job.stop.signal,
      );
      if (job.stop.signal.aborted) throw new StoppedError();
    } catch (error) {
      forget(job.id);
      job.id = null;
      if (!(error instanceof StoppedError)) show(job, { phase: "failed", problem: why(error) });
      return;
    } finally {
      release();
    }
    dropPicked(file);
    await lookInside(job);
  }

  return {
    upload,
    begin(file: PickedFile) {
      if (!current.current) void send(file);
    },
    /** Sends it again, or asks for the scan again when it had arrived. */
    again() {
      const job = current.current;
      if (job?.phase === "failed") void send(job.file);
      if (job?.phase === "unscanned") void lookInside(job);
    },
    cancel() {
      const job = current.current;
      if (!job || job.phase === "arrived") return;
      current.current = null;
      setUpload(null);
      job.stop.abort();
      if (job.phase === "unscanned") forget(job.id);
      dropPicked(job.file);
    },
  };
}

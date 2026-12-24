import { today } from "./dates";
import { finishRecording, markRecording, newId, put, remove, type OutboxItem } from "./outbox";
import { appendChunk, recordingLock } from "./outbox/device.web";
import { PermissionDenied, type Recording, type RecordingOptions } from "./recorder.types";

export { PermissionDenied, type Recording, type RecordingOptions } from "./recorder.types";

// Live recording in the browser, for voice and video. The recording is written
// to the outbox every few seconds while it runs, the screen is kept awake where
// the browser allows it, and the audio level is exposed for the trace on the
// capture screen. A long session belongs on the phone: a browser may still stop
// recording when its tab loses focus.

const SLICE_MS = 4000;

const AUDIO_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];
const VIDEO_TYPES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/mp4", "video/webm"];

const EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "video/webm": "webm",
  "video/mp4": "mp4",
};

export function canRecord(): boolean {
  return typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

export async function startRecording(options: RecordingOptions): Promise<Recording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: options.video ? { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } : false,
    });
  } catch (error) {
    const denied = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
    if (denied) throw new PermissionDenied(options.video ? "camera" : "microphone");
    throw error;
  }

  const candidates = options.video ? VIDEO_TYPES : AUDIO_TYPES;
  const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type));
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const mime = (recorder.mimeType || mimeType || (options.video ? "video/webm" : "audio/webm")).split(";")[0];

  const id = newId();
  const startedAt = Date.now();
  const item: OutboxItem = {
    id,
    createdAt: new Date(startedAt).toISOString(),
    state: "recording",
    entryId: options.entryId,
    kind: options.video ? "video" : "voice",
    origin: "live",
    occurredOn: options.occurredOn ?? today(),
    occurredAt: new Date(startedAt).toISOString(),
    inputs: [{ kind: options.video ? "video" : "audio", mime, name: `recording-${id.slice(0, 8)}.${EXTENSIONS[mime] ?? "webm"}` }],
  };
  // Held before the item can be seen, so another tab never takes it for one
  // that was cut off. The browser lets go of it if this tab dies.
  const releaseLock = await holdLock(recordingLock(id));
  try {
    await put(item);
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    releaseLock();
    throw error;
  }
  markRecording(id, true);

  // Each slice goes to disk in order as it arrives. When one cannot be kept (a
  // full disk) the recording stops there: anything after the gap would not play.
  let seq = 0;
  let lost = false;
  let writes: Promise<unknown> = Promise.resolve();
  recorder.addEventListener("dataavailable", (event) => {
    if (event.data.size === 0) return;
    const index = seq++;
    writes = writes
      .then(() => (lost ? undefined : appendChunk(id, 0, index, event.data)))
      .catch(() => {
        lost = true;
        if (recorder.state !== "inactive") recorder.stop();
      });
  });

  const meter = createMeter(stream);
  const releaseWakeLock = keepAwake();
  recorder.start(SLICE_MS);

  let finished: Promise<void> | null = null;
  const finish = () =>
    (finished ??= new Promise<void>((resolve) => {
      if (recorder.state === "inactive") return resolve();
      recorder.addEventListener("stop", () => resolve(), { once: true });
      recorder.stop();
    }).then(async () => {
      await writes;
      stream.getTracks().forEach((track) => track.stop());
      meter.close();
      releaseWakeLock();
    }));

  const save = async () => {
    await finish();
    try {
      await finishRecording(id, {
        inputs: [{ ...item.inputs[0], durationMs: Date.now() - startedAt }],
        ...(lost && { state: "failed", error: "This device couldn't store any more, so the recording stopped early. What it kept is still here." }),
      });
    } finally {
      releaseLock();
    }
  };

  // The browser can end a recording on its own, for instance when the
  // microphone is unplugged. What was captured is saved all the same.
  let stopping = false;
  const interrupted = new Promise<void>((resolve) => {
    recorder.addEventListener("stop", () => {
      // If the item cannot be updated it is still listed, and sent later as one cut off.
      if (!stopping) void save().catch(() => undefined).then(resolve);
    });
  });

  return {
    id,
    stream,
    startedAt,
    level: meter.level,
    interrupted,
    async stop() {
      stopping = true;
      await save();
    },
    async discard() {
      stopping = true;
      await finish();
      // Gone from the outbox first: unmarked while still listed, it would be sent.
      try {
        await remove(id);
      } finally {
        markRecording(id, false);
        releaseLock();
      }
    },
  };
}

/** Holds a Web Lock until the returned function is called. Does nothing where the browser has none. */
function holdLock(name: string): Promise<() => void> {
  return new Promise((held) => {
    if (!navigator.locks) return held(() => undefined);
    navigator.locks
      .request(name, () => new Promise<void>((release) => held(release)))
      .catch(() => held(() => undefined));
  });
}

function createMeter(stream: MediaStream): { level(): number; close(): void } {
  try {
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    return {
      level() {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
        return Math.min(1, Math.sqrt(sum / samples.length) * 3.2);
      },
      close: () => void context.close().catch(() => undefined),
    };
  } catch {
    return { level: () => 0, close: () => undefined };
  }
}

// Ask the browser to keep the screen on while recording, and ask again whenever
// the app comes back to the foreground (the lock is dropped when it is hidden).
function keepAwake(): () => void {
  if (!("wakeLock" in navigator)) return () => undefined;
  let lock: WakeLockSentinel | null = null;
  let released = false;

  const acquire = () => {
    if (released || document.visibilityState !== "visible") return;
    navigator.wakeLock
      .request("screen")
      .then((sentinel) => {
        if (released) void sentinel.release();
        else lock = sentinel;
      })
      .catch(() => undefined);
  };
  acquire();
  document.addEventListener("visibilitychange", acquire);

  return () => {
    released = true;
    document.removeEventListener("visibilitychange", acquire);
    void lock?.release().catch(() => undefined);
  };
}

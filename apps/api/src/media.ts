import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TransientError } from "./ai/types";

// The little media work the pipeline needs, done with ffmpeg: pull the audio
// track out of a video, cut long recordings into pieces a speech model accepts,
// and size photos for a vision model. Originals are never touched.

export class MediaError extends Error {}

export const CHUNK_SECONDS = 600;

/** How long each tool may take. Hours of recording convert in minutes, so past this it is hung. */
export const mediaLimits = { ffmpegMs: 30 * 60_000, ffprobeMs: 60_000 };

function run(command: string, args: string[], timeout: number, signal?: AbortSignal): Promise<{ ok: boolean; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    // A hung process may ignore a polite stop.
    execFile(command, args, { maxBuffer: 16 * 1024 * 1024, timeout, killSignal: "SIGKILL", signal }, (error, stdout, stderr) => {
      resolve({ ok: !error, output: `${stdout}${stderr}`, timedOut: error?.killed === true && error.code == null });
    });
  });
}

async function ffmpeg(args: string[], failure: string, signal?: AbortSignal, timeoutMs = mediaLimits.ffmpegMs): Promise<void> {
  const result = await run("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args], timeoutMs, signal);
  if (signal?.aborted) throw new TransientError("Preparing the file stopped: the job was stopped");
  if (result.timedOut) throw new MediaError(`${failure}. It took too long to convert`);
  if (!result.ok) {
    const last = result.output.trim().split("\n").pop()?.trim() ?? "";
    throw new MediaError(`${failure}. ${last}`.trim());
  }
}

async function withTempDir<T>(name: string, work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), `second-self-${name}-`));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function durationMs(file: string): Promise<number | null> {
  const result = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file], mediaLimits.ffprobeMs);
  if (!result.ok) return null;
  const seconds = Number.parseFloat(result.output.trim());
  return seconds > 0 ? Math.round(seconds * 1000) : null;
}

export interface SpeechChunk {
  path: string;
  offset_ms: number;
}

/** Mono 16 kHz speech-quality MP3s, each at most `chunkSeconds` long, cleaned up afterwards. */
export function withSpeechChunks<T>(file: string, chunkSeconds: number, work: (chunks: SpeechChunk[]) => Promise<T>, signal?: AbortSignal): Promise<T> {
  return withTempDir("audio", async (dir) => {
    const failure = "This recording has no audio that could be read";
    await ffmpeg(
      ["-i", file, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "40k", "-f", "segment", "-segment_time", String(chunkSeconds), "-reset_timestamps", "1", path.join(dir, "part-%04d.mp3")],
      failure,
      signal,
    );
    const parts = (await readdir(dir)).filter((name) => name.startsWith("part-")).sort();
    if (parts.length === 0) throw new MediaError(failure);

    const chunks: SpeechChunk[] = [];
    let offset = 0;
    for (const part of parts) {
      const full = path.join(dir, part);
      chunks.push({ path: full, offset_ms: offset });
      offset += (await durationMs(full)) ?? chunkSeconds * 1000;
    }
    return work(chunks);
  });
}

/** A mono AAC copy of the audio, seekable and playable everywhere. */
export function withAudioTrack<T>(file: string, work: (audio: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
  return withTempDir("track", async (dir) => {
    const target = path.join(dir, "audio.m4a");
    await ffmpeg(["-i", file, "-vn", "-ac", "1", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", target], "This recording has no audio track", signal);
    return work(target);
  });
}

/** A JPEG no larger than `maxSide` on its longest edge, for the vision model. Past `timeoutMs`, when given, the conversion is stopped and fails. */
export function withModelImage<T>(file: string, work: (jpeg: string) => Promise<T>, signal?: AbortSignal, maxSide = 2200, timeoutMs?: number): Promise<T> {
  return withTempDir("image", async (dir) => {
    const target = path.join(dir, "page.jpg");
    const scale = `scale='if(gt(iw,ih),min(${maxSide},iw),-2)':'if(gt(iw,ih),-2,min(${maxSide},ih))'`;
    await ffmpeg(["-i", file, "-frames:v", "1", "-vf", scale, "-q:v", "3", target], "This image could not be read", signal, timeoutMs);
    return work(target);
  });
}

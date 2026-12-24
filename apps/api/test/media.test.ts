import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { TransientError } from "../src/ai";
import { MediaError, mediaLimits, withAudioTrack } from "../src/media";

// An ffmpeg that hangs, in place of the real one.

const saved = { path: process.env.PATH, limits: { ...mediaLimits } };
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "second-self-hang-"));
  await writeFile(path.join(dir, "ffmpeg"), "#!/bin/sh\nexec sleep 20\n");
  await chmod(path.join(dir, "ffmpeg"), 0o755);
  process.env.PATH = `${dir}:${saved.path}`;
});
afterEach(async () => {
  process.env.PATH = saved.path;
  Object.assign(mediaLimits, saved.limits);
  await rm(dir, { recursive: true, force: true });
});

test("a hung ffmpeg is stopped at its time limit, as a failure of that input", async () => {
  mediaLimits.ffmpegMs = 200;
  const error = await withAudioTrack("in.webm", async () => "made").catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(MediaError);
  expect((error as Error).message).toContain("took too long");
});

test("the job's stop signal stops ffmpeg, and the job can be tried again", async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  await expect(withAudioTrack("in.webm", async () => "made", stop.signal)).rejects.toThrow(TransientError);
});

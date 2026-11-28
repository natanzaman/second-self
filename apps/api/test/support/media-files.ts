import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { apiRoot } from "../../src/config";

// Real media made on the spot with ffmpeg, so the media code path is exercised.

const DIR = path.join(apiRoot(), "tmp/test-media");

function make(name: string, args: (file: string) => string[]): string {
  mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, name);
  if (!existsSync(file)) execFileSync("ffmpeg", ["-v", "error", "-y", ...args(file)]);
  return file;
}

export const mediaFiles = {
  tone(seconds = 2): string {
    return make(`tone-${seconds}.m4a`, (file) => ["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:a", "aac", file]);
  },
  video(seconds = 2): string {
    return make(`clip-${seconds}.mp4`, (file) => [
      "-f", "lavfi", "-i", `testsrc=size=160x120:rate=10:duration=${seconds}`,
      "-f", "lavfi", "-i", `sine=frequency=330:duration=${seconds}`,
      "-c:v", "mpeg4", "-c:a", "aac", "-shortest", file,
    ]);
  },
  silentVideo(): string {
    return make("silent.mp4", (file) => ["-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=1", "-c:v", "mpeg4", file]);
  },
  page(): string {
    return make("page.png", (file) => ["-f", "lavfi", "-i", "color=c=white:s=3000x2000", "-frames:v", "1", file]);
  },
};

import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { speechProvider } from "../ai";
import { apiRoot } from "../config";
import { closeDb } from "../db";
import { compareSpeech, inputAudio, normalizeRules, type Candidate } from "../pipeline/speech-compare";

// Runs one recording through several speech services and writes a report of
// how they did, side by side. No entry is changed.
//
//   npm run speech:compare -- --file walk.m4a
//   npm run speech:compare -- --file walk.m4a --providers assemblyai,deepgram --reference walk-corrected.txt
//   npm run speech:compare -- --input 42
//
// --providers takes names (assemblyai, deepgram, openai), each optionally with
// a model ("deepgram:nova-3"). A service without its key is reported as not
// configured. --file needs no database; --input reads a stored recording.
// Reports go to apps/api/tmp/speech-compare (ignored by git), or --out.

const { values } = parseArgs({
  options: {
    file: { type: "string" },
    input: { type: "string" },
    providers: { type: "string", default: "assemblyai,deepgram,openai" },
    reference: { type: "string" },
    out: { type: "string" },
  },
});

// npm runs workspace scripts from apps/api; paths are meant from where the command was typed.
const here = process.env.INIT_CWD || process.cwd();
const resolve = (file: string) => path.resolve(here, file);

if (!values.file === !values.input) {
  console.error("Give one of --file <audio file> or --input <input id>.");
  process.exit(1);
}

const providers: Candidate[] = values.providers
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean)
  .map((name) => {
    try {
      return { name, speech: speechProvider(name) };
    } catch (error) {
      return { name, error: (error as Error).message };
    }
  });

const options = {
  providers,
  reference: values.reference ? readFileSync(resolve(values.reference), "utf8") : undefined,
  rules: normalizeRules(),
  outDir: values.out ? resolve(values.out) : path.join(apiRoot(), "tmp/speech-compare"),
};

try {
  const { json, text, report } = values.file
    ? await compareSpeech({ ...options, file: resolve(values.file) })
    : await inputAudio(Number(values.input), (file, label) => compareSpeech({ ...options, file, label }));

  for (const provider of report.providers) {
    const detail = provider.ok
      ? `${provider.word_count} words, ${provider.flagged!.length} flagged, ${((provider.elapsed_ms ?? 0) / 1000).toFixed(1)} s${provider.wer ? `, word error rate ${(provider.wer.rate * 100).toFixed(1)}%` : ""}`
      : provider.error;
    console.log(`${provider.name}: ${detail}`);
  }
  console.log(`\n${text}\n${json}`);
} finally {
  if (values.input) await closeDb();
}

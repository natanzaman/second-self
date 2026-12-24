import { LLM_PASSES, type AiCapability, type LlmPass, type ModelChoice } from "@second-self/shared";
import { config } from "../config";
import { AssemblyAiProvider, assemblyAiKey } from "./providers/assemblyai";
import { ClaudeProvider, claudeKey } from "./providers/claude";
import { DeepgramProvider, deepgramKey } from "./providers/deepgram";
import { GeminiProvider, geminiKey, geminiModelName } from "./providers/gemini";
import { OpenAiProvider, openAiKey } from "./providers/openai";
import { metered } from "./metering";
import { cost } from "./prices";
import { NotConfigured, type Adapters, type Llm, type SpeechToText } from "./types";

// The one internal interface to hosted models. The pipeline asks for a
// capability; which provider and model answers is configuration, so a model can
// be swapped per pass without touching the pipeline.
//
//   ai.for("speech_to_text").transcribe(path)
//   ai.for("vision").readHandwriting(path, { instructions })
//   ai.for("llm", { use: "extract" }).json({ instructions, input, schema })
//   ai.for("embedding").embed(texts, { purpose: "document" | "query" })
//
// Configure with AI_SPEECH_TO_TEXT, AI_VISION, AI_LLM and AI_EMBEDDING, each as
// "provider:model" (for example "claude:claude-opus-5-5" or "openai:whisper-1"),
// or "none". With none set, defaults follow from whichever API keys are present.
// Each key is read from its SECOND_SELF_ name first (SECOND_SELF_OPENAI_API_KEY,
// SECOND_SELF_ANTHROPIC_API_KEY, SECOND_SELF_GEMINI_API_KEY,
// SECOND_SELF_ASSEMBLYAI_API_KEY, SECOND_SELF_DEEPGRAM_API_KEY), then from the
// generic name without the prefix; an empty app-specific value counts as unset.
// Speech goes to AssemblyAI when SECOND_SELF_ASSEMBLYAI_API_KEY is set, else to
// Deepgram when SECOND_SELF_DEEPGRAM_API_KEY is set, else to OpenAI whisper-1.
//
// Each pass that uses a language model may have its own: AI_LLM_SEGMENT,
// AI_LLM_EXTRACT, AI_LLM_RESOLVE, AI_LLM_SUMMARY (connect's summary sheets) and
// AI_LLM_PROPOSE, each "provider:model" or "none". Unset, the pass uses AI_LLM
// exactly as before, defaults included. A pass names itself with `{ use }` both
// in `for` and in `available`, so "is there a language model?" is always asked
// about the pass that wants one.

export * from "./types";

type Overrides = { [K in AiCapability]?: Adapters[K] | null } & {
  /** One pass's own language model, in a test; null means that pass has none. */
  llm_by_pass?: Partial<Record<LlmPass, Llm | null>>;
};

/** Which pass is asking. Only the language model is chosen per pass. */
export interface Use {
  use?: LlmPass;
}

const ENV_KEYS: Record<AiCapability, string> = {
  speech_to_text: "AI_SPEECH_TO_TEXT",
  vision: "AI_VISION",
  llm: "AI_LLM",
  embedding: "AI_EMBEDDING",
};

const PASS_ENV_KEYS: Record<LlmPass, string> = {
  segment: "AI_LLM_SEGMENT",
  extract: "AI_LLM_EXTRACT",
  resolve: "AI_LLM_RESOLVE",
  summary: "AI_LLM_SUMMARY",
  propose: "AI_LLM_PROPOSE",
};

const WHAT: Record<AiCapability, string> = {
  speech_to_text: "speech-to-text",
  vision: "handwriting",
  llm: "language",
  embedding: "embedding",
};

const PASS_WHAT: Record<LlmPass, string> = {
  segment: "splitting into moments",
  extract: "finding people and plans",
  resolve: "matching names",
  summary: "summary sheets",
  propose: "marking things done from what you wrote",
};

let overrides: Overrides = {};

function parse(explicit: string): [string, string] {
  const [provider = "", ...model] = explicit.split(":");
  // A Gemini model's name carries its vector size, so connect and search compare like with like.
  return [provider, provider === "gemini" ? geminiModelName(model.join(":")) : model.join(":")];
}

/** What the environment chooses: the pass's own setting first, then the capability's, then the keys' defaults. */
function setting(capability: AiCapability, use?: LlmPass): [string, string] | null {
  if (capability === "llm" && use) {
    const own = process.env[PASS_ENV_KEYS[use]];
    if (own === "none") return null;
    if (own) return parse(own);
  }
  const explicit = process.env[ENV_KEYS[capability]];
  if (explicit === "none") return null;
  if (explicit) {
    const [provider, model] = parse(explicit);
    // "assemblyai" or "deepgram:" alone means that service's default model.
    if (capability === "speech_to_text" && !model) return [provider, DEFAULT_SPEECH_MODELS[provider as keyof typeof DEFAULT_SPEECH_MODELS] ?? ""];
    return [provider, model];
  }
  return defaultFor(capability);
}

/**
 * What a test swapped in: undefined when nothing was, so the environment
 * decides. A pass's own fake comes first, then the fake for the whole
 * capability; either wins over every setting in the environment.
 */
function overridden<K extends AiCapability>(capability: K, use?: LlmPass): Adapters[K] | null | undefined {
  const byPass = overrides.llm_by_pass;
  if (capability === "llm" && use && byPass && use in byPass) return (byPass[use] ?? null) as Adapters[K] | null;
  if (capability in overrides) return (overrides[capability] ?? null) as Adapters[K] | null;
  return undefined;
}

function choice(capability: AiCapability, use?: LlmPass): ModelChoice | null {
  const adapter = overridden(capability, use);
  if (adapter !== undefined) return adapter ? { provider: adapter.provider, model: adapter.model } : null;
  const chosen = setting(capability, use);
  return chosen ? { provider: chosen[0], model: chosen[1] } : null;
}

function defaultFor(capability: AiCapability): [string, string] | null {
  if (config().env === "test") return null;

  const claude = !!claudeKey();
  const openai = !!openAiKey();
  const gemini = !!geminiKey();
  switch (capability) {
    case "speech_to_text":
      if (assemblyAiKey()) return ["assemblyai", DEFAULT_SPEECH_MODELS.assemblyai];
      if (deepgramKey()) return ["deepgram", DEFAULT_SPEECH_MODELS.deepgram];
      return openai ? ["openai", DEFAULT_SPEECH_MODELS.openai] : null;
    case "embedding":
      if (gemini) return ["gemini", geminiModelName("gemini-embedding-2")];
      return openai ? ["openai", "text-embedding-3-small"] : null;
    case "vision":
    case "llm":
      if (claude) return ["claude", "claude-opus-5-5"];
      return openai ? ["openai", "gpt-5.5"] : null;
  }
}

function build<K extends AiCapability>(capability: K, provider: string, model: string): Adapters[K] {
  if (provider === "openai") return new OpenAiProvider(model) as Adapters[K];
  if (provider === "claude") {
    if (capability === "speech_to_text" || capability === "embedding") {
      throw new NotConfigured(`Claude has no ${WHAT[capability]} endpoint. Set ${ENV_KEYS[capability]} to another provider.`);
    }
    return new ClaudeProvider(model) as unknown as Adapters[K];
  }
  if (provider === "assemblyai" || provider === "deepgram") {
    const name = provider === "assemblyai" ? "AssemblyAI" : "Deepgram";
    if (capability !== "speech_to_text") throw new NotConfigured(`${name} is used only for speech-to-text here. Set ${ENV_KEYS[capability]} to another provider.`);
    return (provider === "assemblyai" ? new AssemblyAiProvider(model) : new DeepgramProvider(model)) as unknown as Adapters[K];
  }
  if (provider === "gemini") {
    if (capability !== "embedding") throw new NotConfigured(`Gemini is used only for embeddings here. Set ${ENV_KEYS[capability]} to another provider.`);
    return new GeminiProvider(model) as unknown as Adapters[K];
  }
  throw new NotConfigured(`Unknown AI provider "${provider}"`);
}

/** Each speech provider's model when none is named: the vendor's recommendation for recorded audio. */
export const DEFAULT_SPEECH_MODELS = { assemblyai: "assemblyai-stt-3-7", deepgram: "nova-3", openai: "whisper-1" } as const;

/**
 * One speech provider by name ("deepgram", or "deepgram:nova-3" to name the
 * model), whatever AI_SPEECH_TO_TEXT says: for comparing them side by side.
 */
export function speechProvider(name: string): SpeechToText {
  const [provider = "", ...rest] = name.trim().split(":");
  const model = rest.join(":") || DEFAULT_SPEECH_MODELS[provider as keyof typeof DEFAULT_SPEECH_MODELS];
  if (!model) throw new NotConfigured(`Unknown speech provider "${provider}"`);
  return build("speech_to_text", provider, model);
}

export const ai = {
  /** The adapter for a capability. A pass that uses the language model says which pass it is with `use`. */
  for<K extends AiCapability>(capability: K, options: Use = {}): Adapters[K] {
    // Metered: inside a pipeline run each paid call is checked against the budget and its cost counted.
    const adapter = overridden(capability, options.use);
    if (adapter !== undefined) {
      if (!adapter) throw new NotConfigured(notConfigured(capability, options.use));
      return metered(adapter);
    }
    const chosen = setting(capability, options.use);
    if (!chosen) throw new NotConfigured(notConfigured(capability, options.use));
    return metered(build(capability, chosen[0], chosen[1]));
  },

  available(capability: AiCapability, options: Use = {}): boolean {
    return choice(capability, options.use) !== null;
  },

  /** Which provider and model would answer, as configured, or null when none would. */
  choice(capability: AiCapability, options: Use = {}): ModelChoice | null {
    return choice(capability, options.use);
  },

  /** What the settings screen shows: which model answers for each capability ("llm" is the main language model). */
  configuration(): Record<AiCapability, ModelChoice | null> {
    return { speech_to_text: choice("speech_to_text"), vision: choice("vision"), llm: choice("llm"), embedding: choice("embedding") };
  },

  /** Only the passes whose language model differs from the main one: their own, or null for none. */
  llmByPass(): Partial<Record<LlmPass, ModelChoice | null>> {
    const main = choice("llm");
    const differing: Partial<Record<LlmPass, ModelChoice | null>> = {};
    for (const use of LLM_PASSES) {
      const own = choice("llm", use);
      if (own?.provider !== main?.provider || own?.model !== main?.model) differing[use] = own;
    }
    return differing;
  },

  cost,

  /** Tests (and benchmarks) swap in their own adapters for the length of a call. */
  async with<T>(adapters: Overrides, work: () => Promise<T>): Promise<T> {
    const previous = overrides;
    overrides = merge(overrides, adapters);
    try {
      return await work();
    } finally {
      overrides = previous;
    }
  },

  /** Swaps adapters until `reset` is called. */
  override(adapters: Overrides): void {
    overrides = merge(overrides, adapters);
  },

  reset(): void {
    overrides = {};
  },
};

/** A pass's own fakes add to those already in place rather than replacing them all. */
function merge(current: Overrides, adapters: Overrides): Overrides {
  const merged: Overrides = { ...current, ...adapters };
  if (current.llm_by_pass || adapters.llm_by_pass) merged.llm_by_pass = { ...current.llm_by_pass, ...adapters.llm_by_pass };
  return merged;
}

function notConfigured(capability: AiCapability, use?: LlmPass): string {
  if (capability === "llm" && use) {
    if (process.env[PASS_ENV_KEYS[use]] === "none") return `No language model is configured for ${PASS_WHAT[use]}: ${PASS_ENV_KEYS[use]} is none.`;
    return `No language model is configured for ${PASS_WHAT[use]}. Set ${PASS_ENV_KEYS[use]} or AI_LLM, or add an API key.`;
  }
  return `No ${WHAT[capability]} model is configured. Set ${ENV_KEYS[capability]} or add an API key.`;
}

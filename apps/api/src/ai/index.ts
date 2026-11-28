import type { AiCapability, ModelChoice } from "@second-self/shared";
import { config } from "../config";
import { ClaudeProvider } from "./providers/claude";
import { GeminiProvider, geminiModelName } from "./providers/gemini";
import { OpenAiProvider } from "./providers/openai";
import { cost } from "./prices";
import { NotConfigured, type Adapters } from "./types";

// The one internal interface to hosted models. The pipeline asks for a
// capability; which provider and model answers is configuration, so a model can
// be swapped per pass without touching the pipeline.
//
//   ai.for("speech_to_text").transcribe(path)
//   ai.for("vision").readHandwriting(path, { instructions })
//   ai.for("llm").json({ instructions, input, schema })
//   ai.for("embedding").embed(texts, { purpose: "document" | "query" })
//
// Configure with AI_SPEECH_TO_TEXT, AI_VISION, AI_LLM and AI_EMBEDDING, each as
// "provider:model" (for example "claude:claude-opus-5-5" or "openai:whisper-1"),
// or "none". With none set, defaults follow from whichever API keys are present.

export * from "./types";

type Overrides = { [K in AiCapability]?: Adapters[K] | null };

const ENV_KEYS: Record<AiCapability, string> = {
  speech_to_text: "AI_SPEECH_TO_TEXT",
  vision: "AI_VISION",
  llm: "AI_LLM",
  embedding: "AI_EMBEDDING",
};

const WHAT: Record<AiCapability, string> = {
  speech_to_text: "speech-to-text",
  vision: "handwriting",
  llm: "language",
  embedding: "embedding",
};

let overrides: Overrides = {};

function setting(capability: AiCapability): [string, string] | null {
  const explicit = process.env[ENV_KEYS[capability]];
  if (explicit === "none") return null;
  if (explicit) {
    const [provider = "", ...model] = explicit.split(":");
    // A Gemini model's name carries its vector size, so connect and search compare like with like.
    return [provider, provider === "gemini" ? geminiModelName(model.join(":")) : model.join(":")];
  }
  return defaultFor(capability);
}

function defaultFor(capability: AiCapability): [string, string] | null {
  if (config().env === "test") return null;

  const claude = !!process.env.ANTHROPIC_API_KEY;
  const openai = !!process.env.OPENAI_API_KEY;
  const gemini = !!process.env.GEMINI_API_KEY;
  switch (capability) {
    case "speech_to_text":
      return openai ? ["openai", "whisper-1"] : null;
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
  if (provider === "gemini") {
    if (capability !== "embedding") throw new NotConfigured(`Gemini is used only for embeddings here. Set ${ENV_KEYS[capability]} to another provider.`);
    return new GeminiProvider(model) as unknown as Adapters[K];
  }
  throw new NotConfigured(`Unknown AI provider "${provider}"`);
}

export const ai = {
  for<K extends AiCapability>(capability: K): Adapters[K] {
    if (capability in overrides) {
      const adapter = overrides[capability];
      if (!adapter) throw new NotConfigured(notConfigured(capability));
      return adapter as Adapters[K];
    }
    const chosen = setting(capability);
    if (!chosen) throw new NotConfigured(notConfigured(capability));
    return build(capability, chosen[0], chosen[1]);
  },

  available(capability: AiCapability): boolean {
    return capability in overrides ? !!overrides[capability] : setting(capability) !== null;
  },

  /** What the settings screen shows: which model answers for each capability. */
  configuration(): Record<AiCapability, ModelChoice | null> {
    const one = (capability: AiCapability): ModelChoice | null => {
      if (capability in overrides) {
        const adapter = overrides[capability];
        return adapter ? { provider: adapter.provider, model: adapter.model } : null;
      }
      const chosen = setting(capability);
      return chosen ? { provider: chosen[0], model: chosen[1] } : null;
    };
    return { speech_to_text: one("speech_to_text"), vision: one("vision"), llm: one("llm"), embedding: one("embedding") };
  },

  cost,

  /** Tests (and benchmarks) swap in their own adapters for the length of a call. */
  async with<T>(adapters: Overrides, work: () => Promise<T>): Promise<T> {
    const previous = overrides;
    overrides = { ...overrides, ...adapters };
    try {
      return await work();
    } finally {
      overrides = previous;
    }
  },

  /** Swaps adapters until `reset` is called. */
  override(adapters: Overrides): void {
    overrides = { ...overrides, ...adapters };
  },

  reset(): void {
    overrides = {};
  },
};

function notConfigured(capability: AiCapability): string {
  return `No ${WHAT[capability]} model is configured. Set ${ENV_KEYS[capability]} or add an API key.`;
}

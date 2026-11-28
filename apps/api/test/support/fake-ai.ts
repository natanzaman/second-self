import { TransientError, type Completion, type Embeddings, type Reading, type SpeechSegment, type Transcription } from "../../src/ai";

// Deterministic stand-ins for hosted models.

export class FakeSpeech {
  readonly provider = "fake";
  readonly model = "fake-speech";
  calls = 0;

  constructor(private segments: SpeechSegment[]) {}

  async transcribe(): Promise<Transcription> {
    this.calls += 1;
    return {
      text: this.segments.map((segment) => segment.text).join(" "),
      segments: structuredClone(this.segments),
      language: "en",
      duration_ms: 4000,
      provider: this.provider,
      model: this.model,
      usage: { audio_seconds: 4.0 },
      cost_usd: 0.0004,
      raw: { ok: true },
    };
  }
}

export class FakeVision {
  readonly provider = "fake";
  readonly model = "fake-vision";

  constructor(
    private text: string,
    private uncertain: { text: string; reason: string }[] = [],
  ) {}

  async readHandwriting(): Promise<Reading> {
    return { text: this.text, uncertain: this.uncertain, provider: this.provider, model: this.model, usage: { input_tokens: 10, output_tokens: 5 }, cost_usd: 0.001 };
  }
}

export class FakeLlm {
  readonly provider = "fake";
  readonly model = "fake-llm";
  inputs: string[] = [];

  constructor(private responder: (input: string) => Record<string, unknown>) {}

  async json(request: { input: string }): Promise<Completion> {
    this.inputs.push(request.input);
    return { data: this.responder(request.input), provider: this.provider, model: this.model, usage: { input_tokens: 20, output_tokens: 8 }, cost_usd: 0.002 };
  }
}

/** Embeds text as a tiny bag-of-letters vector: stable and good enough to rank. */
export class FakeEmbedding {
  readonly provider = "fake";
  readonly model = "fake-embedding";
  purposes: (string | undefined)[] = [];

  /** The cosine distance beyond which search drops a match. */
  constructor(readonly maxDistance = 0.75) {}

  async embed(texts: string[], options?: { purpose?: "document" | "query" }): Promise<Embeddings> {
    this.purposes.push(options?.purpose);
    const vectors = texts.map((text) => {
      const counts = new Array<number>(26).fill(0);
      for (const char of text.toLowerCase()) {
        const index = char.charCodeAt(0) - 97;
        if (index >= 0 && index < 26) counts[index]! += 1;
      }
      return counts;
    });
    return { vectors, provider: this.provider, model: this.model, usage: { input_tokens: texts.length }, cost_usd: 0 };
  }
}

/** Every call fails the way a provider outage does. */
export class Unavailable {
  readonly provider = "fake";
  readonly model = "fake-down";
  readonly maxDistance = 0.75;

  private down(): never {
    throw new TransientError("Model is unavailable right now");
  }

  async transcribe(): Promise<Transcription> {
    return this.down();
  }
  async readHandwriting(): Promise<Reading> {
    return this.down();
  }
  async json(): Promise<Completion> {
    return this.down();
  }
  async embed(): Promise<Embeddings> {
    return this.down();
  }
}

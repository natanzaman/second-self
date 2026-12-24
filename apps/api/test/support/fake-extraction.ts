import { AiError, type Completion } from "../../src/ai";

// A stand-in language model for the phase 2 passes. It answers by the name of
// the shape being asked for, so one fake can play every pass in a test.

type Handler = (input: string) => Record<string, unknown>;

export interface Handlers {
  extraction?: Handler;
  resolution?: Handler;
  summaries?: Handler;
  done_match?: Handler;
  /** Moment splitting (asked with no name). Left out, long entries are split by the rules. */
  segment?: Handler;
}

export class RoutedLlm {
  readonly provider = "fake";
  /** Every request, by the name it was asked under. */
  calls: { name: string; input: string; instructions?: string; schema?: unknown; reuse?: boolean }[] = [];

  /** `model` names it, so a test that gives one pass its own fake can tell them apart in the pipeline runs. */
  constructor(
    public handlers: Handlers = {},
    readonly model = "fake-llm",
  ) {}

  async json(request: { input: string; name?: string; instructions?: string; schema?: unknown; reuse?: boolean }): Promise<Completion> {
    const name = (request.name ?? "segment") as keyof Handlers;
    this.calls.push({ name, input: request.input, instructions: request.instructions, schema: request.schema, reuse: request.reuse });
    const handler = this.handlers[name] ?? DEFAULTS[name];
    if (!handler) throw new AiError(`The fake model has no answer for ${name}`);
    return { data: handler(request.input), provider: this.provider, model: this.model, usage: { input_tokens: 30, output_tokens: 12 }, cost_usd: 0.003 };
  }

  count(name: keyof Handlers): number {
    return this.calls.filter((call) => call.name === name).length;
  }
}

const DEFAULTS: Handlers = {
  extraction: () => ({ extractions: [] }),
  resolution: () => ({ decisions: [] }),
  // A sheet for every entity asked about, saying how many quotes it was given.
  summaries: (input) => ({
    summaries: [...input.matchAll(/^Entity (\d+): (.+?) \(/gm)].map((match) => {
      const block = input.slice(match.index).split(/\n\n/)[0]!;
      return { entity_id: Number(match[1]), summary: `You have mentioned ${match[2]} ${block.split("\n").length - 1} time(s).` };
    }),
  }),
  done_match: () => ({ matches: [] }),
};

// --- building what the model would return ------------------------------------------------

export const when = (overrides: Record<string, unknown> = {}) => ({ words: "", day: "", week: "", date_text: "", time: "", part_of_day: "", deadline: false, ...overrides });

export const mention = (surface: string, kind: string, extra: Record<string, unknown> = {}) => ({ surface, kind, name: "", relation: "", quote: surface, ...extra });

export const item = (kind: string, text: string, quote: string, extra: Record<string, unknown> = {}) => ({
  kind,
  text,
  quote,
  action: "",
  commitment: "",
  strength: "",
  person: "",
  tense: "",
  first_step: "",
  when: when(),
  ...extra,
});

export const intention = (action: string, quote: string, commitment: string, extra: Record<string, unknown> = {}) =>
  item("intention", action, quote, { action, commitment, strength: "normal", ...extra });

export interface Found {
  mentions?: Record<string, unknown>[];
  items?: Record<string, unknown>[];
}

/**
 * An extraction handler driven by the text itself: each key is a phrase, and a
 * moment containing that phrase gets what is listed under it.
 */
export function extracting(byPhrase: Record<string, Found>): Handler {
  return (input) => {
    const moments = input.split(/\n\n(?=\[\d+\]\n)/).slice(1);
    const extractions = moments.flatMap((block) => {
      const number = Number(block.match(/^\[(\d+)\]/)![1]);
      const found = Object.entries(byPhrase).filter(([phrase]) => block.includes(phrase));
      if (found.length === 0) return [];
      return [{ moment: number, mentions: found.flatMap(([, value]) => value.mentions ?? []), items: found.flatMap(([, value]) => value.items ?? []) }];
    });
    return { extractions };
  };
}

/** A resolution handler that answers every mention the same way, or by the words used. */
export function deciding(answer: ((surface: string, candidateIds: number[]) => { decision: string; entity_id?: number }) | { decision: string }): Handler {
  return (input) => {
    const blocks = input.split(/\n\n(?=Mention \d+:)/);
    return {
      decisions: blocks.map((block, index) => {
        const surface = block.match(/^Mention \d+: "([^"]+)"/)![1]!;
        const ids = [...block.matchAll(/- id (\d+):/g)].map((match) => Number(match[1]));
        const chosen = typeof answer === "function" ? answer(surface, ids) : answer;
        return { mention: index + 1, decision: chosen.decision, entity_id: ("entity_id" in chosen ? chosen.entity_id : undefined) ?? (chosen.decision === "same" ? ids[0] : 0), reason: "test" };
      }),
    };
  };
}

/** A done-match handler: for each numbered thing done whose text contains a phrase, the target and certainty given. */
export function matching(byPhrase: Record<string, { target: string | ((input: string) => string); certainty?: string }[]>): Handler {
  return (input) => {
    const done = [...input.matchAll(/^(\d+)\. (.+)$/gm)];
    return {
      matches: done.flatMap((line) =>
        Object.entries(byPhrase)
          .filter(([phrase]) => line[2]!.includes(phrase))
          .flatMap(([, answers]) =>
            answers.map((answer) => ({
              done: Number(line[1]),
              target: typeof answer.target === "function" ? answer.target(input) : answer.target,
              certainty: answer.certainty ?? "certain",
              reason: "test",
            })),
          ),
      ),
    };
  };
}

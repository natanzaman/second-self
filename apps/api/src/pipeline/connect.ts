import { createHash } from "node:crypto";
import { sql } from "kysely";
import { AiError, TransientError, ai } from "../ai";
import { SUMMARIES_SCHEMA } from "../ai/extraction-schemas";
import { db, vector } from "../db";
import type { EntityRow, MomentRow, PipelineRunRow, Rulebook } from "../db/schema";
import { entityIdsOfEntry, recomputeEntities, recomputeLinks } from "../domain/extraction";
import { fetchRulebook, param, rulebookLabel } from "../domain/rulebooks";
import { squish, truncateWords } from "../domain/text";
import { recordRun, totalCost, type Outcome, type PassContext } from "./pass";
import { embedEntities } from "./resolve";

// Pass 5, in three steps, each its own pipeline run:
//
//   embed      store an embedding for each moment, so similar moments can be found
//   links      link the entities mentioned together, and recount each entity's
//              first seen, last seen, mentions and entries
//   summaries  keep each entity's sheet current: a short description, in your
//              terms, of who or what it is and what you have said
//
// With no embedding model the first step is skipped and search matches words.
// With no language model there are no summaries. Links need no model at all.

export async function connect(entryId: number, context: PassContext): Promise<PipelineRunRow | null> {
  const model = ai.configuration().embedding?.model ?? null;
  let scope = db().selectFrom("moments").selectAll().where("entry_id", "=", entryId).where("active", "=", true);
  if (model) scope = scope.where(sql<boolean>`(embedding IS NULL OR embedding_model IS DISTINCT FROM ${model})`);
  const pending = await scope.orderBy("id").execute();

  if (pending.length === 0 && model) return null;
  // With no embedding model, say so once per entry rather than on every run.
  if (!model && !ai.available("embedding")) {
    const said = await db().selectFrom("pipeline_runs").select("id").where("entry_id", "=", entryId).where("pass", "=", "connect").where("status", "=", "skipped").executeTakeFirst();
    if (said) return null;
  }

  return recordRun(context, { pass: "connect", entryId, input: { step: "embed", moment_ids: pending.map((moment) => moment.id) } }, async (_run, rulebook) => {
    if (!ai.available("embedding")) return { output: { step: "embed", reason: "No embedding model is configured" }, status: "skipped" };
    return embed(pending, rulebook);
  });
}

async function embed(moments: MomentRow[], rulebook: Rulebook): Promise<Outcome> {
  const embedder = ai.for("embedding");
  const batchSize = param(rulebook, "batch_size", 96);
  const usage: Record<string, number> = {};
  const costs: (number | null)[] = [];
  let dimensions: number | null = null;
  let model: string | null = null;

  for (let start = 0; start < moments.length; start += batchSize) {
    const batch = moments.slice(start, start + batchSize);
    const result = await embedder.embed(batch.map((moment) => moment.text), { purpose: "document" });
    model = result.model;
    for (const [index, moment] of batch.entries()) {
      const values = result.vectors[index]!;
      dimensions = values.length;
      await db().updateTable("moments").set({ embedding: vector(values), embedding_model: result.model, updated_at: new Date() }).where("id", "=", moment.id).execute();
    }
    for (const [key, value] of Object.entries(result.usage)) usage[key] = (usage[key] ?? 0) + Math.trunc(Number(value) || 0);
    costs.push(result.cost_usd);
  }

  return { output: { step: "embed", embedded: moments.length, dimensions }, provider: embedder.provider, model, usage, cost_usd: totalCost(costs) };
}

// --- links and counts ----------------------------------------------------------------

/** The last run of one step of this pass for an entry. */
async function lastStep(entryId: number, step: string): Promise<PipelineRunRow | undefined> {
  return db()
    .selectFrom("pipeline_runs")
    .selectAll()
    .where("entry_id", "=", entryId)
    .where("pass", "=", "connect")
    .where("status", "=", "succeeded")
    .where(sql<boolean>`input->>'step' = ${step}`)
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
}

/**
 * Links every pair of entities a moment mentions together, and recounts the
 * entities this entry touches. Runs only when the entry's mentions have changed
 * since it last ran.
 */
export async function link(entryId: number, context: PassContext): Promise<PipelineRunRow | null> {
  const ids = await entityIdsOfEntry(entryId);
  if (ids.length === 0) return null;

  const last = await lastStep(entryId, "links");
  if (last?.started_at) {
    const changed = await db()
      .selectFrom("mentions")
      .select("id")
      .where("entry_id", "=", entryId)
      .where((eb) => eb.or([eb("created_at", ">", last.started_at!), eb("superseded_at", ">", last.started_at!)]))
      .limit(1)
      .executeTakeFirst();
    if (!changed) return null;
  }

  return recordRun(context, { pass: "connect", entryId, input: { step: "links", entity_ids: ids } }, async () => {
    await recomputeEntities(ids);
    await recomputeLinks(ids);

    // So that near names and near meanings can be found when resolving later mentions.
    let embedded = 0;
    try {
      embedded = await embedEntities(ids);
    } catch (error) {
      if (error instanceof TransientError || !(error instanceof AiError)) throw error;
    }

    const entities = await db().selectFrom("entities").select(["id", "name", "kind", "mention_count", "entry_count", "first_seen_on", "last_seen_on"]).where("id", "in", ids).orderBy("id").execute();
    const links = await db()
      .selectFrom("links")
      .select(["a_id", "b_id", "strength", "together_count"])
      .where("a_type", "=", "entity")
      .where("b_type", "=", "entity")
      .where((eb) => eb.or([eb("a_id", "in", ids), eb("b_id", "in", ids)]))
      .where("together_count", ">", 0)
      .orderBy("a_id")
      .orderBy("b_id")
      .execute();
    return { output: { step: "links", entities, links, entities_embedded: embedded } };
  });
}

// --- summary sheets -------------------------------------------------------------------

interface SummaryRecord {
  entity_id: number;
  /** How many mentions the summary was written from. */
  mention_count: number;
  summary: string;
}

/** Everything said about an entity that counts, as one short value: it differs once any of it does. */
async function saidOf(entityId: number): Promise<string> {
  const said = await quotes(entityId, "asc");
  return createHash("sha256").update(JSON.stringify(said.map((quote) => `${quote.occurred_on} ${quote.quote}`).sort())).digest("hex").slice(0, 16);
}

/** What the last summary of an entity was written from, if it has one under these rules, and whether that has changed since. */
export async function summaryBasis(entity: Pick<EntityRow, "id" | "summary" | "summary_rule_version">, label: string): Promise<{ mention_count: number; changed: boolean } | null> {
  if (!entity.summary || entity.summary_rule_version !== label) return null;
  const run = await db()
    .selectFrom("pipeline_runs")
    .select(["output", "started_at"])
    .where("pass", "=", "connect")
    .where("status", "=", "succeeded")
    .where(sql<boolean>`output ? 'summaries'`) // said for the index, which holds only these runs
    .where(sql<boolean>`output @> ${JSON.stringify({ summaries: [{ entity_id: entity.id }] })}::jsonb`)
    // "+ 0" so the index on the output is used: ordered by the id itself, Postgres may walk every run, newest first, looking for one that is not there.
    .orderBy(sql`id + 0`, "desc")
    .limit(1)
    .executeTakeFirst();
  const record = ((run?.output as { summaries?: SummaryRecord[] } | undefined)?.summaries ?? []).find((summary) => summary.entity_id === entity.id);
  if (!run || !record) return null;
  const before = (run.output as { said?: Record<string, string> }).said?.[entity.id];
  if (before !== undefined) return { mention_count: record.mention_count, changed: before !== (await saidOf(entity.id)) };
  // A sheet from before this was recorded: a mention that stepped aside since may be one it was written from.
  const gone = await db().selectFrom("mentions").select("id").where("entity_id", "=", entity.id).where("superseded_at", ">", run.started_at!).limit(1).executeTakeFirst();
  return { mention_count: record.mention_count, changed: gone !== undefined };
}

/**
 * Rewrites the sheet of each entity this entry mentions that has gained
 * mentions since its sheet was last written, or whose sheet was written from
 * words that have been corrected since. Never runs without a language
 * model, and never changes a name, alias or relation.
 */
export async function summarise(entryId: number, context: PassContext): Promise<PipelineRunRow | null> {
  if (!ai.available("llm", { use: "summary" })) return null;

  const rulebook = await fetchRulebook("connect", context.versions.connect);
  const label = rulebookLabel(rulebook);
  const minNew = param(rulebook, "summary_min_new_mentions", 1);
  const ids = await db().selectFrom("mentions").select(["entity_id", sql<boolean>`bool_or(active)`.as("active")]).where("entry_id", "=", entryId).groupBy("entity_id").execute();
  if (ids.length === 0) return null;
  // One a correction took out of this entry altogether may still have a sheet that says what it said.
  const here = new Set(ids.filter((row) => row.active).map((row) => row.entity_id));

  const entities = await db()
    .selectFrom("entities")
    .selectAll()
    .where("id", "in", ids.map((row) => row.entity_id))
    .where("merged_into_id", "is", null)
    .where("mention_count", ">", 0)
    .orderBy("id")
    .execute();
  const due: EntityRow[] = [];
  for (const entity of entities) {
    const basis = await summaryBasis(entity, label);
    const gained = here.has(entity.id) && (basis === null || entity.mention_count - basis.mention_count >= minNew);
    if (gained || (basis?.changed && entity.mention_count <= basis.mention_count)) due.push(entity);
  }
  const chosen = due.slice(0, param(rulebook, "summary_max_entities", 12));
  if (chosen.length === 0) return null;

  return recordRun(context, { pass: "connect", entryId, input: { step: "summaries", entity_ids: chosen.map((entity) => entity.id) } }, async () => {
    const perEntity = param(rulebook, "summary_quotes", 16);
    const maxChars = param(rulebook, "summary_max_chars", 500);
    const blocks: string[] = [];
    const said: Record<string, string> = {};
    for (const entity of chosen) {
      // The newest quotes say where things stand; a few of the oldest say how it began.
      said[entity.id] = await saidOf(entity.id);
      const recent = await quotes(entity.id, "desc", perEntity - 4);
      const earliest = (await quotes(entity.id, "asc", 4)).filter((quote) => !recent.some((other) => other.id === quote.id));
      const lines = [...earliest, ...recent.reverse()].map((quote) => `  - ${quote.occurred_on}: "${squish(quote.quote)}"`);
      const facts = [entity.kind, entity.relation ? `your ${entity.relation}` : "", entity.aliases.length ? `also called ${entity.aliases.join(", ")}` : ""].filter(Boolean).join("; ");
      blocks.push(`Entity ${entity.id}: ${entity.name} (${facts})\n${lines.join("\n")}`);
    }

    const instructions = param(rulebook, "summary_instructions", "Write a short, plain description of each entity from the quotes given.");
    const result = await ai.for("llm", { use: "summary" }).json({ instructions, input: blocks.join("\n\n"), schema: SUMMARIES_SCHEMA, name: "summaries" });
    const raw = Array.isArray(result.data.summaries) ? (result.data.summaries as Record<string, unknown>[]) : [];

    const written: SummaryRecord[] = [];
    for (const entity of chosen) {
      const answer = raw.find((summary) => Math.trunc(Number(summary.entity_id)) === entity.id);
      const summary = truncateWords(squish(String(answer?.summary ?? "")), maxChars);
      if (!summary) continue;
      await db().updateTable("entities").set({ summary, summary_rule_version: label, updated_at: new Date() }).where("id", "=", entity.id).execute();
      written.push({ entity_id: entity.id, mention_count: entity.mention_count, summary });
    }
    try {
      await embedEntities(written.map((summary) => summary.entity_id));
    } catch (error) {
      if (error instanceof TransientError || !(error instanceof AiError)) throw error;
    }
    return { output: { step: "summaries", summaries: written, said }, provider: result.provider, model: result.model, usage: result.usage, cost_usd: result.cost_usd };
  });
}

async function quotes(entityId: number, order: "asc" | "desc", limit?: number): Promise<{ id: number; quote: string; occurred_on: string }[]> {
  return db()
    .selectFrom("mentions")
    .innerJoin("entries", "entries.id", "mentions.entry_id")
    .innerJoin("moments", "moments.id", "mentions.moment_id")
    .select(["mentions.id", "mentions.quote", "entries.occurred_on"])
    .where("mentions.entity_id", "=", entityId)
    .where("mentions.active", "=", true)
    .where("moments.active", "=", true)
    .where("entries.archived_at", "is", null)
    .orderBy("entries.occurred_on", order)
    .orderBy("mentions.id", order)
    .$if(limit !== undefined, (query) => query.limit(Math.max(1, limit!)))
    .execute();
}

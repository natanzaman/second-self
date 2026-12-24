import type { EntityKind, SuggestionProposal } from "@second-self/shared";
import { sql } from "kysely";
import { AiError, TransientError, ai } from "../ai";
import { RESOLUTION_SCHEMA } from "../ai/extraction-schemas";
import { db, json, vector, type Db } from "../db";
import { ENTITY_FIELDS, type EntityFields, type PipelineRunRow, type Rulebook } from "../db/schema";
import { RESOLVE_LOCK, mergeEntities } from "../domain/entities";
import { createEntity, learnAbout, liveEntities, liveEntity, nameKey, nameSimilarity, supersedeMoments } from "../domain/extraction";
import { fetchRulebook, param, rulebookLabel } from "../domain/rulebooks";
import { activeMomentsOf, type ExtractOutput, type MentionCandidate } from "./extract";
import { BudgetReached, budgetStop } from "./budget";
import { recordRun, type Outcome, type PassContext } from "./pass";

// Pass 4. Decides who or what each mention is. An exact name or alias settles
// it; so does a relation ("my sister") that only one person has. When a name
// merely resembles someone known, a language model is asked, and when it cannot
// tell either, the question goes to you: the mention is kept under a
// provisional entity and a question appears in the inbox.
//
// "My sister" and her name become one person the moment an entry gives both.

interface Pending extends MentionCandidate {
  /** Which extract run it came from. */
  extract_run_id: number;
}

type Verdict =
  | { how: "exact" | "relation" | "named" | "same"; entity: EntityFields; merge?: EntityFields }
  | { how: "new" }
  | { how: "ambiguous"; candidates: EntityFields[] };

interface ModelDecision {
  decision: "same" | "new" | "unclear";
  entity_id: number;
  reason: string;
  /** The entities the model was shown. */
  candidates: number[];
}

/**
 * `quiet` is for an imported entry being read on request. It asks you nothing
 * (what stays unclear is kept in the run), and it changes no person or thing
 * that an entry of your own mentions: an old journal adds to what is known
 * from it, and never renames, re-describes or merges what you see today.
 */
export async function resolve(entryId: number, context: PassContext, options: { force?: boolean; quiet?: boolean } = {}): Promise<PipelineRunRow | null> {
  const label = rulebookLabel(await fetchRulebook("resolve", context.versions.resolve));
  const moments = await activeMomentsOf(entryId);
  if (moments.length === 0) return null;

  // What extraction last found in each moment that is still live.
  const extractRuns = await db()
    .selectFrom("pipeline_runs")
    .select(["id", "output"])
    .where("entry_id", "=", entryId)
    .where("pass", "=", "extract")
    .where("status", "=", "succeeded")
    .orderBy("id")
    .execute();
  const latest = new Map<number, { runId: number; mentions: MentionCandidate[] }>();
  for (const run of extractRuns) {
    const output = run.output as Partial<ExtractOutput>;
    for (const momentId of output.moment_ids ?? []) latest.set(momentId, { runId: run.id, mentions: (output.mentions ?? []).filter((mention) => mention.moment_id === momentId) });
  }

  // What an earlier run of this pass already settled, under these rules.
  const settled = new Set<string>();
  if (!options.force) {
    const runs = await db()
      .selectFrom("pipeline_runs")
      .select("output")
      .where("entry_id", "=", entryId)
      .where("pass", "=", "resolve")
      .where("status", "=", "succeeded")
      .where("rule_version", "=", label)
      .execute();
    for (const run of runs) for (const pair of (run.output as { resolved?: { moment_id: number; extract_run_id: number }[] }).resolved ?? []) settled.add(`${pair.moment_id}:${pair.extract_run_id}`);
  }

  const todo = moments.filter((moment) => latest.has(moment.id) && !settled.has(`${moment.id}:${latest.get(moment.id)!.runId}`));
  if (todo.length === 0) return null;

  const pending: Pending[] = todo.flatMap((moment) => latest.get(moment.id)!.mentions.map((mention) => ({ ...mention, extract_run_id: latest.get(moment.id)!.runId })));
  const momentIds = todo.map((moment) => moment.id);
  if (pending.length === 0) {
    // Nothing was mentioned. If an earlier reading left mentions on these moments they step aside; otherwise there is nothing to record.
    const left = await db().selectFrom("mentions").select("id").where("moment_id", "in", momentIds).where("active", "=", true).limit(1).executeTakeFirst();
    if (!left) return null;
  }

  const input = { extract_run_ids: [...new Set(todo.map((moment) => latest.get(moment.id)!.runId))], mentions: pending };
  return recordRun(context, { pass: "resolve", entryId, input }, async (run, rulebook) => {
    // First, outside any lock: which mentions merely resemble someone known, and what the model makes of them.
    const asked = await askModel(pending, rulebook, options.quiet ?? false);

    const outcome = await db()
      .transaction()
      .execute(async (tx) => {
        await sql`SELECT pg_advisory_xact_lock(${RESOLVE_LOCK})`.execute(tx);
        await supersedeMoments(momentIds, { mentions: true }, tx);

        const decisions: Record<string, unknown>[] = [];
        const questions: number[] = [];
        const touched = new Set<number>();

        for (const [index, mention] of pending.entries()) {
          let verdict = await judge(mention, rulebook, tx, asked.nearby.get(index));
          let how: string = verdict.how;
          let entity: EntityFields;
          let unclear: number[] | null = null;
          let question: { candidates: EntityFields[] } | null = null;

          if (verdict.how === "ambiguous") {
            const decided = asked.decisions.get(index);
            const chosen = decided?.decision === "same" ? verdict.candidates.find((candidate) => candidate.id === decided.entity_id) : undefined;
            if (chosen) {
              verdict = { how: "same", entity: chosen };
              how = "same (model)";
            } else if (decided?.decision === "new") {
              verdict = { how: "new" };
              how = "new (model)";
            } else {
              // The model could not tell, was not asked, or named someone it was not shown.
              const candidates = verdict.candidates.slice(0, param(rulebook, "question_max_options", 3));
              if (options.quiet) unclear = candidates.map((candidate) => candidate.id);
              else question = { candidates };
              how = "unclear";
            }
          }

          if (verdict.how === "new" || verdict.how === "ambiguous") {
            entity = await createEntity(newEntity(mention), tx);
          } else {
            entity = verdict.entity;
            // An exact match with someone provisional settles nothing while the question about them is open.
            if (verdict.how === "exact" && !options.quiet) question = await undecided(entity, tx);
            const mayChange = async (id: number) => !options.quiet || !(await inFullEntry(id, tx));
            if (await mayChange(entity.id)) {
              if (verdict.merge && (await mayChange(verdict.merge.id))) entity = await mergeEntities(verdict.merge.id, entity.id, tx);
              entity = await learnAbout(entity, learned(mention, entity, verdict.how, rulebook), tx);
            }
          }
          touched.add(entity.id);

          await tx
            .insertInto("mentions")
            .values({
              entity_id: entity.id,
              moment_id: mention.moment_id,
              entry_id: entryId,
              pipeline_run_id: run.id,
              surface: mention.surface,
              quote: mention.quote,
              start_char: mention.start_char,
              end_char: mention.end_char,
            })
            .execute();

          if (question) {
            const id = await ask(entity, mention, question.candidates, { entryId, runId: run.id, label }, tx);
            if (id) questions.push(id);
          }
          decisions.push({ moment_id: mention.moment_id, surface: mention.surface, kind: mention.kind, how, entity_id: entity.id, entity: entity.name, ...(unclear ? { candidate_ids: unclear } : {}) });
        }
        return { decisions, questions, touched: [...touched] };
      });

    const result: Outcome = {
      output: {
        resolved: todo.map((moment) => ({ moment_id: moment.id, extract_run_id: latest.get(moment.id)!.runId })),
        decisions: outcome.decisions,
        question_ids: outcome.questions,
        entity_ids: outcome.touched,
        model: asked.record,
      },
    };
    if (asked.accounting) Object.assign(result, asked.accounting);
    return result;
  });
}

// --- deciding ---------------------------------------------------------------------------

/** Whether an entry of your own, not an imported one, mentions this person or thing. */
async function inFullEntry(entityId: number, conn: Db): Promise<boolean> {
  const row = await conn
    .selectFrom("mentions")
    .innerJoin("entries", "entries.id", "mentions.entry_id")
    .select("mentions.id")
    .where("mentions.entity_id", "=", entityId)
    .where("mentions.active", "=", true)
    .where("entries.ai_mode", "=", "full")
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The relation a mention states: given outright ("my sister Dana"), or the words themselves ("my sister"). */
function relationOf(mention: MentionCandidate): string {
  if (mention.kind !== "person") return "";
  if (mention.relation) return mention.relation.toLowerCase();
  const match = nameKey(mention.surface).match(/^my ([a-z][a-z' -]*)$/);
  return !mention.name && match ? match[1]! : "";
}

/** True for a person known only by what they are to you: "My sister", "The landlord". */
function isStandIn(entity: EntityFields): boolean {
  if (!entity.relation || entity.user_edited_at) return false;
  return nameKey(entity.name).replace(/^(my|the|our) /, "") === entity.relation;
}

/**
 * Relations many people can share ("my friend", "a colleague"). An unnamed
 * mention by one of these is never taken to be a particular named person.
 */
function isShared(relation: string, rulebook: Rulebook): boolean {
  return param<string[]>(rulebook, "shared_relations", []).includes(relation);
}

function named(entities: EntityFields[], key: string): EntityFields[] {
  if (!key) return [];
  return entities.filter((entity) => nameKey(entity.name) === key || entity.aliases.some((alias) => nameKey(alias) === key));
}

function resembling(entities: EntityFields[], label: string, rulebook: Rulebook): EntityFields[] {
  const minimum = param(rulebook, "similar_name_min", 0.75);
  return entities
    .map((entity) => ({ entity, score: Math.max(nameSimilarity(label, entity.name), ...entity.aliases.map((alias) => nameSimilarity(label, alias))) }))
    .filter((scored) => scored.score >= minimum)
    .sort((a, b) => b.score - a.score)
    .slice(0, param(rulebook, "max_candidates", 4))
    .map((scored) => scored.entity);
}

/**
 * What the rules alone say about a mention, against the entities as they stand
 * in this connection. `nearby` are entities close in meaning (by embedding),
 * offered as candidates when nothing closer was found.
 */
async function judge(mention: MentionCandidate, rulebook: Rulebook, conn: Db, nearby: number[] = []): Promise<Verdict> {
  const entities = await liveEntities(mention.kind, conn);
  const relation = relationOf(mention);
  const shared = relation !== "" && isShared(relation, rulebook);
  const related = relation ? entities.filter((entity) => entity.relation === relation) : [];
  const orNearby = (): Verdict => {
    const close = entities.filter((entity) => nearby.includes(entity.id));
    return close.length > 0 ? { how: "ambiguous", candidates: close } : { how: "new" };
  };

  if (mention.name) {
    const byName = named(entities, nameKey(mention.name));
    if (byName.length === 1) {
      // Known by name. If a stand-in for the same relation exists ("My sister"), they are one person.
      const standIn = shared ? undefined : related.find((entity) => entity.id !== byName[0]!.id && isStandIn(entity));
      return { how: "exact", entity: byName[0]!, merge: standIn };
    }
    if (byName.length > 1) return { how: "ambiguous", candidates: byName };

    if (!shared && related.length === 1) {
      // "My sister Dana", when "my sister" was already someone: a stand-in takes the name.
      if (isStandIn(related[0]!)) return { how: "named", entity: related[0]! };
      // A sister with another name already exists. It may be a second sister, or a nickname.
      return { how: "ambiguous", candidates: related };
    }
    const similar = resembling(entities, mention.name, rulebook);
    return similar.length > 0 ? { how: "ambiguous", candidates: similar } : orNearby();
  }

  if (shared) {
    // "My friend", with no name: kept under a stand-in of its own, never guessed to be a named friend.
    const standIn = related.find(isStandIn);
    return standIn ? { how: "relation", entity: standIn } : { how: "new" };
  }
  if (relation) {
    if (related.length === 1) return { how: "relation", entity: related[0]! };
    if (related.length > 1) return { how: "ambiguous", candidates: related };
  }
  const bySurface = named(entities, nameKey(mention.surface));
  if (bySurface.length === 1) return { how: "exact", entity: bySurface[0]! };
  if (bySurface.length > 1) return { how: "ambiguous", candidates: bySurface };
  if (relation) return { how: "new" };

  const similar = resembling(entities, mention.surface, rulebook);
  return similar.length > 0 ? { how: "ambiguous", candidates: similar } : orNearby();
}

function newEntity(mention: MentionCandidate): { kind: EntityKind; name: string; aliases: string[]; relation: string | null } {
  const relation = relationOf(mention) || null;
  const label = mention.name || mention.surface;
  const name = mention.kind === "interest" ? label.toLowerCase() : mention.kind === "person" || mention.kind === "place" ? capitalise(label) : label;
  return { kind: mention.kind, name, aliases: mention.name ? [mention.surface] : [], relation };
}

/** What a mention teaches about the entity it was matched to. */
function learned(mention: MentionCandidate, entity: EntityFields, how: string, rulebook: Rulebook): { aliases: string[]; relation: string | null; name: string | null } {
  const relation = relationOf(mention) || null;
  // "My friend" is not another name for one friend in particular.
  const generic = relation !== null && isShared(relation, rulebook) && !mention.name;
  const aliases = generic ? [] : [mention.surface, ...(mention.name ? [mention.name] : [])];
  // A stand-in ("My sister") takes the real name once it is known.
  const name = mention.name && (how === "named" || isStandIn(entity)) ? capitalise(mention.name) : null;
  return { aliases, relation, name };
}

// --- asking the model -------------------------------------------------------------------

/**
 * For the mentions the rules could not settle, asks the language model whether
 * each is one of the entities it resembles. Nearby entities by embedding are
 * offered as candidates too, when an embedding model is configured.
 *
 * Out of budget, your own entry is settled by the rules, and what they cannot
 * settle is asked of you. A `quiet` entry asks you nothing, so there the pass
 * stops instead, and is done properly once it may go on.
 */
async function askModel(
  pending: Pending[],
  rulebook: Rulebook,
  quiet: boolean,
): Promise<{ decisions: Map<number, ModelDecision>; nearby: Map<number, number[]>; record: unknown; accounting: Partial<Outcome> | null }> {
  const decisions = new Map<number, ModelDecision>();
  const nearby = await nearbyByMeaning(pending, rulebook, quiet);
  const unclear: { index: number; mention: Pending; candidates: EntityFields[] }[] = [];

  for (const [index, mention] of pending.entries()) {
    const verdict = await judge(mention, rulebook, db(), nearby.get(index));
    if (verdict.how === "ambiguous") unclear.push({ index, mention, candidates: verdict.candidates });
  }
  if (unclear.length === 0) return { decisions, nearby, record: null, accounting: null };
  if (!ai.available("llm", { use: "resolve" })) return { decisions, nearby, record: { asked: unclear.length, reason: "No language model is configured" }, accounting: null };

  const lines = unclear.map(({ mention, candidates }, position) => {
    const options = candidates.map((entity) => {
      const facts = [entity.kind, entity.relation ? `your ${entity.relation}` : "", entity.aliases.length ? `also called ${entity.aliases.join(", ")}` : ""].filter(Boolean).join("; ");
      return `  - id ${entity.id}: ${entity.name} (${facts})${entity.summary ? `. ${entity.summary}` : ""}`;
    });
    const said = mention.name && nameKey(mention.name) !== nameKey(mention.surface) ? `"${mention.surface}", named ${mention.name}` : `"${mention.surface}"`;
    return `Mention ${position + 1}: ${said} (${mention.kind}${mention.relation ? `, your ${mention.relation}` : ""})\n  Said in: "${mention.quote}"\n  Known already:\n${options.join("\n")}`;
  });

  try {
    const result = await ai.for("llm", { use: "resolve" }).json({ instructions: rulebook.instructions, input: lines.join("\n\n"), schema: RESOLUTION_SCHEMA, name: "resolution" });
    const raw = Array.isArray(result.data.decisions) ? (result.data.decisions as Record<string, unknown>[]) : [];
    for (const decision of raw) {
      const target = unclear[Math.trunc(Number(decision.mention)) - 1];
      const verdict = decision.decision;
      if (!target || (verdict !== "same" && verdict !== "new" && verdict !== "unclear")) continue;
      decisions.set(target.index, {
        decision: verdict,
        entity_id: Math.trunc(Number(decision.entity_id) || 0),
        reason: String(decision.reason ?? ""),
        candidates: target.candidates.map((entity) => entity.id),
      });
    }
    return {
      decisions,
      nearby,
      record: { asked: unclear.length, answers: [...decisions.entries()].map(([index, decision]) => ({ surface: pending[index]!.surface, ...decision })) },
      accounting: { provider: result.provider, model: result.model, usage: result.usage, cost_usd: result.cost_usd },
    };
  } catch (error) {
    if (quiet && error instanceof BudgetReached) throw error;
    // Over the month's budget the model is not asked, as when it cannot answer.
    if (!(error instanceof BudgetReached) && (error instanceof TransientError || !(error instanceof AiError))) throw error;
    // The model could not answer. Nothing is guessed: each of these becomes a question for you.
    return { decisions, nearby, record: { asked: unclear.length, failed: error.message }, accounting: null };
  }
}

/**
 * For places, projects and interests the rules found no match for: the known
 * entity nearest in meaning, when it is near enough. "Learning to sail" and
 * "sailing" share no name, but they are close.
 */
async function nearbyByMeaning(pending: Pending[], rulebook: Rulebook, quiet: boolean): Promise<Map<number, number[]>> {
  const found = new Map<number, number[]>();
  const model = ai.configuration().embedding?.model;
  if (!model || !ai.available("embedding")) return found;

  const wanted: { index: number; mention: Pending }[] = [];
  for (const [index, mention] of pending.entries()) {
    if (mention.kind === "person") continue; // a name's meaning says nothing about who it is
    if ((await judge(mention, rulebook, db())).how === "new") wanted.push({ index, mention });
  }
  if (wanted.length === 0) return found;

  try {
    const embedder = ai.for("embedding");
    // Distances mean different things from model to model, so the cut-off is a share of the model's own search cut-off.
    const maxDistance = embedder.maxDistance * param(rulebook, "embedding_distance_factor", 0.8);
    const result = await embedder.embed(wanted.map(({ mention }) => mention.name || mention.surface), { purpose: "query" });
    for (const [position, { index, mention }] of wanted.entries()) {
      const { rows } = await sql<{ id: number; distance: number }>`
        SELECT id, embedding <=> ${vector(result.vectors[position]!)}::vector AS distance
        FROM entities
        WHERE kind = ${mention.kind} AND merged_into_id IS NULL AND embedding IS NOT NULL AND embedding_model = ${result.model}
        ORDER BY distance
        LIMIT 2
      `.execute(db());
      const close = rows.filter((row) => Number(row.distance) <= maxDistance).map((row) => Number(row.id));
      if (close.length > 0) found.set(index, close);
    }
  } catch (error) {
    if (quiet && error instanceof BudgetReached) throw error;
    // Over the month's budget, as without embeddings: the names alone decide.
    if (!(error instanceof BudgetReached) && (error instanceof TransientError || !(error instanceof AiError))) throw error;
    // Without embeddings the names alone decide.
  }
  return found;
}

// --- asking you -------------------------------------------------------------------------

/**
 * The candidates of a question about this entity that was withdrawn before you
 * decided it (the entry it came from was read again), so it can be asked again.
 * Null when there was none, or you answered or dismissed one, or one is waiting.
 */
async function undecided(entity: Pick<EntityFields, "id">, conn: Db): Promise<{ candidates: EntityFields[] } | null> {
  const asked = await conn.selectFrom("suggestions").select(["status", "proposal"]).where("kind", "=", "question").where("entity_id", "=", entity.id).orderBy("id", "desc").execute();
  if (asked.length === 0 || asked.some((question) => question.status !== "withdrawn")) return null;
  const ids = ((asked[0]!.proposal as SuggestionProposal).options ?? []).flatMap((option) => option.value.match(/^merge:(\d+)$/)?.[1] ?? []).map(Number);
  if (ids.length === 0) return null;
  const known = await conn.selectFrom("entities").select(ENTITY_FIELDS).where("id", "in", ids).execute();
  return { candidates: ids.flatMap((id) => known.find((candidate) => candidate.id === id) ?? []) };
}

/** Puts a question in the inbox about a provisional entity. Returns the suggestion's id, or null if one is already waiting. */
async function ask(
  entity: EntityFields,
  mention: MentionCandidate,
  candidates: EntityFields[],
  source: { entryId: number; runId: number; label: string },
  conn: Db,
): Promise<number | null> {
  const waiting = await conn.selectFrom("suggestions").select("id").where("kind", "=", "question").where("entity_id", "=", entity.id).where("status", "=", "pending").executeTakeFirst();
  if (waiting) return null;

  const person = entity.kind === "person";
  const live = (await Promise.all(candidates.map((candidate) => liveEntity(candidate.id, conn)))).filter((candidate): candidate is EntityFields => candidate !== null && candidate.id !== entity.id);
  if (live.length === 0) return null;

  const title =
    live.length === 1
      ? person
        ? `Is ${entity.name} the same person as ${live[0]!.name}?`
        : `Is "${entity.name}" the same as "${live[0]!.name}"?`
      : person
        ? `Is ${entity.name} someone you have mentioned before?`
        : `Is "${entity.name}" something you have mentioned before?`;
  const options = [
    ...live.map((candidate) => ({ value: `merge:${candidate.id}`, label: `Yes, the same as ${candidate.name}` })),
    { value: "separate", label: person ? "No, someone else" : "No, something else" },
  ];

  const row = await conn
    .insertInto("suggestions")
    .values({
      kind: "question",
      title,
      quote: mention.quote,
      moment_id: mention.moment_id,
      entry_id: source.entryId,
      entity_id: entity.id,
      proposal: json({ title, options }),
      pipeline_run_id: source.runId,
      rule_version: source.label,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

// --- embeddings for entities ------------------------------------------------------------

/** The text an entity is embedded as, so near names and near meanings can be found. */
export function entityText(entity: Pick<EntityFields, "name" | "kind" | "aliases" | "relation" | "summary">): string {
  return [entity.name, entity.relation ? `(${entity.relation})` : "", entity.aliases.join(", "), entity.summary ?? ""].filter(Boolean).join(" ");
}

/** Stores an embedding for each of these entities, when an embedding model is configured. */
export async function embedEntities(ids: number[], conn: Db = db()): Promise<number> {
  if (ids.length === 0 || !ai.available("embedding")) return 0;
  const entities = await conn.selectFrom("entities").selectAll().where("id", "in", ids).where("merged_into_id", "is", null).execute();
  if (entities.length === 0) return 0;
  // Over this month's budget entities wait for their next change to be embedded.
  if (await budgetStop()) return 0;
  const result = await ai.for("embedding").embed(entities.map(entityText), { purpose: "document" });
  for (const [index, entity] of entities.entries()) {
    await conn.updateTable("entities").set({ embedding: vector(result.vectors[index]!), embedding_model: result.model }).where("id", "=", entity.id).execute();
  }
  return entities.length;
}

import { PASSES, correctTranscriptRequest, createEntryRequest, inputRequest, undoEntryChangeRequest, updateEntryRequest, type EntryChanges, type EntryList, type EntryResponse, type MediaLink, type PassName, type RunList, type TranscriptList } from "@second-self/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodType } from "zod";
import { tokenExpiry } from "../../crypto";
import { db } from "../../db";
import { isDate } from "../../domain/time";
import { addInput, createEntry, findAsset, findEntry, setArchived, setStatus, timeline } from "../../domain/entries";
import { findFile } from "../../domain/files";
import { refreshSeenForEntry } from "../../domain/memories";
import { entryDetail, entrySummaries, pipelineRun, transcript } from "../../domain/present";
import { displayCopy } from "../../imports/display";
import { fetchRulebook } from "../../domain/rulebooks";
import { entryChanges, undoEntryChange } from "../../domain/suggestions";
import { confirmUncertain, correctTranscript, currentTranscript } from "../../domain/transcripts";
import { HttpError, invalid, missing, notFound } from "../../errors";
import { enqueueProcessing } from "../../pipeline";
import { LINK_SECONDS, storage } from "../../storage";
import { CLIENT_UID_SENTENCE, idParam } from "../validate";
import { baseUrl } from "./uploads";

const PAGE = 30;

type WithId = { Params: { id: string } };

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  if (issue?.path[0] === "occurred_on") throw invalid("That is not a date. Write it like 2026-11-30.");
  if (issue?.path.at(-1) === "client_uid") throw invalid(CLIENT_UID_SENTENCE);
  throw invalid(`${issue?.path.join(".") || "The request"}: ${issue?.message ?? "is not valid"}`);
}

const respond = async (entryId: number): Promise<EntryResponse> => ({ entry: await entryDetail(await findEntry(entryId)) });

export function entryRoutes(app: FastifyInstance): void {
  // The timeline: every entry in order of the date it is about.
  app.get<{ Querystring: { limit?: string; cursor?: string; archived?: string; on?: string } }>("/api/entries", async (request): Promise<EntryList> => {
    const { limit, cursor, archived, on } = request.query;
    if (on && !isDate(on)) throw invalid("That is not a date. Write it like 2026-11-30.");
    const page = await timeline({ archived: !!archived && archived !== "0" && archived !== "false", on, cursor, limit: Math.min(100, Math.max(1, Number.parseInt(limit ?? "", 10) || PAGE)) });
    return { entries: await entrySummaries(page.entries), next_cursor: page.nextCursor };
  });

  app.get<WithId>("/api/entries/:id", async (request) => respond(idParam(request.params.id)));

  app.post("/api/entries", async (request, reply) => {
    const body = (request.body ?? {}) as { inputs?: unknown };
    const params = parse(createEntryRequest, { ...body, inputs: Array.isArray(body.inputs) ? body.inputs : [] });
    const { entry, created } = await createEntry(params);
    // A repeat of a save whose processing was never queued (the process died in between) queues it now.
    if (created || (entry.status === "saved" && !entry.pipeline_chain)) await enqueueProcessing(entry.id, { trigger: "upload" });
    return reply.code(created ? 201 : 200).send(await respond(entry.id));
  });

  // The entry date is separate from the upload date and can be put right.
  app.patch<WithId>("/api/entries/:id", async (request) => {
    const entry = await findEntry(idParam(request.params.id));
    const body = (request.body ?? {}) as { occurred_on?: unknown };
    if (body.occurred_on === undefined || body.occurred_on === null) throw missing("occurred_on");
    const parsed = updateEntryRequest.safeParse(body);
    if (!parsed.success) throw invalid("That is not a date. Write it like 2026-11-30.");

    if (parsed.data.occurred_on === entry.occurred_on) return respond(entry.id);
    await db()
      .transaction()
      .execute(async (tx) => {
        await tx.updateTable("entries").set({ occurred_on: parsed.data.occurred_on, updated_at: new Date() }).where("id", "=", entry.id).execute();
        await refreshSeenForEntry(entry.id, tx);
      });
    // Dates in the entry ("tomorrow", "on Friday") are counted from the day it is about, so they
    // are read again: extraction and suggestions run afresh. What was still waiting is withdrawn
    // and proposed for the new day; what you accepted or dismissed stands.
    await setStatus(entry.id, "processing");
    await enqueueProcessing(entry.id, { trigger: "correction", force: ["extract", "propose"] });
    return respond(entry.id);
  });

  app.post<WithId>("/api/entries/:id/archive", async (request) => {
    await setArchived(await findEntry(idParam(request.params.id)), true);
    return respond(idParam(request.params.id));
  });

  app.post<WithId>("/api/entries/:id/unarchive", async (request) => {
    await setArchived(await findEntry(idParam(request.params.id)), false);
    return respond(idParam(request.params.id));
  });

  // Retry what failed, or force passes to run again (optionally with an older
  // or newer rulebook version) to compare results.
  app.post<WithId>("/api/entries/:id/reprocess", async (request, reply) => {
    const entry = await findEntry(idParam(request.params.id));
    const body = (request.body ?? {}) as { passes?: unknown; versions?: unknown };
    const force = (Array.isArray(body.passes) ? body.passes : []).filter((pass): pass is PassName => PASSES.includes(pass as PassName));
    const versions: Partial<Record<PassName, number>> = {};
    if (body.versions && typeof body.versions === "object") {
      for (const pass of PASSES) {
        const version = Number((body.versions as Record<string, unknown>)[pass]);
        if (Number.isInteger(version) && version > 0) versions[pass] = version;
      }
    }
    for (const pass of PASSES) if (versions[pass]) await fetchRulebook(pass, versions[pass]);

    await setStatus(entry.id, "processing");
    await enqueueProcessing(entry.id, { trigger: force.length > 0 ? "rerun" : "upload", force, versions });
    return reply.code(202).send(await respond(entry.id));
  });

  // Every pass that has run on this entry, with its full input and output.
  app.get<WithId>("/api/entries/:id/runs", async (request): Promise<RunList> => {
    const entry = await findEntry(idParam(request.params.id));
    const runs = await db().selectFrom("pipeline_runs").selectAll().where("entry_id", "=", entry.id).orderBy("created_at", "desc").orderBy("id", "desc").execute();
    return { runs: runs.map(pipelineRun) };
  });

  // What processing the entry ticked or closed by itself, and the done checks it left to confirm.
  app.get<WithId>("/api/entries/:id/changes", async (request): Promise<EntryChanges> => entryChanges(idParam(request.params.id)));

  // Takes back one of those ticks (409 once it has been changed by hand).
  app.post<WithId>("/api/entries/:id/changes/undo", async (request): Promise<EntryChanges> =>
    undoEntryChange(idParam(request.params.id), parse(undoEntryChangeRequest, request.body)),
  );

  // Any session can take extra notes afterwards for context.
  app.post<WithId>("/api/entries/:id/inputs", async (request, reply) => {
    const params = parse(inputRequest, request.body);
    const { entry, added } = await addInput(idParam(request.params.id), params);
    if (added) await enqueueProcessing(entry.id, { trigger: "addition" });
    return reply.code(added ? 201 : 200).send(await respond(entry.id));
  });

  // --- the raw inputs of an entry ---------------------------------------------

  const mediaLink = async (request: FastifyRequest<WithId & { Querystring: { track?: string; download?: string } }>, base: string): Promise<string> => {
    const asset = await findAsset(idParam(request.params.id));
    const download = request.query.download !== undefined;
    const track = request.query.track === "audio" ? await findFile(asset.id, "audio_track") : null;
    // A download is always the original; to look at, a picture browsers cannot show has a JPEG beside it.
    const copy = asset.kind === "image" && !download ? await displayCopy(asset.id) : null;
    const file = track ?? copy ?? (await findFile(asset.id, "original"));
    if (!file) throw notFound();
    return storage().link(file.key, {
      filename: file.filename,
      contentType: file.content_type,
      disposition: download ? "attachment" : "inline",
      baseUrl: base,
    });
  };

  // A short-lived private link to the file: with download=1 the original, as it came.
  app.get<WithId & { Querystring: { track?: string; download?: string } }>("/api/inputs/:id/media", async (request, reply) => {
    return reply.header("Cache-Control", "private, no-store").redirect(await mediaLink(request, ""));
  });

  // The same link as JSON, for players that cannot follow an authenticated redirect.
  app.get<WithId & { Querystring: { track?: string; download?: string } }>("/api/inputs/:id/media/link", async (request, reply): Promise<MediaLink> => {
    const url = await mediaLink(request, baseUrl(request));
    const localToken = url.match(/\/api\/files\/([^/]+)/)?.[1];
    const expires = (localToken && tokenExpiry(localToken)) || new Date(Date.now() + LINK_SECONDS * 1000);
    reply.header("Cache-Control", "private, no-store");
    return { url, expires_at: expires.toISOString() };
  });

  // Every version of the transcript, oldest first: the machine original and each correction.
  app.get<WithId>("/api/inputs/:id/transcripts", async (request): Promise<TranscriptList> => {
    const asset = await findAsset(idParam(request.params.id));
    const rows = await db().selectFrom("transcripts").selectAll().where("asset_id", "=", asset.id).orderBy("version").execute();
    return { transcripts: rows.map((row) => transcript(row)) };
  });

  // Your correction becomes a new version and the entry is read again from it.
  app.patch<WithId>("/api/inputs/:id/transcript", async (request) => {
    const asset = await findAsset(idParam(request.params.id));
    const current = await currentTranscript(asset.id);
    if (!current) throw new HttpError(409, "not_ready", "There is no transcript to correct yet.");

    const body = correctTranscriptRequest.safeParse(request.body ?? {});
    if (!body.success) throw missing("text");
    const updated = await correctTranscript(current, body.data.text);
    if (updated.id !== current.id) {
      await setStatus(asset.entry_id, "processing");
      await enqueueProcessing(asset.entry_id, { trigger: "correction" });
    }
    return respond(asset.entry_id);
  });

  // The flagged words are right as they stand.
  app.post<WithId>("/api/inputs/:id/transcript/confirm", async (request) => {
    const asset = await findAsset(idParam(request.params.id));
    const current = await currentTranscript(asset.id);
    if (current) await confirmUncertain(current);
    return respond(asset.entry_id);
  });
}

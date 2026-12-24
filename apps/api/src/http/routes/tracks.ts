import {
  TRACK_STATUSES,
  createTrackGroupRequest,
  createTrackRequest,
  createTrackStepRequest,
  markTrackDayRequest,
  updateTrackGroupRequest,
  updateTrackRequest,
  type Task,
  type TrackDayResult,
  type TrackDetail,
  type TrackGroup,
  type TrackList,
} from "@second-self/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodType } from "zod";
import { presentTask } from "../../domain/actions";
import { isDate, localDate } from "../../domain/time";
import {
  createGroup,
  createStep,
  createTrack,
  deleteGroup,
  findTrack,
  listGroups,
  listTracks,
  markDay,
  presentGroups,
  presentTrack,
  presentTracks,
  trackDetail,
  updateGroup,
  updateTrack,
} from "../../domain/tracks";
import { invalid } from "../../errors";
import { idParam } from "../validate";

// Tracks and their groups. Behind the session like every route. Days are days
// in the owner's time zone, worked out here from the session's user.

type WithId = { Params: { id: string } };

/** What is wrong with a request, in a sentence the owner can read. */
const SENTENCES: Record<string, string> = {
  kind: "Choose daily, avoid, weekly or goal.",
  title: "Give it a title.",
  name: "Give it a name.",
  group_id: "That group does not exist.",
  notes: "Notes are plain text.",
  started_on: "Write the start day like 2026-11-30.",
  nudge_time: "Write times like 09:30.",
  cue: "Keep the cue to 200 characters of plain text.",
  status: "That status is not one of the choices.",
  target_per_day: "A daily count is a number above zero.",
  unit: "A unit is a short word, like glasses.",
  days_of_week: "Days of the week are 1 (Monday) to 7 (Sunday), each once, at least one.",
  times_per_week: "Times a week is a whole number from 1 to 7.",
  target_date: "Write the target date like 2026-11-30.",
  target_value: "A target value is a number above zero.",
  state: "A day is kept, slipped, or cleared with null.",
  amount: "An amount is a number, zero or more.",
  note: "A note is one short line of text.",
  due_on: "Write the due date as a day, like 2026-11-30.",
  position: "A position is a whole number, zero or more.",
};

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.path.find((segment): segment is string => typeof segment === "string" && segment in SENTENCES);
  // A shape rule says exactly what is wrong; the shared contract wrote it for the owner.
  // Any other refusal (a day that does not exist, say) gets the field's sentence.
  if (issue?.code === "custom" && (issue.params as { shape?: boolean } | undefined)?.shape) throw invalid(issue.message);
  throw invalid(field ? SENTENCES[field]! : "That request could not be understood.");
}

const todayFor = (request: FastifyRequest): string => localDate(new Date(), request.auth.user!.time_zone);

function dateQuery(value: string | undefined, what: string): string | null {
  if (value === undefined || value === "") return null;
  if (!isDate(value)) throw invalid(`${what} is not a date. Write it like 2026-11-30.`);
  return value;
}

export function trackRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { status?: string } }>("/api/tracks", async (request): Promise<TrackList> => {
    const status = request.query.status || null;
    if (status !== null && status !== "all" && !(TRACK_STATUSES as readonly string[]).includes(status)) throw invalid(SENTENCES.status!);
    return { groups: presentGroups(await listGroups()), tracks: await presentTracks(await listTracks(status), todayFor(request)) };
  });

  app.post("/api/tracks", async (request, reply) => {
    const today = todayFor(request);
    const track = await createTrack(parse(createTrackRequest, request.body), today);
    return reply.code(201).send({ track: await presentTrack(track, today) });
  });

  app.get<WithId & { Querystring: { from?: string; to?: string } }>("/api/tracks/:id", async (request): Promise<TrackDetail> => {
    const range = { from: dateQuery(request.query.from, "The first day"), to: dateQuery(request.query.to, "The last day") };
    return trackDetail(idParam(request.params.id), range, todayFor(request));
  });

  app.patch<WithId>("/api/tracks/:id", async (request) => {
    const today = todayFor(request);
    const track = await updateTrack(idParam(request.params.id), parse(updateTrackRequest, request.body), today);
    return { track: await presentTrack(track, today) };
  });

  app.put<{ Params: { id: string; day: string } }>("/api/tracks/:id/days/:day", async (request): Promise<TrackDayResult> => {
    const id = idParam(request.params.id);
    const today = todayFor(request);
    const body = parse(markTrackDayRequest, request.body);
    const day = await markDay(id, request.params.day, body, today);
    return { day, track: await presentTrack(await findTrack(id), today) };
  });

  app.post<WithId>("/api/tracks/:id/steps", async (request, reply) => {
    const task = await createStep(idParam(request.params.id), parse(createTrackStepRequest, request.body));
    return reply.code(201).send({ task: (await presentTask(task)) as Task });
  });

  // --- groups: labels you make ---------------------------------------------------------

  app.get("/api/track-groups", async (): Promise<{ groups: TrackGroup[] }> => ({ groups: presentGroups(await listGroups()) }));

  app.post("/api/track-groups", async (request, reply) => {
    const group = await createGroup(parse(createTrackGroupRequest, request.body));
    return reply.code(201).send({ group: presentGroups([group])[0] });
  });

  app.patch<WithId>("/api/track-groups/:id", async (request): Promise<{ group: TrackGroup }> => {
    const group = await updateGroup(idParam(request.params.id), parse(updateTrackGroupRequest, request.body));
    return { group: presentGroups([group])[0]! };
  });

  app.delete<WithId>("/api/track-groups/:id", async (request): Promise<{ groups: TrackGroup[] }> => {
    await deleteGroup(idParam(request.params.id));
    return { groups: presentGroups(await listGroups()) };
  });
}

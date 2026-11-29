import {
  REMINDER_STATUSES,
  SUGGESTION_STATUSES,
  TASK_STATUSES,
  acceptSuggestionRequest,
  acceptSuggestionsRequest,
  answerSuggestionRequest,
  createEventRequest,
  createReminderRequest,
  createTaskRequest,
  updateAccountRequest,
  updateEventRequest,
  updateReminderRequest,
  updateTaskRequest,
  type PushSettings,
  type Reminder,
  type ScheduleItem,
  type SuggestionDecision,
  type SuggestionList,
  type Task,
  type Today,
} from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import { db } from "../../db";
import {
  acknowledgeReminder,
  createEvent,
  createReminder,
  createTask,
  listEvents,
  listReminders,
  listTasks,
  presentEvent,
  presentEvents,
  presentReminder,
  presentReminders,
  presentTask,
  presentTasks,
  updateEvent,
  updateReminder,
  updateTask,
} from "../../domain/actions";
import { acceptSuggestion, acceptSuggestions, answerSuggestion, dismissSuggestion, listSuggestions, reopenSuggestion } from "../../domain/suggestions";
import { isDate, isTimeZone, localDate } from "../../domain/time";
import { today } from "../../domain/today";
import { invalid } from "../../errors";
import { pushSettings } from "../../notify";
import { sessionState } from "../auth";
import { idParam, parseBody } from "../validate";

type WithId = { Params: { id: string } };

function oneOf(value: string | undefined, choices: readonly string[], fallback: string | null): string | null {
  if (value === undefined || value === "") return fallback;
  if (value !== "all" && !choices.includes(value)) throw invalid("That status is not one of the choices.");
  return value;
}

function dateQuery(value: string | undefined, what: string): string | null {
  if (value === undefined || value === "") return null;
  if (!isDate(value)) throw invalid(`${what} is not a date. Write it like 2026-11-30.`);
  return value;
}

export function actionRoutes(app: FastifyInstance): void {
  // --- the inbox ---------------------------------------------------------------------

  app.get<{ Querystring: { status?: string; limit?: string; cursor?: string } }>("/api/suggestions", async (request): Promise<SuggestionList> => {
    const { status, limit, cursor } = request.query;
    return listSuggestions({
      status: oneOf(status, SUGGESTION_STATUSES, "pending")!,
      limit: Number.parseInt(limit ?? "", 10) || undefined,
      cursor: cursor || null,
    });
  });

  // The morning plan in one tap: all of them, or none.
  app.post("/api/suggestions/accept", async (request): Promise<{ decisions: SuggestionDecision[] }> => {
    const body = parseBody(acceptSuggestionsRequest, request.body);
    return { decisions: await acceptSuggestions(body.ids) };
  });

  app.post<WithId>("/api/suggestions/:id/accept", async (request): Promise<SuggestionDecision> => {
    const body = parseBody(acceptSuggestionRequest, request.body);
    return acceptSuggestion(idParam(request.params.id), body.changes ?? {});
  });

  app.post<WithId>("/api/suggestions/:id/dismiss", async (request): Promise<SuggestionDecision> => dismissSuggestion(idParam(request.params.id)));

  app.post<WithId>("/api/suggestions/:id/answer", async (request): Promise<SuggestionDecision> => {
    const body = parseBody(answerSuggestionRequest, request.body);
    return answerSuggestion(idParam(request.params.id), body.value);
  });

  app.post<WithId>("/api/suggestions/:id/reopen", async (request): Promise<SuggestionDecision> => reopenSuggestion(idParam(request.params.id)));

  // --- tasks -------------------------------------------------------------------------

  app.get<{ Querystring: { status?: string } }>("/api/tasks", async (request): Promise<{ tasks: Task[] }> => {
    return { tasks: await presentTasks(await listTasks(oneOf(request.query.status, TASK_STATUSES, "open")!)) };
  });

  app.post("/api/tasks", async (request, reply) => {
    const task = await createTask(parseBody(createTaskRequest, request.body));
    return reply.code(201).send({ task: await presentTask(task) });
  });

  app.patch<WithId>("/api/tasks/:id", async (request): Promise<{ task: Task }> => {
    const task = await updateTask(idParam(request.params.id), parseBody(updateTaskRequest, request.body));
    return { task: await presentTask(task) };
  });

  // --- the schedule ------------------------------------------------------------------

  app.get<{ Querystring: { from?: string; to?: string } }>("/api/events", async (request): Promise<{ events: ScheduleItem[] }> => {
    const from = dateQuery(request.query.from, "The first day");
    const to = dateQuery(request.query.to, "The last day");
    // With no range: from today on, in your own time zone.
    const events = await listEvents({ from: from ?? (to ? null : localDate(new Date(), request.auth.user!.time_zone)), to });
    return { events: await presentEvents(events) };
  });

  app.post("/api/events", async (request, reply) => {
    const event = await createEvent(parseBody(createEventRequest, request.body));
    return reply.code(201).send({ event: await presentEvent(event) });
  });

  app.patch<WithId>("/api/events/:id", async (request): Promise<{ event: ScheduleItem }> => {
    const event = await updateEvent(idParam(request.params.id), parseBody(updateEventRequest, request.body));
    return { event: await presentEvent(event) };
  });

  // --- reminders ---------------------------------------------------------------------

  app.get<{ Querystring: { status?: string } }>("/api/reminders", async (request): Promise<{ reminders: Reminder[] }> => {
    return { reminders: await presentReminders(await listReminders(oneOf(request.query.status, REMINDER_STATUSES, null))) };
  });

  app.post("/api/reminders", async (request, reply) => {
    const reminder = await createReminder(parseBody(createReminderRequest, request.body));
    return reply.code(201).send({ reminder: await presentReminder(reminder) });
  });

  app.patch<WithId>("/api/reminders/:id", async (request): Promise<{ reminder: Reminder }> => {
    const reminder = await updateReminder(idParam(request.params.id), parseBody(updateReminderRequest, request.body));
    return { reminder: await presentReminder(reminder) };
  });

  app.post<WithId>("/api/reminders/:id/acknowledge", async (request): Promise<{ reminder: Reminder }> => {
    return { reminder: await presentReminder(await acknowledgeReminder(idParam(request.params.id))) };
  });

  // --- the day -----------------------------------------------------------------------

  app.get<{ Querystring: { date?: string } }>("/api/today", async (request): Promise<Today> => {
    const zone = request.auth.user!.time_zone;
    return today(dateQuery(request.query.date, "That day") ?? localDate(new Date(), zone), zone);
  });

  // --- account and notifications -----------------------------------------------------

  // The client reports its time zone, so "tomorrow at nine" means your nine.
  // The owner's reminder settings are set here too; null goes back to the
  // server's default, and only the fields sent are changed.
  app.patch("/api/account", async (request, reply) => {
    const body = parseBody(updateAccountRequest, request.body);
    if (body.time_zone !== undefined && !isTimeZone(body.time_zone)) throw invalid("That is not a time zone.");
    const user = await db()
      .updateTable("users")
      .set({
        ...(body.time_zone !== undefined ? { time_zone: body.time_zone } : {}),
        ...(body.reminder_nudge_minutes !== undefined ? { reminder_nudge_minutes: body.reminder_nudge_minutes } : {}),
        ...(body.reminder_max_nudges !== undefined ? { reminder_max_nudges: body.reminder_max_nudges } : {}),
        updated_at: new Date(),
      })
      .where("id", "=", request.auth.user!.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    request.auth.user = user;
    return sessionState(request, reply);
  });

  app.get("/api/push", async (): Promise<PushSettings> => pushSettings());
}

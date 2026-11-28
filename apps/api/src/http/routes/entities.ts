import { ENTITY_KINDS, mergeEntityRequest, updateEntityRequest, type Entity, type EntityList, type EntitySheet, type MentionList } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import { entityMentions, entitySheet, listEntities, mergeEntities, presentEntity, survivor, updateEntity } from "../../domain/entities";
import { invalid } from "../../errors";
import { idParam, parseBody } from "../validate";

// People, places, projects and interests. Extraction writes them; here they are
// read, corrected and merged.

type WithId = { Params: { id: string } };

export function entityRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { kind?: string; q?: string; archived?: string } }>("/api/entities", async (request): Promise<EntityList> => {
    const { kind, q, archived } = request.query;
    if (kind && !(ENTITY_KINDS as readonly string[]).includes(kind)) throw invalid("Choose person, place, project or interest.");
    return { entities: await listEntities({ kind: kind || null, q: q || null, archived: !!archived && archived !== "0" && archived !== "false" }) };
  });

  // The sheet. Asking for one that was merged away answers with the one it became.
  app.get<WithId>("/api/entities/:id", async (request): Promise<EntitySheet> => entitySheet(idParam(request.params.id)));

  app.get<WithId & { Querystring: { cursor?: string } }>("/api/entities/:id/mentions", async (request): Promise<MentionList> => {
    const entity = await survivor(idParam(request.params.id));
    return entityMentions(entity.id, request.query.cursor || null);
  });

  app.patch<WithId>("/api/entities/:id", async (request): Promise<{ entity: Entity }> => {
    return { entity: await updateEntity(idParam(request.params.id), parseBody(updateEntityRequest, request.body)) };
  });

  app.post<WithId>("/api/entities/:id/merge", async (request): Promise<{ entity: Entity }> => {
    const body = parseBody(mergeEntityRequest, request.body);
    const kept = await mergeEntities(idParam(request.params.id), body.into_id);
    return { entity: await presentEntity(kept.id) };
  });
}

import { startImportRequest, type ImportList, type ImportResponse, type StartImportResponse } from "@second-self/shared";
import type { FastifyInstance } from "fastify";
import { findImport, listImports, presentImport, removeImport, requestSave, requestScan, startImport, type ImportRow } from "../../imports/store";
import { redoImport, undoImport } from "../../imports/undo";
import { storage } from "../../storage";
import { idParam, parseBody } from "../validate";
import { baseUrl } from "./uploads";

// Bringing in an old journal (src/imports). The zip goes to storage by the same
// kind of link as any upload; the work is done by jobs, and the client looks
// here for how far they are.

const answer = async (row: ImportRow): Promise<ImportResponse> => ({ import: await presentImport(row) });

type WithId = { Params: { id: string } };

export function importRoutes(app: FastifyInstance): void {
  app.get("/api/imports", async (): Promise<ImportList> => ({ imports: await listImports() }));

  app.post("/api/imports", async (request, reply) => {
    const { filename, byte_size } = parseBody(startImportRequest, request.body);
    const { row, file } = await startImport(filename, byte_size);
    const response: StartImportResponse = { ...(await answer(row)), direct_upload: await storage().uploadTarget(file, baseUrl(request)) };
    return reply.code(201).send(response);
  });

  app.get<WithId>("/api/imports/:id", async (request) => answer(await findImport(idParam(request.params.id))));

  app.delete<WithId>("/api/imports/:id", async (request) => {
    await removeImport(idParam(request.params.id));
    return { removed: true };
  });

  app.post<WithId>("/api/imports/:id/scan", async (request, reply) => reply.code(202).send(await answer(await requestScan(idParam(request.params.id)))));
  app.post<WithId>("/api/imports/:id/save", async (request, reply) => reply.code(202).send(await answer(await requestSave(idParam(request.params.id)))));
  app.post<WithId>("/api/imports/:id/undo", async (request) => answer(await undoImport(idParam(request.params.id))));
  app.post<WithId>("/api/imports/:id/redo", async (request) => answer(await redoImport(idParam(request.params.id))));
}

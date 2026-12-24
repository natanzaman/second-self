import { uploadRequest, type UploadResponse } from "@second-self/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "../../config";
import { randomToken } from "../../crypto";
import { db } from "../../db";
import { MAX_BYTES, UnsupportedUpload, UploadTooLarge, createUpload, signedId } from "../../domain/files";
import { HttpError, invalid, missing, notFound } from "../../errors";
import { storage } from "../../storage";
import { contentDisposition } from "../../storage/disposition";
import { LocalStorage, type UploadToken } from "../../storage/local";

/** Scheme and host as the client sees this server, for links that must be absolute. */
export function baseUrl(request: FastifyRequest): string {
  return config().publicUrl ?? `${request.protocol}://${request.host}`;
}

export function uploadRoutes(app: FastifyInstance): void {
  // Step one of saving a file: the client asks where to put it, then sends the
  // bytes straight to storage. The entry is created from the finished upload.
  app.post("/api/uploads", async (request, reply) => {
    const parsed = uploadRequest.safeParse(request.body ?? {});
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path.join(".") ?? "blob";
      if (field === "blob.byte_size") throw new HttpError(422, "too_large", "That file is empty or larger than 4 GB.");
      throw missing(field);
    }

    try {
      const file = await createUpload(parsed.data.blob);
      const response: UploadResponse = { signed_id: signedId(file), direct_upload: await storage().uploadTarget(file, baseUrl(request)) };
      return reply.code(201).send(response);
    } catch (error) {
      if (error instanceof UnsupportedUpload) throw new HttpError(422, "unsupported", "Only audio, video and image files can be added.");
      if (error instanceof UploadTooLarge) throw new HttpError(422, "too_large", "That file is empty or larger than 4 GB.");
      throw error;
    }
  });

  // Local disk storage only. With an S3-compatible bucket the client talks to
  // the bucket directly and these two routes answer 404.
  app.register(async (scope) => {
    // The body is the file itself, whatever its type: hand the stream to the handler untouched.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_request, payload, done) => done(null, payload));

    scope.put<{ Params: { token: string } }>("/api/uploads/:token", { config: { tokenSigned: true }, bodyLimit: MAX_BYTES + 1024 }, async (request, reply) => {
      const local = storage();
      const token = LocalStorage.readUploadToken(request.params.token);
      if (!(local instanceof LocalStorage) || !token) throw notFound();

      // Raw is sacred: once an upload belongs to an input, its link cannot write over it.
      const file = await db().selectFrom("files").select(["asset_id"]).where("key", "=", token.key).executeTakeFirst();
      if (!file) throw notFound();
      const landed = await local.stat(token.key);
      if (file.asset_id !== null) throw alreadySaved();
      // A client that lost the reply and sends the same file again is told it arrived.
      if (landed?.size === token.size) {
        (request.body as Readable).resume();
        await local.syncFolders(token.key); // the first send may have died before it got to this
        return reply.code(204).send();
      }

      const sent = String(request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (token.type && sent !== token.type) throw invalid("The file's type does not match what was announced.");

      const body = request.body as Readable;
      const target = local.pathFor(token.key);
      const partial = `${target}.${randomToken(6)}.part`;
      await mkdir(path.dirname(target), { recursive: true });
      const md5 = createHash("md5");
      try {
        let received = 0;
        await pipeline(async function* () {
          // The body is left open on an early stop: destroying it would cut the connection before the reply.
          for await (const chunk of body.iterator({ destroyOnReturn: false })) {
            received += (chunk as Buffer).length;
            if (received > token.size) throw wrongSize();
            md5.update(chunk as Buffer);
            yield chunk;
          }
        }, createWriteStream(partial, { flush: true }));

        if ((await stat(partial)).size !== token.size) throw wrongSize();
        if (token.md5 && md5.digest("base64") !== token.md5) throw invalid("The file arrived damaged. Send it again.");
        const placed = (await local.publish(partial, token.key)) || (await replaceLeftover(local, partial, token));
        try {
          await local.syncFolders(token.key);
        } catch (error) {
          if (placed) await takeBack(local, token.key);
          throw error;
        }
      } catch (error) {
        // Let what is still coming drain away, and end the connection after the reply.
        if (!body.readableEnded) {
          reply.header("Connection", "close");
          body.resume();
        }
        throw error;
      } finally {
        await rm(partial, { force: true });
      }
      return reply.code(204).send();
    });
  });

  // A private file, by a signed link that expires in minutes. Supports Range, so audio and video can seek.
  const serve = async (request: FastifyRequest<{ Params: { token: string } }>, reply: FastifyReply) => {
    const local = storage();
    const token = LocalStorage.readFileToken(request.params.token);
    if (!(local instanceof LocalStorage) || !token) throw notFound();
    const stored = await local.stat(token.key);
    if (!stored) throw notFound();

    const type = token.type ?? "application/octet-stream";
    // Only media a browser renders passively is shown inline; anything else downloads.
    const inline = token.disposition === "inline" && /^(audio|video|image)\//.test(type) && !type.includes("svg");
    reply
      .header("Content-Type", type)
      .header("Content-Disposition", contentDisposition(inline ? "inline" : "attachment", token.filename))
      .header("Accept-Ranges", "bytes")
      .header("Cache-Control", "private, no-store");

    const range = parseRange(request.headers.range, stored.size);
    if (range === "invalid") return reply.code(416).header("Content-Range", `bytes */${stored.size}`).send();
    if (range) {
      reply.code(206).header("Content-Range", `bytes ${range.start}-${range.end}/${stored.size}`).header("Content-Length", range.end - range.start + 1);
      return reply.send(await local.read(token.key, range));
    }
    reply.header("Content-Length", stored.size);
    return reply.send(await local.read(token.key));
  };
  app.get("/api/files/:token", { config: { tokenSigned: true } }, serve);
  app.get("/api/files/:token/:filename", { config: { tokenSigned: true } }, serve);
}

const wrongSize = () => invalid("The file is not the size that was announced.");

/**
 * Something already has this file's name. A whole file there came from another
 * send of the same upload and stays (false). A leftover of the wrong size is
 * replaced (true), but only while no entry has the file. The row lock keeps an
 * entry from taking the file, and another send from replacing it, in between.
 */
async function replaceLeftover(local: LocalStorage, partial: string, token: UploadToken): Promise<boolean> {
  return db().transaction().execute(async (trx) => {
    const file = await trx.selectFrom("files").select("asset_id").where("key", "=", token.key).forUpdate().executeTakeFirst();
    if (!file) throw notFound();
    if ((await local.statStrict(token.key))?.size === token.size) return false;
    if (file.asset_id !== null) throw alreadySaved();
    await rename(partial, local.pathFor(token.key));
    return true;
  });
}

/** Removes a file this send just placed but could not make safe, unless an entry took it meanwhile. */
async function takeBack(local: LocalStorage, key: string): Promise<void> {
  await db()
    .transaction()
    .execute(async (trx) => {
      const file = await trx.selectFrom("files").select("asset_id").where("key", "=", key).forUpdate().executeTakeFirst();
      if (file?.asset_id == null) await rm(local.pathFor(key), { force: true });
    })
    .catch(() => undefined); // the sync error is the one to report
}

const alreadySaved = () => new HttpError(409, "already_saved", "That file is already saved and cannot be replaced.");

function parseRange(header: string | undefined, size: number): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const match = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return null;

  let start: number;
  let end: number;
  if (!match[1]) {
    // "bytes=-500": the last 500 bytes.
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

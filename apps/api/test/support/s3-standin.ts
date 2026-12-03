import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A tiny S3-compatible bucket on 127.0.0.1, enough for the AWS SDK and its
// multipart uploader: put, get, head, delete, list (v2) and multipart uploads,
// path-style. Objects live in memory. It keeps a log of every request, and a
// test can make chosen keys refuse writes, the way a bucket with the wrong
// permissions would.

export interface StoredObject {
  body: Buffer;
  lastModified: Date;
}

export class S3StandIn {
  objects = new Map<string, StoredObject>();
  /** Every request, as "METHOD key" (multipart parts as "PART key"). */
  log: string[] = [];
  /** A key for which this answers true is refused with 403 AccessDenied. */
  refuse: (key: string) => boolean = () => false;
  /** A key for which this answers true has its multipart parts refused (403), after the upload was begun. */
  refuseParts: (key: string) => boolean = () => false;
  /** A key for which this answers true cannot be deleted, as under an R2 bucket lock (409 ObjectLockedByBucketPolicy). */
  locked: (key: string) => boolean = () => false;
  /** A key for which this answers true gets no answer at all to a write: the request hangs. */
  hang: (key: string) => boolean = () => false;
  private uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();
  private server: Server | null = null;
  endpoint = "";

  constructor(readonly bucket = "journal-backups") {}

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      void this.handle(request, response).catch((error) => {
        response.statusCode = 500;
        response.end(String((error as Error).message));
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    this.endpoint = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  reset(): void {
    this.objects.clear();
    this.uploads.clear();
    this.log = [];
    this.refuse = () => false;
    this.hang = () => false;
    this.locked = () => false;
    this.refuseParts = () => false;
    this.server?.closeAllConnections();
  }

  /** Keys written by whole-object puts or completed multipart uploads, in order. */
  writes(prefix = ""): string[] {
    return this.log.filter((line) => line.startsWith("WRITE ")).map((line) => line.slice(6)).filter((key) => key.startsWith(prefix));
  }

  /** Multipart uploads begun and neither completed nor aborted. */
  openUploads(): number {
    return this.uploads.size;
  }

  keys(prefix = ""): string[] {
    return [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url!, "http://local");
    const [, bucket, ...rest] = url.pathname.split("/");
    const key = decodeURIComponent(rest.join("/"));
    if ((request.method === "PUT" || request.method === "POST") && this.hang(key)) {
      this.log.push(`HANG ${key}`);
      request.resume();
      return;
    }
    const body = await readBody(request);
    if (bucket !== this.bucket) return error(response, 404, "NoSuchBucket");
    const method = request.method!;
    const query = url.searchParams;

    if (method === "GET" && !key && query.get("list-type") === "2") {
      this.log.push(`LIST ${query.get("prefix") ?? ""}`);
      return this.list(response, query);
    }
    if ((method === "PUT" || method === "POST") && this.refuse(key)) {
      this.log.push(`REFUSED ${key}`);
      return error(response, 403, "AccessDenied");
    }

    if (method === "POST" && query.has("uploads")) {
      const uploadId = randomUUID();
      this.uploads.set(uploadId, { key, parts: new Map() });
      return xml(response, `<InitiateMultipartUploadResult><Bucket>${this.bucket}</Bucket><Key>${escape(key)}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (method === "PUT" && query.has("uploadId") && this.refuseParts(key)) {
      this.log.push(`REFUSED PART ${key}`);
      return error(response, 403, "AccessDenied");
    }
    if (method === "PUT" && query.has("uploadId")) {
      const upload = this.uploads.get(query.get("uploadId")!);
      if (!upload) return error(response, 404, "NoSuchUpload");
      upload.parts.set(Number(query.get("partNumber")), body);
      this.log.push(`PART ${key}`);
      response.setHeader("ETag", `"${randomUUID()}"`);
      return void response.end();
    }
    if (method === "POST" && query.has("uploadId")) {
      const upload = this.uploads.get(query.get("uploadId")!);
      if (!upload) return error(response, 404, "NoSuchUpload");
      const numbers = [...upload.parts.keys()].sort((a, b) => a - b);
      this.objects.set(key, { body: Buffer.concat(numbers.map((number) => upload.parts.get(number)!)), lastModified: new Date() });
      this.uploads.delete(query.get("uploadId")!);
      this.log.push(`WRITE ${key}`);
      return xml(response, `<CompleteMultipartUploadResult><Bucket>${this.bucket}</Bucket><Key>${escape(key)}</Key><ETag>"x"</ETag></CompleteMultipartUploadResult>`);
    }
    if (method === "DELETE" && query.has("uploadId")) {
      this.uploads.delete(query.get("uploadId")!);
      this.log.push(`ABORT ${key}`);
      response.statusCode = 204;
      return void response.end();
    }
    if (method === "PUT") {
      this.objects.set(key, { body, lastModified: new Date() });
      this.log.push(`WRITE ${key}`);
      response.setHeader("ETag", `"${randomUUID()}"`);
      return void response.end();
    }
    if (method === "GET" || method === "HEAD") {
      this.log.push(`${method} ${key}`);
      const object = this.objects.get(key);
      if (!object) return error(response, 404, "NoSuchKey");
      response.setHeader("Content-Length", object.body.length);
      response.setHeader("Last-Modified", object.lastModified.toUTCString());
      return void response.end(method === "GET" ? object.body : undefined);
    }
    if (method === "DELETE" && this.locked(key)) {
      this.log.push(`LOCKED ${key}`);
      return error(response, 409, "ObjectLockedByBucketPolicy");
    }
    if (method === "DELETE") {
      this.log.push(`DELETE ${key}`);
      this.objects.delete(key);
      response.statusCode = 204;
      return void response.end();
    }
    return error(response, 405, "MethodNotAllowed");
  }

  private list(response: ServerResponse, query: URLSearchParams): void {
    const prefix = query.get("prefix") ?? "";
    const max = Number(query.get("max-keys") ?? 1000);
    const after = query.get("continuation-token") ?? query.get("start-after") ?? "";
    const all = this.keys(prefix).filter((key) => key > after);
    const page = all.slice(0, max);
    const truncated = all.length > page.length;
    const contents = page
      .map((key) => {
        const object = this.objects.get(key)!;
        return `<Contents><Key>${escape(key)}</Key><LastModified>${object.lastModified.toISOString()}</LastModified><Size>${object.body.length}</Size><ETag>"x"</ETag><StorageClass>STANDARD</StorageClass></Contents>`;
      })
      .join("");
    xml(
      response,
      `<ListBucketResult><Name>${this.bucket}</Name><Prefix>${escape(prefix)}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${truncated}</IsTruncated>${
        truncated ? `<NextContinuationToken>${escape(page.at(-1)!)}</NextContinuationToken>` : ""
      }${contents}</ListBucketResult>`,
    );
  }
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function xml(response: ServerResponse, body: string): void {
  response.setHeader("Content-Type", "application/xml");
  response.end(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
}

function error(response: ServerResponse, status: number, code: string): void {
  response.statusCode = status;
  xml(response, `<Error><Code>${code}</Code><Message>${code}</Message></Error>`);
}

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

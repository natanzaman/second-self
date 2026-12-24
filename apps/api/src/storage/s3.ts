import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Config } from "../config";
import { contentDisposition } from "./disposition";
import { LINK_SECONDS, assertImportZip, type ByteRange, type ImportZip, type LinkOptions, type Storage, type UploadTarget } from "./index";
import { MissingFile } from "./local";

// Any S3-compatible store (AWS S3, Cloudflare R2, Backblaze B2, MinIO...). The
// browser and the phone talk to the bucket directly, through presigned links.

const UPLOAD_SECONDS = 60 * 60;

export class S3Storage implements Storage {
  readonly name = "s3" as const;
  private client: S3Client;
  private bucket: string;

  constructor(options: Config["storage"]) {
    if (!options.bucket) throw new Error("S3_BUCKET is not set");
    this.bucket = options.bucket;
    this.client = new S3Client({
      region: options.region,
      endpoint: options.endpoint ?? undefined,
      forcePathStyle: options.forcePathStyle,
      credentials:
        options.accessKeyId && options.secretAccessKey
          ? { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey }
          : undefined,
    });
  }

  async uploadTarget(file: { key: string; content_type: string | null; byte_size: number; checksum: string | null }): Promise<UploadTarget> {
    const contentType = file.content_type ?? "application/octet-stream";
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: file.key,
      ContentType: contentType,
      ContentMD5: file.checksum ?? undefined,
    });
    const headers: Record<string, string> = { "Content-Type": contentType };
    if (file.checksum) headers["Content-MD5"] = file.checksum;
    return { url: await getSignedUrl(this.client, command, { expiresIn: UPLOAD_SECONDS }), headers };
  }

  async stat(key: string): Promise<{ size: number } | null> {
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: Number(head.ContentLength ?? 0) };
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404 || (error as Error).name === "NotFound") return null;
      throw error;
    }
  }

  /** `stat` already throws on anything but a missing object. */
  statStrict(key: string): Promise<{ size: number } | null> {
    return this.stat(key);
  }

  async read(key: string, range?: ByteRange): Promise<Readable> {
    const object = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: range ? `bytes=${range.start}-${range.end}` : undefined }),
    );
    if (!object.Body) throw new MissingFile(key);
    return object.Body as Readable;
  }

  async withLocalFile<T>(key: string, work: (path: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "second-self-file-"));
    try {
      const target = path.join(dir, "file");
      await pipeline(await this.read(key), createWriteStream(target));
      return await work(target);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async put(key: string, source: string, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: createReadStream(source),
        ContentLength: (await stat(source)).size,
        ContentType: contentType,
      }),
    );
  }

  async discardIncomplete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async discardImportZip(file: ImportZip): Promise<void> {
    assertImportZip(file);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: file.key }));
  }

  async freeBytes(): Promise<null> {
    return null;
  }

  async link(key: string, options: LinkOptions): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentType: options.contentType ?? undefined,
      ResponseContentDisposition: contentDisposition(options.disposition, options.filename),
    });
    return getSignedUrl(this.client, command, { expiresIn: options.expiresIn ?? LINK_SECONDS });
  }
}

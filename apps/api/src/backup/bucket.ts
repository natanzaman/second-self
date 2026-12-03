import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { PassThrough, type Readable } from "node:stream";
import type { BackupBucketSettings } from "../config";

// The bucket backups go to: any S3-compatible store, through the AWS SDK the
// storage driver already uses (src/storage/s3.ts). Uploads go through the
// SDK's multipart uploader (@aws-sdk/lib-storage), which takes a stream of
// unknown length, as an encrypted dump is, and holds one part at a time.

/** 8 MiB parts, one in flight: the upload's memory stays near 16 MB however big the file. */
export const PART_SIZE = 8 * 1024 * 1024;

/**
 * No request waits forever (@smithy/node-http-handler's options): 30 seconds to
 * connect, two minutes of a silent socket, and ten minutes for any one request
 * and its answer (one 8 MiB part, at worst over a slow link). A request that
 * times out is retried by the SDK, then fails.
 */
const CONNECTION_TIMEOUT_MS = 30_000;
const SOCKET_TIMEOUT_MS = 2 * 60_000;
const REQUEST_TIMEOUT_MS = 10 * 60_000;

export interface BucketObject {
  key: string;
  size: number;
}

export interface BackupBucket {
  /** Where the bucket is: with `name`, what a manifest row belongs to. */
  readonly endpoint: string;
  readonly name: string;
  /** Streams `body` to `key` and resolves with the bytes written once the object is whole. Aborting `signal` gives it up. */
  upload(key: string, body: Readable, signal?: AbortSignal): Promise<number>;
  list(prefix: string, signal?: AbortSignal): Promise<BucketObject[]>;
  download(key: string, signal?: AbortSignal): Promise<Readable>;
  remove(key: string, signal?: AbortSignal): Promise<void>;
}

export class S3BackupBucket implements BackupBucket {
  readonly endpoint: string;
  readonly name: string;
  private client: S3Client;

  constructor(settings: BackupBucketSettings, options: { requestTimeoutMs?: number } = {}) {
    this.endpoint = settings.endpoint;
    this.name = settings.bucket;
    this.client = new S3Client({
      region: settings.region,
      endpoint: settings.endpoint,
      forcePathStyle: settings.forcePathStyle,
      credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
      // Only the checksums an operation requires. R2's documentation does not
      // list the SDK's newer default checksum headers for uploads; age's
      // authenticated chunks catch any corruption at restore.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      requestHandler: {
        connectionTimeout: CONNECTION_TIMEOUT_MS,
        socketTimeout: Math.min(SOCKET_TIMEOUT_MS, options.requestTimeoutMs ?? SOCKET_TIMEOUT_MS),
        requestTimeout: options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
        throwOnRequestTimeout: true,
      },
    });
  }

  async upload(key: string, body: Readable, signal?: AbortSignal): Promise<number> {
    let bytes = 0;
    const counted = new PassThrough();
    counted.on("data", (chunk: Buffer) => (bytes += chunk.length));
    // A failing source must fail the upload, not leave it waiting.
    body.on("error", (error) => counted.destroy(error));
    body.pipe(counted);
    const upload = new Upload({
      client: this.client,
      params: { Bucket: this.name, Key: key, Body: counted, ContentType: "application/octet-stream" },
      queueSize: 1,
      partSize: PART_SIZE,
      leavePartsOnError: false,
    });
    const stop = () => {
      void upload.abort().catch(() => undefined);
      body.destroy();
      counted.destroy();
    };
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await upload.done();
      return bytes;
    } catch (error) {
      // Nothing reads the source any more: let go of it (a file, pg_dump's output).
      body.destroy();
      counted.destroy();
      throw error;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  async list(prefix: string, signal?: AbortSignal): Promise<BucketObject[]> {
    const objects: BucketObject[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({ Bucket: this.name, Prefix: prefix, ContinuationToken: token }), { abortSignal: signal });
      for (const object of page.Contents ?? []) if (object.Key) objects.push({ key: object.Key, size: Number(object.Size ?? 0) });
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return objects;
  }

  async download(key: string, signal?: AbortSignal): Promise<Readable> {
    const object = await this.client.send(new GetObjectCommand({ Bucket: this.name, Key: key }), { abortSignal: signal });
    if (!object.Body) throw new Error(`The backup object ${key} is empty`);
    return object.Body as Readable;
  }

  async remove(key: string, signal?: AbortSignal): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.name, Key: key }), { abortSignal: signal });
  }
}

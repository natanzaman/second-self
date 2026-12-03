import { Decrypter, Encrypter } from "age-encryption";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

// age encryption as Node streams, through the maintained TypeScript
// implementation (age-encryption on npm, by the author of age). It encrypts in
// 64 KiB chunks as the bytes arrive, so a file of any size passes through in a
// small, fixed amount of memory. The server only ever holds the public key.

export async function encryptStream(input: Readable, recipient: string): Promise<Readable> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  const output = await encrypter.encrypt(Readable.toWeb(input) as unknown as ReadableStream<Uint8Array>);
  return Readable.fromWeb(output as unknown as WebReadableStream<Uint8Array>);
}

/** The identities in an age identity file (age-keygen's output): every AGE-SECRET-KEY- line. */
export function identitiesIn(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("AGE-SECRET-KEY-"));
}

export async function decryptStream(input: Readable, identity: string | string[]): Promise<Readable> {
  const decrypter = new Decrypter();
  for (const one of Array.isArray(identity) ? identity : [identity]) decrypter.addIdentity(one);
  const output = await decrypter.decrypt(Readable.toWeb(input) as unknown as ReadableStream<Uint8Array>);
  return Readable.fromWeb(output as unknown as WebReadableStream<Uint8Array>);
}

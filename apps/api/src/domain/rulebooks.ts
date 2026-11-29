import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { apiRoot } from "../config";
import { db, json, type Db } from "../db";
import type { Rulebook } from "../db/schema";
import { notFound } from "../errors";

// The versioned instructions for one pipeline pass. A version, once written,
// never changes: to change a rule, add a new version file and bump the number.
//
// The files in rulebooks/ are the source; `syncRulebooks` mirrors them into the
// database so every pipeline run can point at the exact rules it used.

/** A rulebook version that is already on record was edited. */
export class RulebookChanged extends Error {}

export function rulebookDirectory(): string {
  return path.join(apiRoot(), "rulebooks");
}

export async function syncRulebooks(directory = rulebookDirectory(), conn: Db = db()): Promise<void> {
  const files: { pass: string; version: number; file: string }[] = [];
  for (const pass of readdirSync(directory, { withFileTypes: true })) {
    if (!pass.isDirectory()) continue;
    for (const name of readdirSync(path.join(directory, pass.name))) {
      const match = name.match(/^v(\d+)\.yml$/);
      if (match) files.push({ pass: pass.name, version: Number(match[1]), file: path.join(directory, pass.name, name) });
    }
  }
  files.sort((a, b) => a.file.localeCompare(b.file));

  await conn.transaction().execute(async (tx) => {
    for (const { pass, version, file } of files) {
      const source = readFileSync(file, "utf8");
      const data = (parse(source) ?? {}) as { instructions?: string; params?: Record<string, unknown>; notes?: string };
      const checksum = createHash("sha256").update(source).digest("hex");
      const existing = await tx.selectFrom("rulebooks").selectAll().where("pass", "=", pass).where("version", "=", version).executeTakeFirst();

      if (existing && existing.checksum !== checksum) {
        throw new RulebookChanged(`${pass} v${version} was edited after it was used. Add v${version + 1} instead.`);
      }
      if (existing) continue;
      if (data.instructions === undefined) throw new Error(`${file} has no instructions`);

      await tx
        .insertInto("rulebooks")
        .values({ pass, version, instructions: String(data.instructions).trim(), params: json(data.params ?? {}), notes: data.notes ?? null, checksum })
        .execute();
    }

    // The newest version of each pass is the active one.
    const passes = await tx.selectFrom("rulebooks").select("pass").distinct().execute();
    for (const { pass } of passes) {
      const latest = await tx.selectFrom("rulebooks").select((eb) => eb.fn.max("version").as("version")).where("pass", "=", pass).executeTakeFirstOrThrow();
      await tx.updateTable("rulebooks").set({ active: false }).where("pass", "=", pass).where("version", "!=", latest.version).execute();
      await tx.updateTable("rulebooks").set({ active: true }).where("pass", "=", pass).where("version", "=", latest.version).execute();
    }
  });
}

export async function currentRulebook(pass: string, conn: Db = db()): Promise<Rulebook> {
  const find = () => conn.selectFrom("rulebooks").selectAll().where("pass", "=", pass).where("active", "=", true).executeTakeFirst();
  let rulebook = await find();
  if (!rulebook) {
    await syncRulebooks();
    rulebook = await find();
  }
  if (!rulebook) throw notFound();
  return rulebook;
}

/** A specific version of a pass's rulebook, or the active one. */
export async function fetchRulebook(pass: string, version?: number | null, conn: Db = db()): Promise<Rulebook> {
  if (!version) return currentRulebook(pass, conn);
  const rulebook = await conn.selectFrom("rulebooks").selectAll().where("pass", "=", pass).where("version", "=", version).executeTakeFirst();
  if (!rulebook) throw notFound();
  return rulebook;
}

export function rulebookLabel(rulebook: Pick<Rulebook, "pass" | "version">): string {
  return `${rulebook.pass}@${rulebook.version}`;
}

export function param<T>(rulebook: Pick<Rulebook, "params">, key: string, fallback: T): T {
  const value = rulebook.params[key];
  return value === undefined || value === null ? fallback : (value as T);
}

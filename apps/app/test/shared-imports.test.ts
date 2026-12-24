/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The root of @second-self/shared carries the request schemas, and with them
// all of zod: half a megabyte of script the app never runs. So the app takes
// only types from it, and its run-time values from @second-self/shared/values.

const APP = path.join(import.meta.dirname, "../src");
const VALUES = path.join(import.meta.dirname, "../../../packages/shared/src/values.ts");

/** What a file loads at run time. Only `import type` and `export type` count as types: a mixed import is a value import. */
function runtimeImports(source: string, name = "file.tsx"): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) found.push((node.moduleSpecifier as ts.StringLiteral).text);
    if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier) found.push((node.moduleSpecifier as ts.StringLiteral).text);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === "require")) {
      const [target] = node.arguments;
      if (target && ts.isStringLiteralLike(target)) found.push(target.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true));
  return found;
}

describe("what the app takes from the shared package", () => {
  it("reads imports the way this check needs", () => {
    const from = (what: string) => runtimeImports(`${what} "@second-self/shared";`);
    expect(from("import type { Track } from")).toEqual([]);
    expect(from("export type { Track } from")).toEqual([]);
    for (const what of ["import { TRACK_KINDS } from", "import { TRACK_KINDS, type Track } from", "import * as shared from", "import", "export * from"]) {
      expect([what, from(what)]).toEqual([what, ["@second-self/shared"]]);
    }
    expect(runtimeImports('const a = import("@second-self/shared"); const b = require("@second-self/shared");')).toHaveLength(2);
  });

  it("is only types from the root", () => {
    const files = readdirSync(APP, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file));
    expect(files.length).toBeGreaterThan(50);
    const wrong = files.filter((file) => runtimeImports(readFileSync(path.join(APP, file), "utf8"), file).includes("@second-self/shared"));
    expect(wrong, "import values from @second-self/shared/values, and types with `import type`").toEqual([]);
  });

  it("is values that never load zod, or any other package", () => {
    const seen = new Set<string>();
    const packages: string[] = [];
    const walk = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const target of runtimeImports(readFileSync(file, "utf8"), file)) {
        if (target.startsWith(".")) walk(path.resolve(path.dirname(file), `${target}.ts`));
        else packages.push(`${path.basename(file)}: ${target}`);
      }
    };
    walk(VALUES);
    expect(packages).toEqual([]);
  });
});

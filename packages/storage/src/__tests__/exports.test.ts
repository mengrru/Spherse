import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const sorted = (names: string[]): string[] => [...names].sort();

const ENTRY_MODULES = {
  ".": () => import("../index.js"),
  "/node": () => import("../node/index.js"),
  "/opfs": () => import("../opfs/index.js"),
};

const exportedSubpaths = (): string[] => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    exports: Record<string, unknown>;
  };
  return Object.keys(pkg.exports)
    .filter((key) => key !== "./package.json")
    .map((key) => (key === "." ? key : key.slice(1)));
};

function entrySurface(entry: URL): { values: string[]; types: string[] } {
  const file = ts.createSourceFile(entry.pathname, readFileSync(entry, "utf8"), ts.ScriptTarget.ES2022, true);
  const values = new Set<string>();
  const types = new Set<string>();
  const add = (name: string, typeOnly: boolean): void => {
    (typeOnly ? types : values).add(name);
  };
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) {
        throw new Error(`unsupported export form in ${entry.pathname}`);
      }
      for (const element of statement.exportClause.elements) {
        add((element.propertyName ?? element.name).text, statement.isTypeOnly || element.isTypeOnly);
      }
      continue;
    }
    const exported =
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) add(declaration.name.getText(file), false);
    } else if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
      add(statement.name.text, true);
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      add(statement.name.text, false);
    } else {
      throw new Error(`unsupported exported statement in ${entry.pathname}`);
    }
  }
  return { values: sorted([...values]), types: sorted([...types]) };
}

describe("@spherse/storage package entries", () => {
  it("snapshots exactly the runtime entries that package.json exports", () => {
    expect(sorted(Object.keys(ENTRY_MODULES))).toEqual(sorted(exportedSubpaths()));
    for (const load of Object.values(ENTRY_MODULES)) {
      expect(typeof load()).toBe("object");
    }
  });

  it("root entry exposes the storage contract and error primitives", async () => {
    const root = await import("../index.js");
    expect(Object.keys(root).sort()).toEqual(sorted(["ConflictError", "isMissingFileError"]));
    expect(entrySurface(new URL("../index.ts", import.meta.url))).toEqual({
      values: sorted(["ConflictError", "isMissingFileError"]),
      types: sorted([
        "FsAppendOptions",
        "FsEntry",
        "FsPort",
        "FsPortCapabilities",
        "FsStat",
        "FsWatchEvent",
        "FsWatchEventKind",
      ]),
    });
    expect(root.isMissingFileError({ code: "ENOENT" })).toBe(true);
    expect(root.isMissingFileError({ name: "NotFoundError" })).toBe(true);
    expect(root.isMissingFileError({ name: "AbortError" })).toBe(false);
    const conflict = new root.ConflictError("boom");
    expect(conflict).toBeInstanceOf(Error);
    expect(conflict.name).toBe("ConflictError");
  });

  it("/opfs entry exposes OpfsFsPort and slice option types", async () => {
    const opfs = await import("../opfs/index.js");
    expect(Object.keys(opfs).sort()).toEqual(["OpfsFsPort"]);
    expect(entrySurface(new URL("../opfs/index.ts", import.meta.url))).toEqual({
      values: ["OpfsFsPort"],
      types: sorted(["OpfsFileSliceResult", "OpfsFsPortOptions", "OpfsSliceSelector"]),
    });
  });

  it("/node entry exposes NodeFsPort", async () => {
    const node = await import("../node/index.js");
    expect(Object.keys(node).sort()).toEqual(["NodeFsPort"]);
    expect(entrySurface(new URL("../node/index.ts", import.meta.url))).toEqual({
      values: ["NodeFsPort"],
      types: [],
    });
  });
});

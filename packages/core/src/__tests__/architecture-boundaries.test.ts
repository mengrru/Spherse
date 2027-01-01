import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const CORE_SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ALLOWED_PLUGIN_SERVICE_VALUE_IMPORTS = new Set([
  "services/session/with-approval.ts",
  "services/access/file-tool-deps.ts",
  "services/session/attachments/image-processor.ts",
  "services/session/attachments/file-processor.ts",
]);

interface ImportEdge {
  readonly from: string;
  readonly target: string;
  readonly typeOnly: boolean;
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function toPosixRel(absPath: string): string {
  return path.relative(CORE_SRC_ROOT, absPath).split(path.sep).join("/");
}

function resolveRelativeTarget(fromAbs: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const resolved = path.resolve(path.dirname(fromAbs), specifier);
  const rel = toPosixRel(resolved);
  return rel.replace(/\.js$/, ".ts");
}

function isTypeOnlyImportDeclaration(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  if (!clause.namedBindings) return false;
  if (ts.isNamespaceImport(clause.namedBindings)) return false;
  return (
    clause.namedBindings.elements.length > 0 &&
    clause.namedBindings.elements.every((el) => el.isTypeOnly)
  );
}

function extractRelativeImports(absFile: string): ImportEdge[] {
  const source = ts.createSourceFile(
    absFile,
    readFileSync(absFile, "utf8"),
    ts.ScriptTarget.ES2022,
    true,
  );
  const from = toPosixRel(absFile);
  const edges: ImportEdge[] = [];

  for (const stmt of source.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const target = resolveRelativeTarget(absFile, stmt.moduleSpecifier.text);
      if (target) {
        edges.push({ from, target, typeOnly: isTypeOnlyImportDeclaration(stmt) });
      }
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const target = resolveRelativeTarget(absFile, stmt.moduleSpecifier.text);
      if (target) {
        const typeOnly =
          stmt.isTypeOnly ||
          (stmt.exportClause !== undefined &&
            ts.isNamedExports(stmt.exportClause) &&
            stmt.exportClause.elements.length > 0 &&
            stmt.exportClause.elements.every((el) => el.isTypeOnly));
        edges.push({ from, target, typeOnly });
      }
    }
  }

  return edges;
}

function allCoreEdges(): ImportEdge[] {
  return collectTsFiles(CORE_SRC_ROOT).flatMap(extractRelativeImports);
}

function pluginDirOf(relPath: string): string | null {
  const parts = relPath.split("/");
  if (parts[0] !== "plugins" || parts.length < 3) return null;
  return parts[1];
}

describe("core architecture boundaries", () => {
  const edges = allCoreEdges();

  it("forbids cross-plugin imports between plugins/*", () => {
    const violations = edges.filter((edge) => {
      const fromPlugin = pluginDirOf(edge.from);
      const targetPlugin = pluginDirOf(edge.target);
      return fromPlugin !== null && targetPlugin !== null && fromPlugin !== targetPlugin;
    });
    expect(violations).toEqual([]);
  });

  it("forbids services/, bridge/, store/, and utils/ from importing plugins/", () => {
    const restrictedPrefixes = ["services/", "bridge/", "store/", "utils/"];
    const violations = edges.filter(
      (edge) =>
        restrictedPrefixes.some((prefix) => edge.from.startsWith(prefix)) &&
        edge.target.startsWith("plugins/"),
    );
    expect(violations).toEqual([]);
  });

  it("forbids utils/ from importing services/, bridge/, or host/", () => {
    const forbiddenTargets = ["services/", "bridge/", "host/"];
    const violations = edges.filter(
      (edge) =>
        edge.from.startsWith("utils/") &&
        forbiddenTargets.some((prefix) => edge.target.startsWith(prefix)),
    );
    expect(violations).toEqual([]);
  });

  it("forbids services/project/ from importing upper services/{session,sessions,agents}/", () => {
    const forbiddenTargets = ["services/session/", "services/sessions/", "services/agents/"];
    const violations = edges.filter(
      (edge) =>
        edge.from.startsWith("services/project/") &&
        forbiddenTargets.some((prefix) => edge.target.startsWith(prefix)),
    );
    expect(violations).toEqual([]);
  });

  it("restricts runtime value imports from services/ inside plugins/ to the documented helper allowlist", () => {
    const violations = edges.filter(
      (edge) =>
        edge.from.startsWith("plugins/") &&
        edge.target.startsWith("services/") &&
        !edge.typeOnly &&
        !ALLOWED_PLUGIN_SERVICE_VALUE_IMPORTS.has(edge.target),
    );
    expect(violations).toEqual([]);
  });
});

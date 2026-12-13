import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const SKIP_DIRS_ANY_DEPTH = new Set([
  "node_modules",
  "dist",
  "release",
  "coverage",
  "test-results",
  ".vitest-attachments",
  ".turbo",
  ".git",
]);

const SKIP_ROOT_DIRS = new Set(["public", "resources", "build", "templates", "skills"]);

const JS_TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const CSS_DEV_ONLY_ALLOWED = new Set(["tailwindcss"]);

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function toPosix(p) {
  return p.split("\\").join("/");
}

function stripSpecifierQuery(rawSpec) {
  return rawSpec.split(/[?#]/, 1)[0];
}

export function isNodeBuiltinSpecifier(rawSpec) {
  if (!rawSpec || typeof rawSpec !== "string") return false;
  const clean = stripSpecifierQuery(rawSpec);
  if (!clean || clean.startsWith(".") || clean.startsWith("/")) return false;
  return isBuiltin(clean);
}

export function extractPackageName(rawSpec) {
  if (!rawSpec || typeof rawSpec !== "string") return null;
  const clean = stripSpecifierQuery(rawSpec).trim();
  if (
    !clean ||
    clean.startsWith(".") ||
    clean.startsWith("/") ||
    clean.startsWith("@/") ||
    clean.startsWith("#") ||
    clean.startsWith("virtual:") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)
  ) {
    return null;
  }
  if (isBuiltin(clean)) return null;
  const parts = clean.split("/");
  if (clean.startsWith("@")) {
    if (parts.length < 2 || !parts[1]) return null;
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

export function typesPackageNameFor(pkgName) {
  if (pkgName.startsWith("@")) {
    const [scope, name] = pkgName.slice(1).split("/");
    return `@types/${scope}__${name}`;
  }
  return `@types/${pkgName}`;
}

export function parseEngineMinMajor(range) {
  if (typeof range !== "string") return null;
  const match = /\b(\d+)(?:\.\d+)?(?:\.\d+)?\b/.exec(range);
  return match ? Number(match[1]) : null;
}

export function parseMaxTypesNodeMajor(range) {
  if (typeof range !== "string") return null;
  const trimmed = range.trim();
  if (!trimmed || /\s|\|\||[<>]|\*$/.test(trimmed)) {
    const starOnly = /^(\d+)\.\*$/.exec(trimmed);
    if (starOnly) return Number(starOnly[1]);
    const minorStar = /^(\d+)\.\d+\.\*$/.exec(trimmed);
    if (minorStar) return Number(minorStar[1]);
    return null;
  }
  const patterns = [
    /^\^(\d+)(?:\.\d+(?:\.\d+(?:-[0-9A-Za-z.-]+)?)?)?$/,
    /^~(\d+)(?:\.\d+(?:\.\d+(?:-[0-9A-Za-z.-]+)?)?)?$/,
    /^(\d+)\.(?:[xX]|\d+(?:\.(?:[xX]|\d+(?:-[0-9A-Za-z.-]+)?))?)$/,
    /^(\d+)$/,
  ];
  for (const rx of patterns) {
    const m = rx.exec(trimmed);
    if (m) return Number(m[1]);
  }
  return null;
}

export function parseNvmrcMajor(content) {
  if (typeof content !== "string") return null;
  const trimmed = content.trim();
  const m = /^v?(\d+)(?:\.\d+){0,2}$/.exec(trimmed);
  return m ? Number(m[1]) : null;
}

export function classifyWorkspaceFile(relPosix) {
  if (
    relPosix.startsWith("__tests__/") ||
    relPosix.includes("/__tests__/") ||
    relPosix.startsWith("src/test/") ||
    relPosix.startsWith("e2e/") ||
    relPosix.includes("/e2e/") ||
    relPosix.startsWith("scripts/") ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relPosix) ||
    /^(?:vite|vitest|playwright|electron\.vite|eslint)\.config\.[cm]?[jt]s$/.test(relPosix) ||
    /^vitest\.setup\.[cm]?[jt]s$/.test(relPosix) ||
    /(?:^|\/)vite-env\.d\.ts$/.test(relPosix)
  ) {
    return "dev";
  }
  return "prod";
}

function isImportDeclarationTypeOnly(node) {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) return false;
  return bindings.elements.length > 0 && bindings.elements.every((el) => el.isTypeOnly);
}

function isExportDeclarationTypeOnly(node) {
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  if (!clause || !ts.isNamedExports(clause)) return false;
  return clause.elements.length > 0 && clause.elements.every((el) => el.isTypeOnly);
}

export function extractTsSpecifiers(filePath, content) {
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, false);
  const imports = [];
  let usesNodeBuiltin = false;

  function record(spec, isTypeOnly) {
    if (isNodeBuiltinSpecifier(spec)) {
      usesNodeBuiltin = true;
      return;
    }
    const pkg = extractPackageName(spec);
    if (pkg) {
      imports.push({ pkg, spec, isTypeOnly, isCss: false });
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      record(node.moduleSpecifier.text, isImportDeclarationTypeOnly(node));
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier.text, isExportDeclarationTypeOnly(node));
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteral(node.arguments[0])) {
      const arg = node.arguments[0].text;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        record(arg, false);
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
        record(arg, false);
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        const expr = node.expression.expression;
        const prop = node.expression.name.text;
        if (ts.isIdentifier(expr) && expr.text === "require" && prop === "resolve") {
          record(arg, false);
        } else if (
          ts.isMetaProperty(expr) &&
          expr.keywordToken === ts.SyntaxKind.ImportKeyword &&
          expr.name.text === "meta" &&
          prop === "resolve"
        ) {
          record(arg, false);
        } else if (
          ts.isIdentifier(expr) &&
          expr.text === "vi" &&
          (prop === "mock" || prop === "doMock" || prop === "importActual" || prop === "importMock")
        ) {
          record(arg, false);
        }
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      record(node.argument.literal.text, true);
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return { imports, usesNodeBuiltin };
}

export function extractCssSpecifiers(content) {
  const stripped = content.replace(/\/\*[\s\S]*?\*\//g, "");
  const imports = [];
  const rx = /@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)|"([^"]+)"|'([^']+)')/g;
  for (const match of stripped.matchAll(rx)) {
    const spec = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5];
    const pkg = extractPackageName(spec);
    if (pkg) {
      imports.push({ pkg, spec, isTypeOnly: false, isCss: true });
    }
  }
  return imports;
}

function walkWorkspaceFiles(dir, rootPkgDir = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS_ANY_DEPTH.has(entry.name)) continue;
    if (dir === rootPkgDir && SKIP_ROOT_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkWorkspaceFiles(full, rootPkgDir, out);
    } else if (entry.isFile()) {
      const ext = extname(entry.name);
      if (JS_TS_EXTS.has(ext) || ext === ".css") {
        out.push(full);
      }
    }
  }
  return out;
}

function normalizeFsPath(filePath) {
  const resolved = resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function getTsconfigIncludedFiles(pkgDir) {
  const included = new Set();
  for (const entry of readdirSync(pkgDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^tsconfig(?:\.[^.]+)?\.json$/.test(entry.name)) continue;
    const configPath = join(pkgDir, entry.name);
    const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
    if (readResult.error) continue;
    const parsed = ts.parseJsonConfigFileContent(readResult.config, ts.sys, pkgDir, undefined, configPath);
    for (const fileName of parsed.fileNames) {
      included.add(normalizeFsPath(fileName));
    }
  }
  return included;
}

function isAllowedInDevOnlyForProd(pkgName, relPosix, imp) {
  if (imp.isCss && CSS_DEV_ONLY_ALLOWED.has(imp.pkg)) return true;
  if (pkgName === "@spherse/desktop") {
    if (imp.pkg === "electron") return true;
    if (relPosix.startsWith("src/")) return true;
  }
  return false;
}

function checkInternalDag(workspaces, errors) {
  const indexByName = new Map(workspaces.map((w, i) => [w.pkg.name, i]));
  const adj = new Map();

  for (const ws of workspaces) {
    const edges = [];
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      for (const depName of Object.keys(ws.pkg[field] ?? {})) {
        if (depName !== ws.pkg.name && indexByName.has(depName)) {
          edges.push({ depName, field });
        }
      }
    }
    adj.set(ws.pkg.name, edges);
  }

  const state = new Map();
  let hasCycle = false;

  function dfs(name, stack) {
    state.set(name, 1);
    for (const { depName } of adj.get(name) ?? []) {
      const s = state.get(depName) ?? 0;
      if (s === 1) {
        hasCycle = true;
        const start = stack.indexOf(depName);
        const cycle = [...stack.slice(start), name, depName].join(" -> ");
        errors.push({
          rule: "dag-cycle",
          packageName: name,
          message: `Circular internal workspace dependency: ${cycle}`,
        });
      } else if (s === 0) {
        dfs(depName, [...stack, name]);
      }
    }
    state.set(name, 2);
  }

  for (const ws of workspaces) {
    if ((state.get(ws.pkg.name) ?? 0) === 0) {
      dfs(ws.pkg.name, []);
    }
  }

  if (!hasCycle) {
    for (const ws of workspaces) {
      const myIdx = indexByName.get(ws.pkg.name);
      for (const { depName, field } of adj.get(ws.pkg.name) ?? []) {
        const depIdx = indexByName.get(depName);
        if (depIdx >= myIdx) {
          errors.push({
            rule: "workspace-order",
            packageName: ws.pkg.name,
            message: `Root workspaces order violation: ${ws.pkg.name} (#${myIdx}) depends (${field}) on ${depName} (#${depIdx}); ${depName} must appear before ${ws.pkg.name}`,
          });
        }
      }
    }
  }
}

function collectRootFiles(rootDir) {
  const files = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isFile() && /^eslint\.config\.[cm]?[jt]s$/.test(entry.name)) {
      files.push(join(rootDir, entry.name));
    }
  }
  const scriptsDir = join(rootDir, "scripts");
  if (existsSync(scriptsDir)) {
    walkWorkspaceFiles(scriptsDir, scriptsDir, files);
  }
  return files;
}

export function checkWorkspaceDeps(rootDir) {
  const resolvedRoot = resolve(rootDir);
  const rootPkg = readJson(join(resolvedRoot, "package.json"));
  const workspaceRelDirs = rootPkg.workspaces ?? [];
  const workspaces = workspaceRelDirs.map((relDir) => {
    const dir = resolve(resolvedRoot, relDir);
    const pkg = readJson(join(dir, "package.json"));
    return { relDir: toPosix(relDir), dir, pkg };
  });

  const internalNames = new Set(workspaces.map((w) => w.pkg.name));
  const errors = [];

  const allVersions = new Map();
  function recordVersions(ownerName, pkg) {
    for (const field of DEP_FIELDS) {
      for (const [depName, range] of Object.entries(pkg[field] ?? {})) {
        if (internalNames.has(depName) && range !== "*") {
          errors.push({
            rule: "internal-version",
            packageName: ownerName,
            message: `Internal dependency ${depName} in ${ownerName} (${field}) must use "*" instead of "${range}"`,
          });
        }
        if (!allVersions.has(depName)) allVersions.set(depName, new Map());
        const versions = allVersions.get(depName);
        if (!versions.has(range)) versions.set(range, []);
        versions.get(range).push(`${ownerName} (${field})`);
      }
    }
  }

  recordVersions("<root>", rootPkg);
  for (const ws of workspaces) {
    recordVersions(ws.pkg.name, ws.pkg);
  }

  for (const [depName, versions] of [...allVersions.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (versions.size > 1) {
      const detail = [...versions.entries()].map(([ver, where]) => `${ver} [${where.join(", ")}]`).join("; ");
      errors.push({
        rule: "version-divergence",
        packageName: depName,
        message: `Version divergence for ${depName}: ${detail}`,
      });
    }
  }

  const engineMajor = parseEngineMinMajor(rootPkg.engines?.node);
  if (engineMajor === null) {
    errors.push({
      rule: "types-node",
      packageName: "<root>",
      message: `Root package.json is missing a parseable engines.node field`,
    });
  } else {
    const nvmrcPath = join(resolvedRoot, ".nvmrc");
    if (!existsSync(nvmrcPath)) {
      errors.push({
        rule: "types-node",
        packageName: "<root>",
        message: `Missing root .nvmrc matching engines.node (${rootPkg.engines.node})`,
      });
    } else {
      const nvmrcMajor = parseNvmrcMajor(readFileSync(nvmrcPath, "utf8"));
      if (nvmrcMajor !== engineMajor) {
        errors.push({
          rule: "types-node",
          packageName: "<root>",
          message: `Root .nvmrc major (${nvmrcMajor ?? "unparseable"}) does not match engines.node major (${engineMajor})`,
        });
      }
    }

    const typesNodeMap = allVersions.get("@types/node");
    if (typesNodeMap) {
      for (const [range, where] of typesNodeMap) {
        const major = parseMaxTypesNodeMajor(range);
        if (major === null) {
          errors.push({
            rule: "types-node",
            packageName: "@types/node",
            message: `@types/node range "${range}" (${where.join(", ")}) must be an upper-bounded single-major range <= ${engineMajor}`,
          });
        } else if (major > engineMajor) {
          errors.push({
            rule: "types-node",
            packageName: "@types/node",
            message: `@types/node major ${major} ("${range}" in ${where.join(", ")}) exceeds engines.node major ${engineMajor}`,
          });
        }
      }
    }
  }

  function validatePackageFiles(ownerName, pkgDir, pkgJson, files, isRoot) {
    const deps = new Set(Object.keys(pkgJson.dependencies ?? {}));
    const devDeps = new Set(Object.keys(pkgJson.devDependencies ?? {}));
    const peerDeps = new Set(Object.keys(pkgJson.peerDependencies ?? {}));
    const optDeps = new Set(Object.keys(pkgJson.optionalDependencies ?? {}));
    const allDeclared = new Set([...deps, ...devDeps, ...peerDeps, ...optDeps]);

    const tsconfigIncluded = isRoot ? new Set() : getTsconfigIncludedFiles(pkgDir);
    const nodeBuiltinTypecheckFiles = [];
    const seenErrors = new Set();

    function pushUnique(rule, key, message) {
      const id = `${rule}:${key}`;
      if (seenErrors.has(id)) return;
      seenErrors.add(id);
      errors.push({ rule, packageName: ownerName, message });
    }

    for (const filePath of files) {
      const relPosix = toPosix(relative(pkgDir, filePath));
      const ext = extname(filePath);
      const role = isRoot ? "dev" : classifyWorkspaceFile(relPosix);
      const content = readFileSync(filePath, "utf8");

      let imps = [];
      let usesNodeBuiltin = false;
      if (ext === ".css") {
        imps = extractCssSpecifiers(content);
      } else {
        const extracted = extractTsSpecifiers(filePath, content);
        imps = extracted.imports;
        usesNodeBuiltin = extracted.usesNodeBuiltin;
      }

      if (!isRoot && usesNodeBuiltin && TS_EXTS.has(ext)) {
        if (role === "prod" || tsconfigIncluded.has(normalizeFsPath(filePath))) {
          nodeBuiltinTypecheckFiles.push(relPosix);
        }
      }

      for (const imp of imps) {
        if (!isRoot && imp.pkg === ownerName) continue;

        const declaredDirect = allDeclared.has(imp.pkg);
        const declaredTypes = imp.isTypeOnly && allDeclared.has(typesPackageNameFor(imp.pkg));
        if (!declaredDirect && !declaredTypes) {
          pushUnique(
            "phantom-dep",
            `${imp.pkg}:${role}:${imp.isTypeOnly ? "type" : "runtime"}`,
            `Undeclared dependency "${imp.pkg}" (${role}${imp.isTypeOnly ? ", type-only" : ""}) imported in ${ownerName}/${relPosix}`,
          );
          continue;
        }

        if (
          !isRoot &&
          role === "prod" &&
          !imp.isTypeOnly &&
          !deps.has(imp.pkg) &&
          !peerDeps.has(imp.pkg) &&
          !optDeps.has(imp.pkg) &&
          devDeps.has(imp.pkg) &&
          !isAllowedInDevOnlyForProd(ownerName, relPosix, imp)
        ) {
          pushUnique(
            "prod-in-dev",
            imp.pkg,
            `Runtime production import "${imp.pkg}" in ${ownerName}/${relPosix} is declared only in devDependencies`,
          );
        }
      }
    }

    if (!isRoot && nodeBuiltinTypecheckFiles.length > 0 && !allDeclared.has("@types/node")) {
      errors.push({
        rule: "types-node",
        packageName: ownerName,
        message: `${ownerName} imports Node builtins in typechecked TS (${nodeBuiltinTypecheckFiles.slice(0, 3).join(", ")}) without declaring @types/node`,
      });
    }
  }

  validatePackageFiles("<root>", resolvedRoot, rootPkg, collectRootFiles(resolvedRoot), true);
  for (const ws of workspaces) {
    validatePackageFiles(ws.pkg.name, ws.dir, ws.pkg, walkWorkspaceFiles(ws.dir), false);
  }

  checkInternalDag(workspaces, errors);

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      workspaceCount: workspaces.length,
      errorCount: errors.length,
    },
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isMainModule()) {
  const targetRoot = process.argv[2] ? resolve(process.argv[2]) : resolve(process.cwd());
  const report = checkWorkspaceDeps(targetRoot);
  if (report.ok) {
    console.log(`[check:deps] OK (${report.summary.workspaceCount} workspaces verified)`);
  } else {
    console.error(`[check:deps] Found ${report.errors.length} dependency governance violation(s):`);
    for (const err of report.errors) {
      console.error(`  [${err.rule}] ${err.message}`);
    }
    process.exit(1);
  }
}

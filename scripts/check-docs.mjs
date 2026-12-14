import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_MAX_LINES = 220;
const DEFAULT_MAX_BYTES = 28 * 1024;
const FILE_BUDGET_OVERRIDES = new Map([
  ["docs/official/data-conventions.md", { maxLines: 400, maxBytes: 44 * 1024 }],
]);
const BULLET_WARN_CHARS = 200;
const BULLET_ERROR_CHARS = 260;

function toPosix(p) {
  return p.split("\\").join("/");
}

function isInsideRoot(rootDir, targetAbs) {
  const rel = relative(resolve(rootDir), resolve(targetAbs));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function listMarkdownFiles(dir, rootDir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listMarkdownFiles(full, rootDir));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      results.push(toPosix(relative(rootDir, full)));
    }
  }
  return results.sort();
}

function listSubdirs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort();
}

function listServiceReadmes(rootDir) {
  const servicesDir = join(rootDir, "services");
  if (!existsSync(servicesDir)) return [];
  const results = [];
  function walk(cur) {
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
      const full = join(cur, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name === "README.md") {
        results.push(toPosix(relative(rootDir, full)));
      }
    }
  }
  walk(servicesDir);
  return results.sort();
}

function updateFenceState(line, fence) {
  const m = /^\s*(`{3,}|~{3,})/.exec(line);
  if (!m) return { fence, isFenceLine: false };
  const marker = m[1];
  if (!fence) {
    return { fence: { char: marker[0], len: marker.length }, isFenceLine: true };
  }
  if (marker[0] === fence.char && marker.length >= fence.len && /^\s*(`{3,}|~{3,})\s*$/.test(line)) {
    return { fence: null, isFenceLine: true };
  }
  return { fence, isFenceLine: false };
}

function stripInlineCode(line) {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      let ticks = 0;
      while (i + ticks < line.length && line[i + ticks] === "`") ticks++;
      const end = line.indexOf("`".repeat(ticks), i + ticks);
      if (end !== -1) {
        i = end + ticks;
        continue;
      }
    }
    out += line[i++];
  }
  return out;
}

export function extractMarkdownLinks(content) {
  const links = [];
  const lines = content.split(/\r?\n/);
  let fence = null;
  for (let idx = 0; idx < lines.length; idx++) {
    const state = updateFenceState(lines[idx], fence);
    fence = state.fence;
    if (state.isFenceLine || fence) continue;

    const clean = stripInlineCode(lines[idx]);
    let pos = 0;
    while (pos < clean.length) {
      const marker = clean.indexOf("](", pos);
      if (marker === -1) break;
      const openBracket = clean.lastIndexOf("[", marker);
      if (openBracket === -1) {
        pos = marker + 2;
        continue;
      }
      let cursor = marker + 2;
      let rawTarget = "";
      if (clean[cursor] === "<") {
        const closeAngle = clean.indexOf(">", cursor + 1);
        if (closeAngle === -1) {
          pos = marker + 2;
          continue;
        }
        rawTarget = clean.slice(cursor + 1, closeAngle).trim();
        const closeParen = clean.indexOf(")", closeAngle + 1);
        pos = closeParen === -1 ? closeAngle + 1 : closeParen + 1;
      } else {
        let depth = 1;
        let end = cursor;
        while (end < clean.length && depth > 0) {
          if (clean[end] === "(") depth++;
          else if (clean[end] === ")") depth--;
          if (depth > 0) end++;
        }
        if (depth !== 0) {
          pos = marker + 2;
          continue;
        }
        rawTarget = clean.slice(cursor, end).trim();
        const spaceIdx = rawTarget.search(/\s/);
        if (spaceIdx !== -1) rawTarget = rawTarget.slice(0, spaceIdx);
        pos = end + 1;
      }
      if (!rawTarget || /^(?:https?:|mailto:|#)/i.test(rawTarget)) continue;
      const cleanTarget = rawTarget.split(/[?#]/, 1)[0];
      if (cleanTarget) {
        links.push({ line: idx + 1, target: cleanTarget });
      }
    }
  }
  return links;
}

export function extractBacktickPaths(content, serviceNames = []) {
  const paths = [];
  const lines = content.split(/\r?\n/);
  const servicePrefixes = serviceNames.map((s) => `services/${s}/`);
  let fence = null;
  for (let idx = 0; idx < lines.length; idx++) {
    const state = updateFenceState(lines[idx], fence);
    fence = state.fence;
    if (state.isFenceLine || fence) continue;

    for (const match of lines[idx].matchAll(/`([^`\s]+)`/g)) {
      const raw = match[1];
      if (/[*{}<>$]|\.\.\./.test(raw)) continue;
      const isRootPath =
        /^(?:packages|docs|scripts|\.github|\.agents)\//.test(raw) ||
        servicePrefixes.some((prefix) => raw === prefix.slice(0, -1) || raw.startsWith(prefix));
      if (!isRootPath) continue;
      const normalized = raw.replace(/(?::L?\d+(?:[-:]L?\d+)?|#.*|\?.*)$/, "").replace(/\/+$/, "");
      if (normalized) {
        paths.push({ line: idx + 1, path: normalized });
      }
    }
  }
  return paths;
}

export function parseProjectStructureTree(content) {
  const lines = content.split(/\r?\n/);
  let fence = null;
  let inFirstBlock = false;
  let seenRoot = false;
  const stack = [];
  const entries = [];
  const parseErrors = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const state = updateFenceState(line, fence);
    if (state.isFenceLine) {
      if (!fence && !inFirstBlock) {
        fence = state.fence;
        inFirstBlock = true;
        continue;
      }
      if (fence && !state.fence && inFirstBlock) {
        break;
      }
    }
    if (!inFirstBlock) continue;

    const hashIdx = line.indexOf("#");
    const codePart = (hashIdx === -1 ? line : line.slice(0, hashIdx)).trimEnd();
    const comment = hashIdx === -1 ? "" : line.slice(hashIdx + 1);
    if (!codePart.trim()) continue;

    if (!seenRoot && /^[A-Za-z0-9._-]+\/?$/.test(codePart.trim())) {
      seenRoot = true;
      continue;
    }

    if (/^[│ ]+$/.test(codePart)) continue;

    const match = /^((?:│ {3}| {4})*)(├── |└── )(.+)$/.exec(codePart);
    if (!match) {
      parseErrors.push({ line: idx + 1, message: `malformed tree line "${codePart.trim()}"` });
      continue;
    }

    const depth = match[1].length / 4;
    if (depth > stack.length) {
      parseErrors.push({
        line: idx + 1,
        message: `skipped tree indent depth ${depth} (expected <= ${stack.length})`,
      });
      continue;
    }
    const rawName = match[3].trim().replace(/\/+$/, "");
    if (!rawName) continue;

    while (stack.length > depth) stack.pop();
    const parentSkipped = stack.some((item) => item.skipped);
    const skipped = parentSkipped || /不入版本库|构建时生成/.test(comment);
    const fullPath = [...stack.map((item) => item.name), rawName].join("/");

    stack.push({ name: rawName, skipped });
    entries.push({ line: idx + 1, path: fullPath, skipped });
  }
  return { entries, parseErrors };
}

function stripJsComments(src) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function countArrayExportItems(src, constName) {
  const clean = stripJsComments(src);
  const rx = new RegExp(`export\\s+const\\s+${constName}\\b[^=]*=\\s*\\[([\\s\\S]*?)\\]`);
  const match = rx.exec(clean);
  if (!match) return null;
  return match[1]
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean).length;
}

export function countRpcSchemaMethods(src) {
  const clean = stripJsComments(src);
  const decl = /export\s+const\s+rpcMethodSchemas\b[^=]*=/.exec(clean);
  if (!decl) return null;
  const openBrace = clean.indexOf("{", decl.index + decl[0].length);
  if (openBrace === -1) return null;

  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = null;
  let count = 0;

  for (let i = openBrace; i < clean.length; i++) {
    const ch = clean[i];
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") braceDepth++;
    else if (ch === "}") {
      braceDepth--;
      if (braceDepth === 0) return count;
    } else if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth--;
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth--;
    else if (ch === ":" && braceDepth === 1 && parenDepth === 0 && bracketDepth === 0) {
      count++;
    }
  }
  return null;
}

export function countRpcGroups(methodsDir) {
  if (!existsSync(methodsDir)) return { project: 0, app: 0, total: 0 };
  let project = 0;
  let app = 0;
  for (const entry of readdirSync(methodsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith("-group.ts")) continue;
    const src = stripJsComments(readFileSync(join(methodsDir, entry.name), "utf8"));
    project += (src.match(/\bdefineProjectGroup\s*(?:<[^>]+>\s*)?\(/g) ?? []).length;
    app += (src.match(/\bdefineAppGroup\s*(?:<[^>]+>\s*)?\(/g) ?? []).length;
  }
  return { project, app, total: project + app };
}

export function checkBulletLengths(relPath, content) {
  const errors = [];
  const warnings = [];
  const lines = content.split(/\r?\n/);
  let fence = null;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const state = updateFenceState(line, fence);
    fence = state.fence;
    if (state.isFenceLine || fence) continue;

    const trimmed = line.trimStart();
    if (trimmed.startsWith("|")) continue;
    if (!/^(?:[-*]\s+|\d+\.\s+)/.test(trimmed)) continue;

    if (trimmed.length > BULLET_ERROR_CHARS) {
      errors.push(
        `${relPath}:${idx + 1} bullet length ${trimmed.length} exceeds hard limit ${BULLET_ERROR_CHARS}`,
      );
    } else if (trimmed.length > BULLET_WARN_CHARS) {
      warnings.push(
        `${relPath}:${idx + 1} bullet length ${trimmed.length} exceeds target ${BULLET_WARN_CHARS}`,
      );
    }
  }
  return { errors, warnings };
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sliceMarkdownSection(content, heading) {
  const lines = content.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === heading) {
      start = i + 1;
      break;
    }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function assertDocCount(errors, relPath, content, pattern, expected, label) {
  const match = pattern.exec(content);
  if (!match) {
    errors.push(`${relPath}: missing count declaration for ${label} (expected ${expected})`);
    return;
  }
  const raw = match.slice(1).find((group) => group !== undefined);
  const actual = Number(raw);
  if (actual !== expected) {
    errors.push(`${relPath}: ${label} drift — doc says ${actual}, codebase has ${expected}`);
  }
}

export function checkDocs(rootDir) {
  const errors = [];
  const warnings = [];
  const readText = (rel) => readFileSync(join(rootDir, rel), "utf8");

  const rootPkg = JSON.parse(readText("package.json"));
  const workspacePackages = (rootPkg.workspaces ?? [])
    .filter((w) => w.startsWith("packages/"))
    .map((w) => w.slice("packages/".length))
    .sort();
  const services = listSubdirs(join(rootDir, "services"));
  const rootScripts = existsSync(join(rootDir, "scripts"))
    ? readdirSync(join(rootDir, "scripts"))
        .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
        .sort()
    : [];

  const officialFiles = listMarkdownFiles(join(rootDir, "docs/official"), rootDir);
  const packageReadmes = workspacePackages
    .map((pkg) => `packages/${pkg}/README.md`)
    .filter((rel) => existsSync(join(rootDir, rel)));
  const serviceReadmes = listServiceReadmes(rootDir);
  const rootReadmes = ["AGENTS.md", "README.md", "README.en.md"].filter((rel) =>
    existsSync(join(rootDir, rel)),
  );
  const linkCheckedFiles = [...rootReadmes, ...officialFiles, ...packageReadmes, ...serviceReadmes];
  const backtickCheckedFiles = [
    ...["AGENTS.md"].filter((rel) => existsSync(join(rootDir, rel))),
    ...officialFiles,
    ...packageReadmes,
    ...serviceReadmes,
  ];

  for (const rel of linkCheckedFiles) {
    const content = readText(rel);
    const baseDir = dirname(join(rootDir, rel));
    for (const link of extractMarkdownLinks(content)) {
      const targetAbs = resolve(baseDir, link.target);
      if (!isInsideRoot(rootDir, targetAbs)) {
        errors.push(`${rel}:${link.line} relative link escapes repository root "${link.target}"`);
      } else if (!existsSync(targetAbs)) {
        errors.push(`${rel}:${link.line} broken relative link "${link.target}"`);
      }
    }
  }

  for (const rel of backtickCheckedFiles) {
    const content = readText(rel);
    for (const ref of extractBacktickPaths(content, services)) {
      const targetAbs = resolve(rootDir, ref.path);
      if (!isInsideRoot(rootDir, targetAbs)) {
        errors.push(`${rel}:${ref.line} referenced path escapes repository root \`${ref.path}\``);
      } else if (!existsSync(targetAbs)) {
        errors.push(`${rel}:${ref.line} missing referenced path \`${ref.path}\``);
      }
    }
  }

  const projectStructureRel = "docs/official/project-structure.md";
  if (!existsSync(join(rootDir, projectStructureRel))) {
    errors.push(`check-docs: required file missing "${projectStructureRel}"`);
  } else {
    const { entries: treeEntries, parseErrors } = parseProjectStructureTree(readText(projectStructureRel));
    for (const err of parseErrors) {
      errors.push(`${projectStructureRel}:${err.line} ${err.message}`);
    }
    if (treeEntries.length === 0) {
      errors.push(`${projectStructureRel}: failed to parse any entries from directory tree`);
    } else {
      const treePathSet = new Set(treeEntries.map((e) => e.path));
      for (const entry of treeEntries) {
        if (entry.skipped) continue;
        const targetAbs = resolve(rootDir, entry.path);
        if (!isInsideRoot(rootDir, targetAbs)) {
          errors.push(`${projectStructureRel}:${entry.line} tree path escapes repository root "${entry.path}"`);
        } else if (!existsSync(targetAbs)) {
          errors.push(`${projectStructureRel}:${entry.line} stale tree path "${entry.path}"`);
        }
      }
      for (const pkg of workspacePackages) {
        if (!treePathSet.has(`packages/${pkg}`)) {
          errors.push(`${projectStructureRel}: missing workspace "packages/${pkg}"`);
        }
      }
      for (const svc of services) {
        if (!treePathSet.has(`services/${svc}`)) {
          errors.push(`${projectStructureRel}: missing service "services/${svc}"`);
        }
      }
      for (const script of rootScripts) {
        if (!treePathSet.has(`scripts/${script}`)) {
          errors.push(`${projectStructureRel}: missing script "scripts/${script}"`);
        }
      }
    }
  }

  if (!existsSync(join(rootDir, "AGENTS.md"))) {
    errors.push('check-docs: required file missing "AGENTS.md"');
  } else {
    const agentsDoc = readText("AGENTS.md");
    for (const pkg of workspacePackages) {
      if (!agentsDoc.includes(`\`packages/${pkg}\``)) {
        errors.push(`AGENTS.md: missing workspace entry \`packages/${pkg}\``);
      }
    }
    for (const svc of services) {
      if (!agentsDoc.includes(`\`services/${svc}\``)) {
        errors.push(`AGENTS.md: missing service entry \`services/${svc}\``);
      }
    }
  }

  const indexRel = "docs/official/architecture/index.md";
  if (!existsSync(join(rootDir, indexRel))) {
    errors.push(`check-docs: required file missing "${indexRel}"`);
  } else {
    const indexDoc = readText(indexRel);
    for (const pkg of workspacePackages) {
      const rowRx = new RegExp(`^\\|\\s*\`${escapeRegExp(pkg)}\`\\s*\\|`, "m");
      if (!rowRx.test(indexDoc)) {
        errors.push(`${indexRel}: missing package table row for \`${pkg}\``);
      }
    }
    for (const svc of services) {
      const rowRx = new RegExp(`^\\|\\s*\`services/${escapeRegExp(svc)}\`\\s*\\|`, "m");
      if (!rowRx.test(indexDoc)) {
        errors.push(`${indexRel}: missing service table row for \`services/${svc}\``);
      }
    }
  }

  const featuresDirRel = "packages/app/src/features";
  const featuresDir = join(rootDir, featuresDirRel);
  const frontendRel = "docs/official/architecture/frontend.md";
  if (!existsSync(featuresDir)) {
    errors.push(`check-docs: required directory missing "${featuresDirRel}"`);
  } else if (!existsSync(join(rootDir, frontendRel))) {
    errors.push(`check-docs: required file missing "${frontendRel}"`);
  } else {
    const features = listSubdirs(featuresDir);
    const frontendDoc = readText(frontendRel);
    const section = sliceMarkdownSection(frontendDoc, "## feature 组织");
    if (!section) {
      errors.push(`${frontendRel}: missing "## feature 组织" section`);
    } else {
      assertDocCount(errors, frontendRel, section, /当前\s*(\d+)\s*个/, features.length, "frontend features");
      for (const feat of features) {
        const rx = new RegExp(`(?<![A-Za-z0-9-])${escapeRegExp(feat)}(?![A-Za-z0-9-])`);
        if (!rx.test(section)) {
          errors.push(`${frontendRel}: feature "${feat}" missing from "## feature 组织"`);
        }
      }
    }
  }

  const groupToolsRel = "packages/core/src/plugins/group-tools.ts";
  const groupServicesRel = "packages/core/src/plugins/group-services.ts";
  if (!existsSync(join(rootDir, groupToolsRel)) || !existsSync(join(rootDir, groupServicesRel))) {
    errors.push(`check-docs: required plugin registry missing ("${groupToolsRel}" or "${groupServicesRel}")`);
  } else {
    const toolCount = countArrayExportItems(readText(groupToolsRel), "TOOL_PLUGINS");
    const serviceCount = countArrayExportItems(readText(groupServicesRel), "SERVICE_PLUGINS");
    if (toolCount === null || serviceCount === null) {
      errors.push("check-docs: failed to parse TOOL_PLUGINS / SERVICE_PLUGINS counts");
    } else {
      const browserSafePlugins = toolCount + serviceCount;
      const capRel = "docs/official/architecture/capabilities.md";
      if (!existsSync(join(rootDir, capRel))) {
        errors.push(`check-docs: required file missing "${capRel}"`);
      } else {
        assertDocCount(
          errors,
          capRel,
          readText(capRel),
          /内置插件\s*(\d+)\s*个/,
          browserSafePlugins,
          "browser-safe builtin plugins",
        );
      }
      const glossaryRel = "docs/official/glossary.md";
      if (!existsSync(join(rootDir, glossaryRel))) {
        errors.push(`check-docs: required file missing "${glossaryRel}"`);
      } else {
        const pluginRow = readText(glossaryRel)
          .split(/\r?\n/)
          .find((l) => l.includes("能力插件（Component）"));
        if (!pluginRow) {
          errors.push(`${glossaryRel}: missing 能力插件（Component） row`);
        } else {
          assertDocCount(
            errors,
            glossaryRel,
            pluginRow,
            /(\d+)\s*个/,
            browserSafePlugins,
            "glossary builtin plugins",
          );
        }
      }
    }
  }

  const rpcMethodsRel = "packages/contracts/src/rpc-methods.ts";
  const rpcGroupsRel = "packages/rpc/src/methods";
  const rpcGroupsDir = join(rootDir, rpcGroupsRel);
  if (!existsSync(join(rootDir, rpcMethodsRel)) || !existsSync(rpcGroupsDir)) {
    errors.push(`check-docs: required RPC source missing ("${rpcMethodsRel}" or "${rpcGroupsRel}")`);
  } else {
    const totalMethods = countRpcSchemaMethods(readText(rpcMethodsRel));
    const groups = countRpcGroups(rpcGroupsDir);
    if (totalMethods === null) {
      errors.push(`${rpcMethodsRel}: failed to parse rpcMethodSchemas method count`);
    } else {
      const serverRel = "docs/official/architecture/server.md";
      if (!existsSync(join(rootDir, serverRel))) {
        errors.push(`check-docs: required file missing "${serverRel}"`);
      } else {
        const serverDoc = readText(serverRel);
        assertDocCount(errors, serverRel, serverDoc, /共\s*(\d+)\s*个方法/, totalMethods, "RPC total methods");
        assertDocCount(
          errors,
          serverRel,
          serverDoc,
          /宿主级基座组\s*(\d+)\s*个|(\d+)\s*个宿主级基座组/,
          groups.app,
          "RPC app base groups",
        );
        assertDocCount(
          errors,
          serverRel,
          serverDoc,
          /项目级基座组\s*(\d+)\s*个|(\d+)\s*个项目级基座组/,
          groups.project,
          "RPC project base groups",
        );
      }
      const rpcReadmeRel = "packages/rpc/README.md";
      if (!existsSync(join(rootDir, rpcReadmeRel))) {
        errors.push(`check-docs: required file missing "${rpcReadmeRel}"`);
      } else {
        const rpcReadme = readText(rpcReadmeRel);
        const m = /(\d+)\s*个基座方法组（(\d+)\s*个项目级\s*\+\s*(\d+)\s*个宿主级）/.exec(rpcReadme);
        if (!m) {
          errors.push(`${rpcReadmeRel}: missing RPC base group count declaration`);
        } else {
          if (Number(m[1]) !== groups.total || Number(m[2]) !== groups.project || Number(m[3]) !== groups.app) {
            errors.push(
              `${rpcReadmeRel}: RPC group count drift — doc says ${m[1]} (${m[2]}+${m[3]}), codebase has ${groups.total} (${groups.project}+${groups.app})`,
            );
          }
        }
      }
    }
  }

  for (const rel of officialFiles) {
    const content = readText(rel);
    const trimmedTrailing = content.replace(/\r?\n$/, "");
    const lineCount = trimmedTrailing === "" ? 0 : trimmedTrailing.split(/\r?\n/).length;
    const byteSize = statSync(join(rootDir, rel)).size;
    const budget = FILE_BUDGET_OVERRIDES.get(rel) ?? {
      maxLines: DEFAULT_MAX_LINES,
      maxBytes: DEFAULT_MAX_BYTES,
    };
    if (lineCount > budget.maxLines) {
      errors.push(`${rel}: line count ${lineCount} exceeds budget ${budget.maxLines}`);
    }
    if (byteSize > budget.maxBytes) {
      errors.push(`${rel}: byte size ${byteSize} exceeds budget ${budget.maxBytes}`);
    }
    const bullets = checkBulletLengths(rel, content);
    errors.push(...bullets.errors);
    warnings.push(...bullets.warnings);
  }

  return { errors, warnings };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
}

if (isMainModule()) {
  const rootDir = resolve(dirname(realpathSync(process.argv[1])), "..");
  const { errors, warnings } = checkDocs(rootDir);
  if (warnings.length > 0) {
    console.warn(`[check-docs] ${warnings.length} warning(s):`);
    for (const w of warnings) console.warn(`  WARN  ${w}`);
  }
  if (errors.length > 0) {
    console.error(`[check-docs] ${errors.length} error(s):`);
    for (const e of errors) console.error(`  ERROR ${e}`);
    process.exit(1);
  }
  console.log(`[check-docs] OK (${warnings.length} warnings)`);
}

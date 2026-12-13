import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, realpathSync, statSync } from "node:fs";
import { join, dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function resolveSyncAction({ env = process.env, outputsExist, outputsUpToDate }) {
  const inTurbo = Boolean(env.TURBO_HASH);
  const lifecycle = env.npm_lifecycle_event;
  if (inTurbo && lifecycle === "pretest" && outputsExist) {
    return "skip-turbo-pretest";
  }
  if (inTurbo && lifecycle === "prebuild") {
    return "run-turbo-build";
  }
  if (outputsExist && outputsUpToDate) {
    return "skip-up-to-date";
  }
  return "run";
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

function main() {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const templatesDir = join(__dirname, "..", "templates");
  const generatedDir = join(__dirname, "..", "src", "generated");

  mkdirSync(generatedDir, { recursive: true });

  function maxMtimeInDir(dir) {
    let max = statSync(dir).mtimeMs;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        const sub = maxMtimeInDir(full);
        if (sub > max) max = sub;
      } else if (entry.isFile()) {
        const m = statSync(full).mtimeMs;
        if (m > max) max = m;
      }
    }
    return max;
  }

  const packageDir = join(__dirname, "..");
  const generatedPaths = [
    join(generatedDir, "agent-template.ts"),
    join(generatedDir, "agent-theme-template.ts"),
    join(generatedDir, "agents-index-template.ts"),
    join(generatedDir, "presets.ts"),
    join(generatedDir, "preset-skills.ts"),
  ];

  const outputsExist = generatedPaths.every((p) => existsSync(p));
  const preAction = resolveSyncAction({ outputsExist, outputsUpToDate: false });
  if (preAction === "skip-turbo-pretest") {
    process.exit(0);
  }

  const inputMaxMtime = Math.max(
    maxMtimeInDir(templatesDir),
    maxMtimeInDir(join(packageDir, "skills")),
    statSync(join(packageDir, "presets.json")).mtimeMs,
    statSync(join(packageDir, "scripts", "sync-templates.mjs")).mtimeMs,
  );

  const outputsUpToDate =
    outputsExist && Math.min(...generatedPaths.map((p) => statSync(p).mtimeMs)) >= inputMaxMtime;
  if (resolveSyncAction({ outputsExist, outputsUpToDate }) === "skip-up-to-date") {
    process.exit(0);
  }

  const mapping = [
    ["agent-template.md", "AGENT_TEMPLATE", "agent-template.ts"],
    ["agent-theme-template.css", "AGENT_THEME_TEMPLATE", "agent-theme-template.ts"],
    ["agents-index-template.md", "AGENTS_INDEX_TEMPLATE", "agents-index-template.ts"],
  ];

  for (const [sourceFile, constName, outFile] of mapping) {
    const content = readFileSync(join(templatesDir, sourceFile), "utf-8");
    const tsContent = `export const ${constName} = ${JSON.stringify(content)};\n`;
    writeFileSync(join(generatedDir, outFile), tsContent, "utf-8");
    console.log(`synced: templates/${sourceFile} → src/generated/${outFile} (${constName})`);
  }

  const presetsConfig = JSON.parse(readFileSync(join(__dirname, "..", "presets.json"), "utf-8"));
  const skillsDir = join(__dirname, "..", "skills");

  for (const skill of presetsConfig.presetSkills) {
    const skillPath = join(skillsDir, skill.dir);
    if (!existsSync(skillPath)) {
      console.error(`preset skill directory not found: ${skill.dir}`);
      process.exit(1);
    }
  }

  const presetAgentsDir = join(templatesDir, "preset-agents");
  const presetAgents = presetsConfig.presetAgents.map((agent) => {
    const filePath = join(presetAgentsDir, `${agent.dir}.md`);
    if (!existsSync(filePath)) {
      console.error(`preset agent template not found: ${agent.dir}.md`);
      process.exit(1);
    }
    const content = readFileSync(filePath, "utf-8");
    const nameMatch = content.match(/^name:\s*(.+)$/m);
    if (!nameMatch) {
      console.error(`preset agent template ${agent.dir}.md is missing a frontmatter name`);
      process.exit(1);
    }
    return { name: nameMatch[1].trim(), slugBase: agent.slugBase, content };
  });

  const presetsTsContent = `export const PRESET_SKILLS = ${JSON.stringify(presetsConfig.presetSkills, null, 2)} as const;

export const PRESET_AGENTS: readonly { name: string; slugBase: string; content: string }[] = ${JSON.stringify(presetAgents, null, 2)};
`;
  writeFileSync(join(generatedDir, "presets.ts"), presetsTsContent, "utf-8");
  console.log("synced: presets.json → src/generated/presets.ts (PRESET_SKILLS, PRESET_AGENTS)");

  function readDirRecursive(dir, base) {
    const entries = readdirSync(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...readDirRecursive(fullPath, base));
      } else {
        files.push({
          relativePath: relative(base, fullPath),
          content: readFileSync(fullPath, "utf-8"),
        });
      }
    }
    return files;
  }

  const presetSkillSources = presetsConfig.presetSkills.map((skill) => {
    const skillPath = join(skillsDir, skill.dir);
    return {
      dir: skill.dir,
      files: readDirRecursive(skillPath, skillPath),
    };
  });

  const presetSkillsTsContent = `export const PRESET_SKILL_SOURCES: { dir: string; files: { relativePath: string; content: string }[] }[] = ${JSON.stringify(presetSkillSources, null, 2)};
`;
  writeFileSync(join(generatedDir, "preset-skills.ts"), presetSkillsTsContent, "utf-8");
  console.log("synced: preset skills → src/generated/preset-skills.ts (PRESET_SKILL_SOURCES)");
}

if (isMainModule()) {
  main();
}

import { PROJECT_META_DIR } from "../../types.js";
import { normalizePolicyPath } from "../../utils/path-safety.js";

export interface PathRule {
  readonly match: RegExp;
  readonly category: string;
  readonly llm: { readonly read: boolean; readonly write: boolean };
}

export type PathCategory =
  | "userFiles"
  | "rootIndex"
  | "projectConfig"
  | "projectTheme"
  | "generatedImages"
  | "attachments"
  | "skills"
  | "agentsRoot"
  | "agentProfile"
  | "agentTheme"
  | "agentMcp"
  | "agentMemory"
  | "agentSessions"
  | "agentSkills"
  | "agentAssets"
  | "agentTriggers"
  | "agentTriggerLogs"
  | "toolOutputs"
  | "spherseMetaDir"
  | "spherseOther"
  | (string & {});

const PATH_PATTERNS: Record<string, string | readonly string[]> = {
  rootIndex: "AGENTS.md",
  projectConfig: `${PROJECT_META_DIR}/project.yaml`,
  projectTheme: `${PROJECT_META_DIR}/theme.css`,
  generatedImages: `${PROJECT_META_DIR}/generated-images/**`,
  attachments: `${PROJECT_META_DIR}/attachments/**`,
  skills: `${PROJECT_META_DIR}/skills/**`,
  agentsRoot: `${PROJECT_META_DIR}/agents`,
  agentProfile: `${PROJECT_META_DIR}/agents/*/profile.md`,
  agentTheme: `${PROJECT_META_DIR}/agents/*/theme.css`,
  agentMcp: `${PROJECT_META_DIR}/agents/*/mcp.json`,
  agentMemory: `${PROJECT_META_DIR}/agents/*/memory/**`,
  agentSessions: [
    `${PROJECT_META_DIR}/agents/*/sessions/**`,
    `${PROJECT_META_DIR}/agents/*/sessions.migrating/**`,
    `${PROJECT_META_DIR}/agents/*/sessions.db*`,
  ],
  agentSkills: `${PROJECT_META_DIR}/agents/*/skills/**`,
  agentAssets: `${PROJECT_META_DIR}/agents/*/assets/**`,
  agentTriggers: `${PROJECT_META_DIR}/agents/*/triggers/index.yml`,
  agentTriggerLogs: `${PROJECT_META_DIR}/agents/*/triggers/logs.jsonl`,
  toolOutputs: [
    `${PROJECT_META_DIR}/tmp`,
    `${PROJECT_META_DIR}/tmp/tool-outputs/**`,
  ],
  spherseMetaDir: PROJECT_META_DIR,
  spherseOther: `${PROJECT_META_DIR}/**`,
};

const CATEGORY_ORDER = Object.keys(PATH_PATTERNS) as Exclude<PathCategory, "userFiles">[];

const ruleRegexCache = new WeakMap<RegExp, RegExp>();

function toPolicyRuleRegex(re: RegExp): RegExp {
  let cached = ruleRegexCache.get(re);
  if (!cached) {
    const cleanedFlags = re.flags.replace(/[gy]/g, "");
    const flags = cleanedFlags.includes("i") ? cleanedFlags : `${cleanedFlags}i`;
    cached = new RegExp(re.source, flags);
    ruleRegexCache.set(re, cached);
  }
  return cached;
}

export function categorizePath(relativePath: string, extraRules?: ReadonlyArray<PathRule>): PathCategory {
  const p = normalizePolicyPath(relativePath);
  if (extraRules) {
    for (const rule of extraRules) {
      if (toPolicyRuleRegex(rule.match).test(p)) return rule.category;
    }
  }
  for (const category of CATEGORY_ORDER) {
    const pattern = PATH_PATTERNS[category];
    if (typeof pattern === "string") {
      if (globToRegex(pattern).test(p)) return category;
    } else {
      for (const candidate of pattern) {
        if (globToRegex(candidate).test(p)) return category;
      }
    }
  }
  return "userFiles";
}

export function ruleForPath(relativePath: string, extraRules?: ReadonlyArray<PathRule>): PathRule | null {
  const p = normalizePolicyPath(relativePath);
  if (!extraRules) return null;
  for (const rule of extraRules) {
    if (toPolicyRuleRegex(rule.match).test(p)) return rule;
  }
  return null;
}

const regexCache = new Map<string, RegExp>();

function globToRegex(glob: string): RegExp {
  let re = regexCache.get(glob);
  if (!re) {
    const escaped = glob
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\/\*\*/g, "::SUBTREE::")
      .replace(/\*/g, "[^/]*")
      .replace(/::SUBTREE::/g, "(/.*)?");
    re = new RegExp(`^${escaped}$`, "i");
    regexCache.set(glob, re);
  }
  return re;
}

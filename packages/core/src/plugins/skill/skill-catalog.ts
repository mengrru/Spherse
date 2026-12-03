import type { SkillDefinition } from "../../types.js";
import { escapeXmlAttr } from "../../utils/xml-escape.js";
import type { SkillStore } from "../../store/skill.js";
import type { ContextBlock } from "../../services/session/events.js";

export const SKILL_CATALOG_PRIORITY = 300;

export async function listSkillCatalog(
  skillStore: SkillStore,
  agentSkillStore?: SkillStore,
): Promise<SkillDefinition[]> {
  const byName = new Map<string, SkillDefinition>();
  for (const skill of await skillStore.list()) byName.set(skill.name, skill);
  for (const skill of (await agentSkillStore?.list()) ?? []) byName.set(skill.name, skill);
  return [...byName.values()];
}

export async function buildSkillCatalogBlock(
  skillStore: SkillStore,
  agentSkillStore?: SkillStore,
): Promise<ContextBlock | null> {
  const skills = await listSkillCatalog(skillStore, agentSkillStore);
  if (skills.length === 0) return null;
  const items = skills
    .map((s) => `<skill-item name="${escapeXmlAttr(s.name)}" description="${escapeXmlAttr(s.description)}"/>`)
    .join("\n");
  return {
    kind: "skill-catalog",
    priority: SKILL_CATALOG_PRIORITY,
    render: () => `<skill-catalog>\n${items}\n</skill-catalog>`,
  };
}

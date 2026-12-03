import { PRESET_AGENTS } from "@spherse/presets";
import type { Context } from "../cordis.js";
import { PROJECT_META_DIR } from "../types.js";
import { join } from "../utils/paths.js";
import type { ProjectService } from "../services/project/project-service.js";
import type { AgentsService } from "../services/agents/agents-service.js";

export async function initPresets(ctx: Context, project: ProjectService, agents: AgentsService): Promise<void> {
  await project.fsPort.mkdirp(join(PROJECT_META_DIR, "skills"));

  for (const agent of PRESET_AGENTS) {
    try {
      await agents.create(agent.slugBase, agent.content);
      ctx.logger.info("preset agent created: %s", agent.name);
    } catch (err) {
      ctx.logger.warn(err, "failed to create preset agent %s", agent.name);
    }
  }
}

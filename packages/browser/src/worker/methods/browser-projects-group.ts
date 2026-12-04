import { Type } from "@sinclair/typebox";
import { defineAppGroup, method } from "@spherse/rpc/registry";

export interface BrowserProjectsGroupConfig {
  createProject(name: string): Promise<string>;
  removeProject(projectId: string): Promise<void>;
}

export const browserProjectsGroup = defineAppGroup<BrowserProjectsGroupConfig>({
  name: "rpc-browser-projects",
  methods: {
    "browser.createProject": method(
      Type.Object({ name: Type.String({ minLength: 1, maxLength: 64 }) }),
      (_ctx, config) => async (params) => ({ projectId: await config.createProject(params.name) }),
    ),
    "browser.removeProject": method(
      Type.Object({ projectId: Type.String() }),
      (_ctx, config) => async (params) => {
        await config.removeProject(params.projectId);
        return { ok: true };
      },
    ),
  },
});

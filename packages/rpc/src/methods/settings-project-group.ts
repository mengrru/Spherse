import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup } from "../registry/index.js";

const themePath = ".spherse/theme.css";

export const settingsProjectGroup = defineProjectGroup({
  name: "rpc-settings-project",
  inject: ["project"],
  methods: {
    "settings.getAiAccess": (ctx) => {
      const project = ctx.project;
      return () => parseContract(schemas.aiAccessSettingsResponse, { ok: true, ...project.getAiAccessSettings() });
    },
    "settings.updateAiAccess": (ctx) => {
      const project = ctx.project;
      return async (params) =>
        parseContract(schemas.aiAccessSettingsResponse, {
          ok: true,
          ...(await project.updateAiAccessSettings(params.deniedPaths)),
        });
    },
    "settings.getWelcomePage": (ctx) => {
      const project = ctx.project;
      return () =>
        parseContract(schemas.welcomePageSettingsResponse, { ok: true, ...project.getWelcomePageSettings() });
    },
    "settings.updateWelcomePage": (ctx) => {
      const project = ctx.project;
      return async (params) =>
        parseContract(schemas.welcomePageSettingsResponse, {
          ok: true,
          ...(await project.updateWelcomePageSettings(params.path)),
        });
    },
    "settings.getSidePanel": (ctx) => {
      const project = ctx.project;
      return () =>
        parseContract(schemas.sidePanelSettingsResponse, { ok: true, ...project.getSidePanelSettings() });
    },
    "settings.updateSidePanel": (ctx) => {
      const project = ctx.project;
      return async (params) =>
        parseContract(schemas.sidePanelSettingsResponse, {
          ok: true,
          ...(await project.updateSidePanelSettings(params.path)),
        });
    },
    "settings.getTheme": (ctx) => {
      const project = ctx.project;
      return async () => {
        let content = "";
        try {
          content = await project.fsPort.readFile(themePath);
        } catch {
          content = "";
        }
        return parseContract(schemas.themeSettingsResponse, { ok: true, content });
      };
    },
    "settings.updateTheme": (ctx) => {
      const project = ctx.project;
      return async (params) => {
        await project.writeFile(themePath, params.content);
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
  },
});

import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup } from "../registry/index.js";

const themePath = ".spherse/theme.css";

export const settingsProjectGroup = defineProjectGroup({
  name: "rpc-settings-project",
  inject: ["project"],
  methods: {
    "settings.getBasicInfo": (ctx) => {
      const project = ctx.project;
      return () => parseContract(schemas.basicInfoSettingsResponse, { ok: true, ...project.getBasicInfo() });
    },
    "settings.updateBasicInfo": (ctx) => {
      const project = ctx.project;
      return async (params) =>
        parseContract(schemas.basicInfoSettingsResponse, {
          ok: true,
          ...(await project.updateName(params.name)),
        });
    },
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
    "settings.getFloatingPanels": (ctx) => {
      const project = ctx.project;
      return () =>
        parseContract(schemas.floatingPanelsSettingsResponse, {
          ok: true,
          ...project.getFloatingPanelSettings(),
        });
    },
    "settings.addFloatingPanel": (ctx) => {
      const project = ctx.project;
      return async (params) =>
        parseContract(schemas.floatingPanelMutationResponse, {
          ok: true,
          ...(await project.addFloatingPanel({
            path: params.path,
            name: params.name,
            hidden: params.hidden,
            defaultSize: params.defaultSize,
            defaultPosition: params.defaultPosition,
          })),
        });
    },
    "settings.updateFloatingPanel": (ctx) => {
      const project = ctx.project;
      return async (params) =>
        parseContract(schemas.floatingPanelMutationResponse, {
          ok: true,
          ...(await project.updateFloatingPanel(params.id, {
            path: params.path,
            name: params.name,
            hidden: params.hidden,
            defaultSize: params.defaultSize,
            defaultPosition: params.defaultPosition,
          })),
        });
    },
    "settings.removeFloatingPanel": (ctx) => {
      const project = ctx.project;
      return async (params) =>
        parseContract(schemas.floatingPanelRemoveResponse, {
          ok: true,
          ...(await project.removeFloatingPanel(params.id)),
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

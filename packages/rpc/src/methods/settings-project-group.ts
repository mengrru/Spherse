import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup, method } from "../registry/index.js";

const projectId = Type.String();
const themePath = ".spherse/theme.css";

export const settingsProjectGroup = defineProjectGroup({
  name: "rpc-settings-project",
  inject: ["project"],
  methods: {
    "settings.getAiAccess": method(
      Type.Object({ projectId }),
      (ctx) => {
        const project = ctx.project;
        return () => parseContract(schemas.aiAccessSettingsResponse, { ok: true, ...project.getAiAccessSettings() });
      },
    ),
    "settings.updateAiAccess": method(
      Type.Object({ projectId, ...schemas.aiAccessSettingsRequest.properties }),
      (ctx) => {
        const project = ctx.project;
        return async (params) =>
          parseContract(schemas.aiAccessSettingsResponse, {
            ok: true,
            ...(await project.updateAiAccessSettings(params.deniedPaths)),
          });
      },
    ),
    "settings.getWelcomePage": method(
      Type.Object({ projectId }),
      (ctx) => {
        const project = ctx.project;
        return () =>
          parseContract(schemas.welcomePageSettingsResponse, { ok: true, ...project.getWelcomePageSettings() });
      },
    ),
    "settings.updateWelcomePage": method(
      Type.Object({ projectId, ...schemas.welcomePageSettingsRequest.properties }),
      (ctx) => {
        const project = ctx.project;
        return async (params) =>
          parseContract(schemas.welcomePageSettingsResponse, {
            ok: true,
            ...(await project.updateWelcomePageSettings(params.path)),
          });
      },
    ),
    "settings.getSidePanel": method(
      Type.Object({ projectId }),
      (ctx) => {
        const project = ctx.project;
        return () =>
          parseContract(schemas.sidePanelSettingsResponse, { ok: true, ...project.getSidePanelSettings() });
      },
    ),
    "settings.updateSidePanel": method(
      Type.Object({ projectId, ...schemas.sidePanelSettingsRequest.properties }),
      (ctx) => {
        const project = ctx.project;
        return async (params) =>
          parseContract(schemas.sidePanelSettingsResponse, {
            ok: true,
            ...(await project.updateSidePanelSettings(params.path)),
          });
      },
    ),
    "settings.getTheme": method(
      Type.Object({ projectId }),
      (ctx) => {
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
    ),
    "settings.updateTheme": method(
      Type.Object({ projectId, ...schemas.themeSettingsRequest.properties }),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          await project.writeFile(themePath, params.content);
          return parseContract(schemas.okResponse, { ok: true });
        };
      },
    ),
  },
});

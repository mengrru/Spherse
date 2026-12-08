import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import { ValidationError } from "../../../errors.js";

const ManageProjectConfigParams = Type.Object({
  action: Type.Union(
    [Type.Literal("read"), Type.Literal("update_welcome_page"), Type.Literal("update_side_panel")],
    {
      description:
        "`read` returns the current project-level settings (`welcomePage` and `sidePanel`). " +
        "`update_welcome_page` sets or clears the project home page (historically named welcome page) shown on the project home route. " +
        "`update_side_panel` sets or clears the custom side panel HTML shown in the left project panel.",
    },
  ),
  welcome_page_path: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description:
        "Required for `update_welcome_page`. Project-relative path of an HTML page or image to use as the project home page, e.g. `index.html` or `assets/cover.png`. " +
        "Must be a user file (not inside `.spherse/`), must not contain `..` or a drive prefix, and the extension must be one of html/htm/png/jpg/jpeg/gif/webp/svg. " +
        "Pass `null` to clear the setting and restore the default behavior (falls back to the project root `index.html` when present).",
    }),
  ),
  side_panel_path: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description:
        "Required for `update_side_panel`. Project-relative path of an HTML file to render as the custom side panel (transparent iframe replacing the left project panel content), e.g. `panel/index.html`. " +
        "Must be a user file (not inside `.spherse/`), must not contain `..` or a drive prefix, and the extension must be `html` or `htm` (images are not supported). " +
        "Pass `null` to clear the setting and restore the default project panel.",
    }),
  ),
});

export interface ManageProjectConfigDetails {
  cardType: "manage_project_config";
  action: string;
  welcomePagePath?: string | null;
  sidePanelPath?: string | null;
  error?: boolean;
}

type ManageProjectConfigResult = {
  content: { type: "text"; text: string }[];
  details: ManageProjectConfigDetails;
};

export interface ProjectConfigSettings {
  getWelcomePageSettings(): { path: string | null };
  updateWelcomePageSettings(path: string | null): Promise<{ path: string | null }>;
  getSidePanelSettings(): { path: string | null };
  updateSidePanelSettings(path: string | null): Promise<{ path: string | null }>;
}

function ok(
  action: string,
  text: string,
  extra?: Partial<ManageProjectConfigDetails>,
): ManageProjectConfigResult {
  return {
    content: [{ type: "text", text }],
    details: { cardType: "manage_project_config", action, ...extra },
  };
}

function fail(action: string, text: string): ManageProjectConfigResult {
  return {
    content: [{ type: "text", text: `Error: ${text}` }],
    details: { cardType: "manage_project_config", action, error: true },
  };
}

export function createManageProjectConfigTool(
  project: ProjectConfigSettings,
): TypeBoxAgentTool<typeof ManageProjectConfigParams, ManageProjectConfigDetails> {
  return {
    name: "manage_project_config",
    label: "Manage Project Config",
    description:
      "Read and update project-level settings of this Spherse project: the project home page (`welcomePage`, action `update_welcome_page`, HTML or image shown on the project home route) " +
      "and the custom side panel (`sidePanel`, action `update_side_panel`, HTML-only transparent iframe shown in the left project panel). " +
      "Paths are validated: project-relative user files, not inside `.spherse/`, no `..` or drive prefix; home page allows html/htm/png/jpg/jpeg/gif/webp/svg, side panel allows html/htm only. " +
      "Ensure the target file already exists before calling `update_welcome_page` or `update_side_panel` so the UI immediately loads it on config change. " +
      "Project theme CSS is NOT managed here — write `.spherse/theme.css` directly with `write_file` / `copy_file`.",
    parameters: ManageProjectConfigParams,
    async execute(_toolCallId, params) {
      const action = params.action;
      try {
        switch (action) {
          case "read": {
            const welcomePage = project.getWelcomePageSettings();
            const sidePanel = project.getSidePanelSettings();
            return ok(action, JSON.stringify({ welcomePage, sidePanel }, null, 2), {
              welcomePagePath: welcomePage.path,
              sidePanelPath: sidePanel.path,
            });
          }
          case "update_welcome_page": {
            if (params.welcome_page_path === undefined) {
              return fail(
                action,
                "`welcome_page_path` is required for `update_welcome_page` (pass `null` to clear).",
              );
            }
            const settings = await project.updateWelcomePageSettings(
              params.welcome_page_path,
            );
            return ok(
              action,
              settings.path === null
                ? "Welcome page setting cleared."
                : `Welcome page set to "${settings.path}".`,
              { welcomePagePath: settings.path },
            );
          }
          case "update_side_panel": {
            if (params.side_panel_path === undefined) {
              return fail(
                action,
                "`side_panel_path` is required for `update_side_panel` (pass `null` to clear).",
              );
            }
            const settings = await project.updateSidePanelSettings(
              params.side_panel_path,
            );
            return ok(
              action,
              settings.path === null
                ? "Side panel setting cleared."
                : `Side panel set to "${settings.path}".`,
              { sidePanelPath: settings.path },
            );
          }
          default: {
            return fail(String(action), `Unknown action "${String(action)}".`);
          }
        }
      } catch (err) {
        if (err instanceof ValidationError) {
          return fail(action, err.message);
        }
        return fail(action, (err as Error).message);
      }
    },
  };
}

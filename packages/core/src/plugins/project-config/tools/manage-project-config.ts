import { Type } from "@sinclair/typebox";
import type {
  FloatingPanelConfig,
  FloatingPanelDefaultPosition,
  FloatingPanelDefaultSize,
} from "../../../types.js";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";

const FloatingPanelDefaultSizeParam = Type.Object({
  width: Type.Number({
    description: "Default width in pixels (120 to 2400).",
  }),
  height: Type.Number({
    description: "Default height in pixels (80 to 1800).",
  }),
});

const FloatingPanelDefaultPositionParam = Type.Object({
  anchor: Type.Union([
    Type.Literal("top-left"),
    Type.Literal("top-right"),
    Type.Literal("bottom-left"),
    Type.Literal("bottom-right"),
  ]),
  offsetX: Type.Optional(
    Type.Number({
      description: "Optional horizontal offset in pixels from the anchored edge (0 to 4000, default 20).",
    }),
  ),
  offsetY: Type.Optional(
    Type.Number({
      description: "Optional vertical offset in pixels from the anchored edge (0 to 4000, default 20).",
    }),
  ),
});

const ManageProjectConfigParams = Type.Object({
  action: Type.Union(
    [
      Type.Literal("read"),
      Type.Literal("update_name"),
      Type.Literal("update_welcome_page"),
      Type.Literal("update_side_panel"),
      Type.Literal("add_floating_panel"),
      Type.Literal("update_floating_panel"),
      Type.Literal("remove_floating_panel"),
    ],
    {
      description:
        "`read` returns the current project-level settings (`name`, `welcomePage`, `sidePanel`, and `floatingPanels`). " +
        "`update_name` updates the display name of the project (1 to 64 Unicode characters, no control characters; does not rename the local folder). " +
        "`update_welcome_page` sets or clears the project home page (historically named welcome page) shown on the project home route. " +
        "`update_side_panel` sets or clears the custom side panel HTML shown in the left project panel. " +
        "`add_floating_panel` adds a project-level floating HTML panel (up to 20 per project), with optional defaultSize and defaultPosition. " +
        "`update_floating_panel` updates an existing floating panel's path, name, hidden state, defaultSize, or defaultPosition by id. " +
        "`remove_floating_panel` removes a floating panel by id.",
    },
  ),
  name: Type.Optional(
    Type.String({
      description:
        "Required for `update_name`. New display name for the project (trimmed, non-empty, up to 64 Unicode characters, no control characters).",
    }),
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
  floating_panel_id: Type.Optional(
    Type.String({
      description: "Required for `update_floating_panel` and `remove_floating_panel`. The panel `id` returned by `read` or `add_floating_panel`.",
    }),
  ),
  floating_panel_path: Type.Optional(
    Type.String({
      description:
        "Required for `add_floating_panel`, optional for `update_floating_panel`. Project-relative path of an HTML file (`html` or `htm`, user file outside `.spherse/`, unique among the project's floating panels), e.g. `widgets/status.html`.",
    }),
  ),
  floating_panel_name: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description:
        "Optional display name (up to 64 characters) for `add_floating_panel` or `update_floating_panel`. Pass `null` or empty string on update to clear the custom name.",
    }),
  ),
  floating_panel_hidden: Type.Optional(
    Type.Boolean({
      description:
        "Optional hidden state for `add_floating_panel` or `update_floating_panel`. When `true`, the panel stays configured but is not rendered until shown.",
    }),
  ),
  floating_panel_default_size: Type.Optional(
    Type.Union([FloatingPanelDefaultSizeParam, Type.Null()], {
      description:
        "Optional initial size `{ width, height }` in pixels (used before user drags/resizes or after layout reset; width 120..2400, height 80..1800). Pass `null` on update to clear.",
    }),
  ),
  floating_panel_default_position: Type.Optional(
    Type.Union([FloatingPanelDefaultPositionParam, Type.Null()], {
      description:
        "Optional initial corner anchor `{ anchor: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right', offsetX?, offsetY? }` (used before user drags or after layout reset; offsets 0..4000, default 20). Pass `null` on update to clear.",
    }),
  ),
});

export interface ManageProjectConfigDetails {
  cardType: "manage_project_config";
  action: string;
  name?: string;
  welcomePagePath?: string | null;
  sidePanelPath?: string | null;
  floatingPanels?: FloatingPanelConfig[];
  floatingPanel?: FloatingPanelConfig;
  error?: boolean;
}

type ManageProjectConfigResult = {
  content: { type: "text"; text: string }[];
  details: ManageProjectConfigDetails;
};

export interface ProjectConfigSettings {
  getBasicInfo(): { name: string };
  updateName(name: string): Promise<{ name: string }>;
  getWelcomePageSettings(): { path: string | null };
  updateWelcomePageSettings(path: string | null): Promise<{ path: string | null }>;
  getSidePanelSettings(): { path: string | null };
  updateSidePanelSettings(path: string | null): Promise<{ path: string | null }>;
  getFloatingPanelSettings(): { panels: FloatingPanelConfig[] };
  addFloatingPanel(input: {
    path: string;
    name?: string;
    hidden?: boolean;
    defaultSize?: FloatingPanelDefaultSize;
    defaultPosition?: FloatingPanelDefaultPosition;
  }): Promise<{ panel: FloatingPanelConfig; panels: FloatingPanelConfig[] }>;
  updateFloatingPanel(
    id: string,
    patch: {
      path?: string;
      name?: string | null;
      hidden?: boolean;
      defaultSize?: FloatingPanelDefaultSize | null;
      defaultPosition?: FloatingPanelDefaultPosition | null;
    },
  ): Promise<{ panel: FloatingPanelConfig; panels: FloatingPanelConfig[] }>;
  removeFloatingPanel(id: string): Promise<{ removed: FloatingPanelConfig; panels: FloatingPanelConfig[] }>;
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
      "Read and update project-level settings of this Spherse project: the display name (`name`, action `update_name`, 1 to 64 Unicode characters, no control characters; does not rename the local folder), " +
      "the project home page (`welcomePage`, action `update_welcome_page`, HTML or image shown on the project home route), " +
      "the custom side panel (`sidePanel`, action `update_side_panel`, HTML-only transparent iframe shown in the left project panel), " +
      "and project-level floating panels (`floatingPanels`, actions `add_floating_panel` / `update_floating_panel` / `remove_floating_panel`, up to 20 HTML-only frameless floating overlays). " +
      "Paths are validated: project-relative user files, not inside `.spherse/`, no `..` or drive prefix; home page allows html/htm/png/jpg/jpeg/gif/webp/svg, side panel and floating panels allow html/htm only. " +
      "Ensure the target file already exists before updating config so the UI immediately loads it on config change. " +
      "Project theme CSS is NOT managed here — write `.spherse/theme.css` directly with `write_file` / `copy_file`.",
    parameters: ManageProjectConfigParams,
    async execute(_toolCallId, params) {
      const action = params.action;
      try {
        switch (action) {
          case "read": {
            const { name } = project.getBasicInfo();
            const welcomePage = project.getWelcomePageSettings();
            const sidePanel = project.getSidePanelSettings();
            const { panels: floatingPanels } = project.getFloatingPanelSettings();
            return ok(
              action,
              JSON.stringify({ name, welcomePage, sidePanel, floatingPanels }, null, 2),
              {
                name,
                welcomePagePath: welcomePage.path,
                sidePanelPath: sidePanel.path,
                floatingPanels,
              },
            );
          }
          case "update_name": {
            if (params.name === undefined) {
              return fail(action, "`name` is required for `update_name`.");
            }
            const result = await project.updateName(params.name);
            return ok(action, `Project name updated to "${result.name}".`, {
              name: result.name,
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
          case "add_floating_panel": {
            if (params.floating_panel_path === undefined) {
              return fail(
                action,
                "`floating_panel_path` is required for `add_floating_panel`.",
              );
            }
            const result = await project.addFloatingPanel({
              path: params.floating_panel_path,
              name: params.floating_panel_name ?? undefined,
              hidden: params.floating_panel_hidden,
              defaultSize: params.floating_panel_default_size ?? undefined,
              defaultPosition: params.floating_panel_default_position ?? undefined,
            });
            return ok(
              action,
              `Floating panel "${result.panel.path}" added (id: ${result.panel.id}).`,
              {
                floatingPanel: result.panel,
                floatingPanels: result.panels,
              },
            );
          }
          case "update_floating_panel": {
            if (!params.floating_panel_id) {
              return fail(
                action,
                "`floating_panel_id` is required for `update_floating_panel`.",
              );
            }
            const result = await project.updateFloatingPanel(params.floating_panel_id, {
              path: params.floating_panel_path,
              name: params.floating_panel_name,
              hidden: params.floating_panel_hidden,
              defaultSize: params.floating_panel_default_size,
              defaultPosition: params.floating_panel_default_position,
            });
            return ok(
              action,
              `Floating panel "${result.panel.id}" updated.`,
              {
                floatingPanel: result.panel,
                floatingPanels: result.panels,
              },
            );
          }
          case "remove_floating_panel": {
            if (!params.floating_panel_id) {
              return fail(
                action,
                "`floating_panel_id` is required for `remove_floating_panel`.",
              );
            }
            const result = await project.removeFloatingPanel(params.floating_panel_id);
            return ok(
              action,
              `Floating panel "${result.removed.id}" removed.`,
              {
                floatingPanel: result.removed,
                floatingPanels: result.panels,
              },
            );
          }
          default: {
            return fail(String(action), `Unknown action "${String(action)}".`);
          }
        }
      } catch (err) {
        return fail(action, err instanceof Error ? err.message : String(err));
      }
    },
  };
}

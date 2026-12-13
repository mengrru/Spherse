import { normalizeLocale } from "@spherse/i18n";
import { getViewport } from "../../hooks/use-viewport";
import { useAppStore } from "../../stores/app-store";
import { useSettingsStore } from "../../stores/settings-store";
import { buildHostBaseSnapshot, resolveColorScheme, withContainer } from "../host-snapshot";
import { registerAction } from "../registry";
import { respond } from "../respond";

registerAction("host.get", (_params, ctx) => {
  if (!ctx.hostBridge) {
    respond(ctx, false, { error: "not_supported" });
    return;
  }
  const settings = useSettingsStore.getState();
  const project = useAppStore.getState().projects.get(ctx.projectId);
  const base = buildHostBaseSnapshot(ctx.hostBridge, {
    projectId: ctx.projectId,
    projectName: project?.name ?? "",
    locale: normalizeLocale(settings.locale),
    colorScheme: resolveColorScheme(settings.theme),
    viewport: getViewport(),
    runtimeCapabilities: ctx.featureEnv.runtimeCapabilities,
  });
  respond(ctx, true, withContainer(base, ctx.container ?? "content-preview"));
});

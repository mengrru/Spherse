import { registerAction } from "../registry";
import { isAllowedExternalUrl, isLoopbackUrl, openExternalUrl } from "../../features/browser/open-external-url";

registerAction("openExternalLink", (params, ctx) => {
  const { url } = params as { url?: string };
  if (typeof url !== "string") return;
  const trimmed = url.trim();
  if (!trimmed || !isAllowedExternalUrl(trimmed)) return;
  const excludedOrigins: string[] = [];
  if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
    excludedOrigins.push(window.location.origin);
  }
  if (ctx.resources?.baseUrl) {
    excludedOrigins.push(ctx.resources.baseUrl);
  }
  if (isLoopbackUrl(trimmed, excludedOrigins)) {
    openExternalUrl(trimmed, {
      projectId: ctx.projectId,
      featureEnv: ctx.featureEnv,
      navigate: ctx.navigate,
      openExternal: ctx.openExternal,
      excludedOrigins,
    });
    return;
  }
  void ctx.openExternal?.(trimmed);
});

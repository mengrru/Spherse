import { registerAction } from "../registry";
import { respond } from "../respond";

const MAX_CLIPBOARD_CHARS = 1_048_576;

registerAction("clipboard.writeText", async (params, ctx) => {
  const { text } = params as { text?: unknown };
  if (typeof text !== "string") {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (text.length > MAX_CLIPBOARD_CHARS) {
    respond(ctx, false, { error: "payload_too_large" });
    return;
  }
  const writeText = typeof navigator !== "undefined" ? navigator.clipboard?.writeText : undefined;
  if (typeof writeText !== "function") {
    respond(ctx, false, { error: "not_supported" });
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    respond(ctx, true);
  } catch {
    respond(ctx, false, { error: "clipboard_failed" });
  }
});

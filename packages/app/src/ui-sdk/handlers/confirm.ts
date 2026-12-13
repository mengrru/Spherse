import { useSdkConfirmStore } from "../confirm-store";
import { checkConfirmRateLimit } from "../rate-limit";
import { registerAction } from "../registry";
import { respond } from "../respond";

const MAX_MESSAGE_LENGTH = 2_000;
const MAX_TITLE_LENGTH = 200;
const MAX_BUTTON_LENGTH = 40;

function readOptionalText(value: unknown, maxLength: number): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (trimmed.length > maxLength) return { ok: false };
  return { ok: true, value: trimmed || undefined };
}

registerAction("ui.confirm", async (params, ctx) => {
  const { title, message, confirmText, cancelText, destructive } = params as {
    title?: unknown;
    message?: unknown;
    confirmText?: unknown;
    cancelText?: unknown;
    destructive?: unknown;
  };
  const fail = (error: string) => respond(ctx, false, { error });

  if (typeof message !== "string") return fail("bad_request");
  const trimmedMessage = message.trim();
  if (!trimmedMessage || trimmedMessage.length > MAX_MESSAGE_LENGTH) return fail("bad_request");

  const parsedTitle = readOptionalText(title, MAX_TITLE_LENGTH);
  const parsedConfirm = readOptionalText(confirmText, MAX_BUTTON_LENGTH);
  const parsedCancel = readOptionalText(cancelText, MAX_BUTTON_LENGTH);
  if (!parsedTitle.ok || !parsedConfirm.ok || !parsedCancel.ok) return fail("bad_request");
  if (destructive !== undefined && typeof destructive !== "boolean") return fail("bad_request");

  if (useSdkConfirmStore.getState().pending !== null) return fail("confirm_busy");
  if (!checkConfirmRateLimit(ctx.source)) return fail("rate_limited");

  const pending = useSdkConfirmStore.getState().request({
    projectId: ctx.projectId,
    source: ctx.source,
    container: ctx.container ?? "content-preview",
    title: parsedTitle.value,
    message: trimmedMessage,
    confirmText: parsedConfirm.value,
    cancelText: parsedCancel.value,
    destructive: destructive === true,
  });

  if (!pending) return fail("confirm_busy");

  const confirmed = await pending;
  respond(ctx, true, confirmed);
});

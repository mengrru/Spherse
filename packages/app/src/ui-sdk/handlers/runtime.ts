import { registerAction } from "../registry";
import { respond } from "../respond";

registerAction("runtime.get", (_params, ctx) => {
  respond(ctx, true, ctx.runtime ?? null);
});

import { RpcErrorCode } from "@spherse/contracts";
import { categorizePath, type FsWatchEvent, type PathCategory } from "@spherse/core";
import { RpcAppError } from "../host/index.js";
import { defineChannel } from "../registry/index.js";

const WATCHED_CATEGORIES: ReadonlySet<PathCategory> = new Set([
  "userFiles",
  "rootIndex",
  "changelog",
  "projectConfig",
  "projectTheme",
  "agentTheme",
  "skills",
]);

function shouldReport(relPath: string): boolean {
  const segments = relPath.split("/");
  if (segments.includes("node_modules") || segments.includes(".git")) return false;
  if (segments[segments.length - 1].endsWith(".spdata.tmp")) return false;
  return WATCHED_CATEGORIES.has(categorizePath(relPath));
}

function toBusEventType(kind: FsWatchEvent["kind"]): "rename" | "change" {
  return kind === "change" ? "change" : "rename";
}

export const busFsWatchChannel = defineChannel({
  name: "bus-fs-watch-channel",
  inject: ["project"],
  channel: "fs-watch",
  attach: (ctx, _config, emit) => {
    try {
      const dispose = ctx.on("fs/changed", (event) => {
        const relPath = event.relPath.replace(/\\/g, "/");
        if (!shouldReport(relPath)) return;
        emit({
          type: "change",
          payload: { eventType: toBusEventType(event.kind), path: relPath },
        });
      });
      return () => {
        void dispose();
      };
    } catch (err) {
      throw new RpcAppError(
        RpcErrorCode.AppNotFound,
        err instanceof Error ? err.message : String(err),
      );
    }
  },
});

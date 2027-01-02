import { RpcErrorCode } from "@spherse/contracts";
import { categorizePath, type FsWatchEvent, type PathCategory } from "@spherse/core";
import { RpcAppError } from "../host/index.js";
import { defineChannel } from "../registry/index.js";

const WATCHED_CATEGORIES: ReadonlySet<PathCategory> = new Set([
  "userFiles",
  "rootIndex",
  "projectConfig",
  "projectTheme",
  "agentTheme",
  "skills",
]);

const IGNORED_SEGMENTS: ReadonlySet<string> = new Set(["node_modules", ".git"]);

function normalizeWatchSegment(segment: string): string {
  const colonIdx = segment.indexOf(":");
  const withoutStream = colonIdx === -1 ? segment : segment.slice(0, colonIdx);
  const stripped = withoutStream.replace(/[. ]+$/, "");
  return (stripped.length > 0 ? stripped : segment).toLowerCase();
}

function shouldReport(relPath: string): boolean {
  const segments = relPath.split("/");
  if (segments.some((segment) => IGNORED_SEGMENTS.has(normalizeWatchSegment(segment)))) return false;
  const leaf = segments[segments.length - 1];
  if (leaf.endsWith(".spdata.tmp") || leaf.endsWith(".spsync.tmp")) return false;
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

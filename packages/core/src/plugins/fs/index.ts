import type { Component, Context } from "../../cordis.js";
import { createCopyFileTool } from "./tools/copy-file.js";
import { createEditFileTool } from "./tools/edit-file.js";
import { createGenerateImageTool } from "./tools/generate-image.js";
import { createListFilesTool } from "./tools/list-files.js";
import { createMoveFileTool } from "./tools/move-file.js";
import { createReadFileTool } from "./tools/read-file.js";
import { createSearchContentTool } from "./tools/search-content.js";
import { createWriteFileTool } from "./tools/write-file.js";

export const fsPlugin = {
  name: "fs",
  inject: ["project", "access", "models"],
  apply(ctx: Context) {
    ctx.on("agent/tools", (scope, tools) => {
      const reads = {
        projectRoot: ctx.project.rootPath,
        fsPort: ctx.project.fsPort,
        policy: ctx.access.forAgent(scope.profile),
        supportsImageInput: () => scope.supportsImageInput(),
      };
      const writes = { ...reads, mutex: ctx.project.fileWriteMutex };
      tools.push(
        createReadFileTool(reads),
        createWriteFileTool(writes),
        createEditFileTool(writes),
        createListFilesTool(reads),
        createSearchContentTool(reads),
        createMoveFileTool(writes),
        createCopyFileTool(writes),
        createGenerateImageTool({
          projectRoot: reads.projectRoot,
          fsPort: reads.fsPort,
          policy: reads.policy,
          models: ctx.models,
        }),
      );
    });
  },
} satisfies Component;

import type { Component } from "../cordis.js";
import { compactionPlugin } from "./compaction/index.js";
import { dataPlugin } from "./data/index.js";
import { mcpPlugin } from "./mcp/index.js";
import { triggerPlugin } from "./trigger/index.js";

export const SERVICE_PLUGINS: readonly Component[] = [mcpPlugin, triggerPlugin, dataPlugin, compactionPlugin];

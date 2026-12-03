import type { Component } from "../cordis.js";
import { agentMgmtPlugin } from "./agent-mgmt/index.js";
import { attachmentsPlugin } from "./attachments/index.js";
import { changelogPlugin } from "./changelog/index.js";
import { fsPlugin } from "./fs/index.js";
import { interactionPlugin } from "./interaction/index.js";
import { memoryPlugin } from "./memory/index.js";
import { projectConfigPlugin } from "./project-config/index.js";
import { renderPlugin } from "./render/index.js";
import { skillPlugin } from "./skill/index.js";
import { timePerceptionPlugin } from "./time-perception/index.js";
import { webSearchPlugin } from "./web-search/index.js";

export const TOOL_PLUGINS: readonly Component[] = [
  fsPlugin,
  skillPlugin,
  changelogPlugin,
  renderPlugin,
  agentMgmtPlugin,
  interactionPlugin,
  projectConfigPlugin,
  webSearchPlugin,
  attachmentsPlugin,
  timePerceptionPlugin,
  memoryPlugin,
];

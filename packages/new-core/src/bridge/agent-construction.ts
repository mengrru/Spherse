import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import type { Logger } from "../logger.js";
import type { AgentProfile } from "../types.js";
import type { ProjectService } from "../services/project/project-service.js";
import type { AccessService } from "../services/access/access-service.js";
import type { ModelsService } from "../services/models/models-service.js";
import type { RunConfigSource } from "../services/sessions/run-config.js";
import { readContextFiles, type ContextFile } from "../services/session/read-context-files.js";
import { createModelResolver } from "../services/session/model-resolver.js";
import { selectTools, type ContextBlock, type Contributions } from "../services/session/contributions.js";
import { escapeXmlAttr } from "../utils/xml-escape.js";
import { composeStreamFn } from "./stream.js";

export interface SessionMeta {
  name: string;
  alias?: string;
  slug: string;
  sessionId: string;
}

export function serializeBlocks(blocks: ReadonlyArray<ContextBlock | null>): string {
  const rendered = blocks
    .filter((b): b is ContextBlock => b !== null)
    .map((b) => b.render())
    .filter((text) => text.trim() !== "");
  if (rendered.length === 0) return "";
  return rendered.join("\n\n");
}

export function buildProjectInstructions(content: string): ContextBlock | null {
  if (content.trim() === "") return null;
  return {
    kind: "project-instructions",
    render: () => `<project-instructions>\n${content}\n</project-instructions>`,
  };
}

export function buildAgentProfile(content: string): ContextBlock | null {
  if (content.trim() === "") return null;
  return {
    kind: "agent-profile",
    render: () => `<agent-profile>\n${content}\n</agent-profile>`,
  };
}

export function buildSessionContext(meta: SessionMeta): ContextBlock {
  return {
    kind: "session-context",
    render: () => {
      const lines = [`agent-name: ${meta.name}`];
      if (meta.alias) {
        lines.push(`agent-alias: ${meta.alias}`);
      }
      lines.push(`agent-slug: ${meta.slug}`);
      lines.push(`session-id: ${meta.sessionId}`);
      return `<session-context>\n${lines.join("\n")}\n</session-context>`;
    },
  };
}

export function buildPreloadedContext(files: ContextFile[]): ContextBlock | null {
  if (files.length === 0) return null;
  return {
    kind: "preloaded-context",
    render: () => {
      const rendered = files
        .map((f) => `<context-file path="${escapeXmlAttr(f.path)}">\n${f.content}\n</context-file>`)
        .join("\n");
      return `<preloaded-context>\n${rendered}\n</preloaded-context>`;
    },
  };
}

export interface AgentPromptInput {
  readonly profile: AgentProfile;
  readonly sessionId: string;
  readonly contributions: Contributions;
  readonly project: ProjectService;
  readonly access: AccessService;
}

export interface AgentPrompt {
  readonly systemPrompt: string;
  readonly tools: AgentTool[];
}

export async function buildAgentPrompt(input: AgentPromptInput): Promise<AgentPrompt> {
  const { profile, sessionId, contributions, project, access } = input;
  const agentsMd = await project.readIndex();
  const files = await readContextFiles(
    project.rootPath,
    project.fsPort,
    profile.context,
    () => access.forAgent(profile),
  );
  const blocks: Array<ContextBlock | null> = [
    buildProjectInstructions(agentsMd),
    buildAgentProfile(profile.systemPrompt),
    buildSessionContext({
      name: profile.name,
      alias: profile.alias,
      slug: profile.slug,
      sessionId,
    }),
    buildPreloadedContext(files),
    ...contributions.blocks,
  ];
  const tools = [
    ...selectTools(contributions.tools, profile.tools ?? []),
    ...contributions.featureTools,
  ];
  return { systemPrompt: serializeBlocks(blocks), tools };
}

export interface AgentInput extends AgentPromptInput {
  readonly models: ModelsService;
  readonly runConfig: RunConfigSource;
  readonly logger: Logger;
}

export async function constructAgent(input: AgentInput): Promise<Agent> {
  const { systemPrompt, tools } = await buildAgentPrompt(input);
  const { profile, contributions, models, runConfig, logger } = input;

  const model = createModelResolver(models).resolveFor(profile, runConfig.current().defaultModel);
  if (!model) {
    logger.warn("model not resolvable, agent will wait for model config: %s", profile.id);
  }

  const streamFn = composeStreamFn(models, runConfig.current().sampling, contributions.streamDecorators);
  const projectors = contributions.contextProjectors;

  return new Agent({
    initialState: {
      systemPrompt,
      model,
      thinkingLevel: profile.thinkingLevel ?? runConfig.current().thinkingLevel ?? "medium",
      tools,
    },
    sessionId: input.sessionId,
    streamFn,
    convertToLlm(messages) {
      let projected: AgentMessage[] = messages;
      for (const projector of projectors) {
        projected = projector(projected);
      }
      return projected.filter(
        (m) => m.role === "system" || m.role === "user" || m.role === "assistant" || m.role === "toolResult",
      ) as Message[];
    },
  });
}

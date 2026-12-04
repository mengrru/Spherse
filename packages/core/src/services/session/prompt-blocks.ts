import type { ContextBlock } from "./events.js";
import type { AccessService } from "../access/access-service.js";
import type { ProjectService } from "../project/project-service.js";
import type { AgentProfile } from "../../types.js";
import { readContextFiles, type ContextFile } from "./read-context-files.js";
import { escapeXmlAttr } from "../../utils/xml-escape.js";

export interface RenderedBlock {
  readonly kind: string;
  readonly priority: number;
  readonly text: string;
}

export interface SessionMeta {
  name: string;
  alias?: string;
  slug: string;
  sessionId: string;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function orderBlocks(
  blocks: ReadonlyArray<ContextBlock | null>,
  defaultPriority: number,
  onRenderError?: (err: unknown, block: ContextBlock) => void,
): RenderedBlock[] {
  const rendered: RenderedBlock[] = [];
  for (const block of blocks) {
    if (block === null) continue;
    let text: string;
    try {
      text = block.render();
    } catch (err) {
      onRenderError?.(err, block);
      continue;
    }
    if (text.trim() === "") continue;
    rendered.push({ kind: block.kind, priority: block.priority ?? defaultPriority, text });
  }
  rendered.sort(
    (left, right) =>
      right.priority - left.priority ||
      compareText(left.kind, right.kind) ||
      compareText(left.text, right.text),
  );
  return rendered;
}

export function serializeBlocks(
  blocks: ReadonlyArray<ContextBlock | null>,
  defaultPriority = 0,
  onRenderError?: (err: unknown, block: ContextBlock) => void,
): string {
  return orderBlocks(blocks, defaultPriority, onRenderError)
    .map((block) => block.text)
    .join("\n\n");
}

export function buildProjectInstructions(content: string): ContextBlock | null {
  if (content.trim() === "") return null;
  return {
    kind: "project-instructions",
    priority: 1000,
    render: () => `<project-instructions>\n${content}\n</project-instructions>`,
  };
}

export function buildAgentProfile(content: string): ContextBlock | null {
  if (content.trim() === "") return null;
  return {
    kind: "agent-profile",
    priority: 900,
    render: () => `<agent-profile>\n${content}\n</agent-profile>`,
  };
}

export function buildSessionContext(meta: SessionMeta): ContextBlock {
  return {
    kind: "session-context",
    priority: 800,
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
    priority: 700,
    render: () => {
      const rendered = files
        .map((f) => `<context-file path="${escapeXmlAttr(f.path)}">\n${f.content}\n</context-file>`)
        .join("\n");
      return `<preloaded-context>\n${rendered}\n</preloaded-context>`;
    },
  };
}

export interface SystemPromptInput {
  readonly profile: AgentProfile;
  readonly sessionId: string;
  readonly blocks: ReadonlyArray<ContextBlock | null>;
  readonly project: ProjectService;
  readonly access: AccessService;
  readonly defaultPriority: number;
  readonly onRenderError?: (err: unknown, block: ContextBlock) => void;
}

export async function buildSystemPrompt(input: SystemPromptInput): Promise<string> {
  const { profile, sessionId, blocks, project, access, defaultPriority, onRenderError } = input;
  const agentsMd = await project.readIndex();
  const files = await readContextFiles(
    project.rootPath,
    project.fsPort,
    profile.context,
    () => access.forAgent(profile),
  );
  return serializeBlocks(
    [
      buildProjectInstructions(agentsMd),
      buildAgentProfile(profile.systemPrompt),
      buildSessionContext({ name: profile.name, alias: profile.alias, slug: profile.slug, sessionId }),
      buildPreloadedContext(files),
      ...blocks,
    ],
    defaultPriority,
    onRenderError,
  );
}

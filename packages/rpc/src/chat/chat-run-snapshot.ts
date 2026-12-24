import type { SessionsService } from "@spherse/core";

type CoreEventHandler = Parameters<SessionsService["sendMessage"]>[3];
type CoreEvent = Parameters<CoreEventHandler>[0];

export interface AssistantStreamFrame {
  readonly type: "assistant_stream";
  readonly streamId: string;
  readonly text: string;
}

export interface ToolStartFrame {
  readonly type: "tool_start";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
}

export interface ToolUpdateFrame {
  readonly type: "tool_update";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly partialResult: unknown;
}

export type EphemeralChatFrame = AssistantStreamFrame | ToolStartFrame | ToolUpdateFrame;

export function extractAssistantText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      text += (block as { text: string }).text;
    }
  }
  return text;
}

function toArgsRecord(args: unknown): Record<string, unknown> {
  return typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
}

export class EphemeralEventProjector {
  private streamCounter = 0;
  private currentStreamId?: string;

  reset(): void {
    this.streamCounter = 0;
    this.currentStreamId = undefined;
  }

  clearStream(): void {
    this.currentStreamId = undefined;
  }

  project(event: CoreEvent): EphemeralChatFrame | undefined {
    switch (event.type) {
      case "message_start": {
        const message = event.message as { role?: unknown } | undefined;
        if (message?.role !== "assistant") return undefined;
        this.streamCounter += 1;
        this.currentStreamId = `s${this.streamCounter}`;
        return { type: "assistant_stream", streamId: this.currentStreamId, text: "" };
      }
      case "message_update": {
        const message = event.message as { role?: unknown; content?: unknown } | undefined;
        if (message?.role !== "assistant") return undefined;
        if (this.currentStreamId === undefined) {
          this.streamCounter += 1;
          this.currentStreamId = `s${this.streamCounter}`;
        }
        return {
          type: "assistant_stream",
          streamId: this.currentStreamId,
          text: extractAssistantText(message.content),
        };
      }
      case "tool_execution_start":
        return {
          type: "tool_start",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: toArgsRecord(event.args),
        };
      case "tool_execution_update":
        return {
          type: "tool_update",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: toArgsRecord(event.args),
          partialResult: event.partialResult,
        };
      default:
        return undefined;
    }
  }
}

export class RunSnapshot {
  private assistantStream?: AssistantStreamFrame;
  private readonly tools = new Map<string, ToolStartFrame | ToolUpdateFrame>();

  reset(): void {
    this.assistantStream = undefined;
    this.tools.clear();
  }

  get inFlight(): readonly EphemeralChatFrame[] {
    const frames: EphemeralChatFrame[] = [];
    if (this.assistantStream !== undefined) {
      frames.push(this.assistantStream);
    }
    for (const frame of this.tools.values()) {
      frames.push(frame);
    }
    return frames;
  }

  record(frame: EphemeralChatFrame): void {
    if (frame.type === "assistant_stream") {
      this.assistantStream = frame;
      return;
    }
    this.tools.set(frame.toolCallId, frame);
  }

  clearAssistantStream(): void {
    this.assistantStream = undefined;
  }

  clearTool(toolCallId: string): void {
    this.tools.delete(toolCallId);
  }
}

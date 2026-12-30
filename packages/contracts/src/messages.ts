import { Type, type Static } from "@sinclair/typebox";

const OPEN_OBJECT = { additionalProperties: Type.Unknown() } as const;

export const textContentSchema = Type.Object(
  {
    type: Type.Literal("text"),
    text: Type.String(),
  },
  OPEN_OBJECT,
);

export const imageContentSchema = Type.Object(
  {
    type: Type.Literal("image"),
    data: Type.String(),
    mimeType: Type.String(),
  },
  OPEN_OBJECT,
);

export const thinkingContentSchema = Type.Object(
  {
    type: Type.Literal("thinking"),
    thinking: Type.String(),
  },
  OPEN_OBJECT,
);

export const toolCallContentSchema = Type.Object(
  {
    type: Type.Literal("toolCall"),
    id: Type.String(),
    name: Type.String(),
    arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  OPEN_OBJECT,
);

export const userOrToolContentBlockSchema = Type.Union([
  textContentSchema,
  imageContentSchema,
]);

export const assistantContentBlockSchema = Type.Union([
  textContentSchema,
  thinkingContentSchema,
  toolCallContentSchema,
]);

export const userMessageSchema = Type.Object(
  {
    role: Type.Literal("user"),
    content: Type.Union([Type.String(), Type.Array(userOrToolContentBlockSchema)]),
    timestamp: Type.Optional(Type.Number()),
    _attachments: Type.Optional(Type.Array(Type.Unknown())),
  },
  OPEN_OBJECT,
);

export const assistantMessageSchema = Type.Object(
  {
    role: Type.Literal("assistant"),
    content: Type.Array(assistantContentBlockSchema),
    api: Type.Optional(Type.String()),
    provider: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    stopReason: Type.Optional(Type.String()),
    errorMessage: Type.Optional(Type.String()),
    timestamp: Type.Optional(Type.Number()),
  },
  OPEN_OBJECT,
);

export const toolResultMessageSchema = Type.Object(
  {
    role: Type.Literal("toolResult"),
    toolCallId: Type.String(),
    toolName: Type.String(),
    content: Type.Array(userOrToolContentBlockSchema),
    details: Type.Optional(Type.Unknown()),
    isError: Type.Optional(Type.Boolean()),
    timestamp: Type.Optional(Type.Number()),
  },
  OPEN_OBJECT,
);

export const systemMessageSchema = Type.Object(
  {
    role: Type.Literal("system"),
    content: Type.Union([Type.String(), Type.Array(textContentSchema)]),
    timestamp: Type.Optional(Type.Number()),
  },
  OPEN_OBJECT,
);

export const legacyAgentMessageSchema = Type.Object(
  {
    role: Type.Union([
      Type.Literal("bashExecution"),
      Type.Literal("custom"),
      Type.Literal("branchSummary"),
      Type.Literal("compactionSummary"),
    ]),
    timestamp: Type.Optional(Type.Number()),
  },
  OPEN_OBJECT,
);

export const agentMessageSchema = Type.Union([
  userMessageSchema,
  assistantMessageSchema,
  toolResultMessageSchema,
  systemMessageSchema,
  legacyAgentMessageSchema,
]);

export const schemas = {
  textContent: textContentSchema,
  imageContent: imageContentSchema,
  thinkingContent: thinkingContentSchema,
  toolCallContent: toolCallContentSchema,
  userOrToolContentBlock: userOrToolContentBlockSchema,
  assistantContentBlock: assistantContentBlockSchema,
  userMessage: userMessageSchema,
  assistantMessage: assistantMessageSchema,
  toolResultMessage: toolResultMessageSchema,
  systemMessage: systemMessageSchema,
  legacyAgentMessage: legacyAgentMessageSchema,
  agentMessage: agentMessageSchema,
} as const;

export type TextContentContract = Static<typeof textContentSchema>;
export type ImageContentContract = Static<typeof imageContentSchema>;
export type ThinkingContentContract = Static<typeof thinkingContentSchema>;
export type ToolCallContentContract = Static<typeof toolCallContentSchema>;
export type UserOrToolContentBlockContract = Static<typeof userOrToolContentBlockSchema>;
export type AssistantContentBlockContract = Static<typeof assistantContentBlockSchema>;
export type UserMessageContract = Static<typeof userMessageSchema>;
export type AssistantMessageContract = Static<typeof assistantMessageSchema>;
export type ToolResultMessageContract = Static<typeof toolResultMessageSchema>;
export type SystemMessageContract = Static<typeof systemMessageSchema>;
export type LegacyAgentMessageContract = Static<typeof legacyAgentMessageSchema>;
export type AgentMessageContract = Static<typeof agentMessageSchema>;

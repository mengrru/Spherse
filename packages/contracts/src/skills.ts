import { Type, type Static } from "@sinclair/typebox";

const skillDefinition = Type.Object({
  name: Type.String(),
  description: Type.String(),
  instructions: Type.String(),
  filePath: Type.String(),
  source: Type.Union([Type.Literal("builtin"), Type.Literal("project")]),
  files: Type.Array(Type.String()),
  version: Type.Optional(Type.String()),
});

const skillSummary = Type.Object(
  {
    name: Type.String(),
    description: Type.String(),
    filePath: Type.String(),
    source: Type.Union([Type.Literal("builtin"), Type.Literal("project")]),
    files: Type.Array(Type.String()),
    version: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export const schemas = {
  skillDefinition,
  skillSummary,
  skillListResponse: Type.Array(skillSummary),
} as const;

export type SkillDefinitionContract = Static<typeof skillDefinition>;
export type SkillSummaryContract = Static<typeof skillSummary>;
export type SkillListResponse = Static<typeof schemas.skillListResponse>;

import { Type, type Static } from "@sinclair/typebox";
import { parseContract } from "./common.js";

const previewTicketResponse = Type.Object({
  ticket: Type.String({ minLength: 1 }),
  expiresAt: Type.Number(),
});

export const schemas = {
  previewTicketResponse,
} as const;

export type PreviewTicketResponse = Static<typeof previewTicketResponse>;

export function parsePreviewTicketResponse(payload: unknown): PreviewTicketResponse {
  return parseContract(previewTicketResponse, payload);
}

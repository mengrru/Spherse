import type { ImageGenerationErrorCode, ImageSearchCardDetails } from "@spherse/core";

export interface HtmlCard {
  type: "html";
  html?: string;
  file_path?: string;
  title?: string;
  width?: number;
  height?: number;
  max_width?: number;
  max_height?: number;
}

export interface ImageCard {
  type: "image";
  status: "generating" | "done" | "error";
  path?: string;
  prompt: string;
  model?: string;
  mimeType?: string;
  errorMessage?: string;
  errorCode?: ImageGenerationErrorCode;
  errorParams?: Record<string, string | number>;
}

export interface CommandCard {
  type: "command";
  status: "pending_approval" | "running" | "completed" | "error";
  command: string;
  cwd?: string;
  stdout: string;
  stderr: string;
  exitCode?: number;
  durationMs?: number;
  timedOut?: boolean;
  aborted?: boolean;
  rejected?: boolean;
  requestId?: string;
}

export interface ApprovalCard {
  type: "approval";
  status: "pending" | "approved" | "rejected";
  toolName: string;
  args: Record<string, unknown>;
  requestId?: string;
}

export interface QuestionCard {
  type: "question";
  status: "pending" | "answered" | "timeout";
  question: string;
  options?: string[];
  answer?: string;
  requestId?: string;
}

export type ImageSearchCard = ImageSearchCardDetails;

export type ChatCard = HtmlCard | ImageCard | ImageSearchCard | CommandCard | ApprovalCard | QuestionCard;

export interface ToolCallInfo {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result?: string;
  partialResult?: string;
  status: "running" | "completed" | "error";
  _card?: ChatCard;
}

export type ChatAttachment =
  | {
      type: "image";
      path: string;
      mimeType: string;
      width?: number;
      height?: number;
    }
  | {
      type: "file";
      path: string;
      mimeType: string;
      name: string;
      size?: number;
    };

export type SendableAttachment = ChatAttachment;

export interface DraftAttachment {
  id: string;
  kind: "image" | "file";
  name: string;
  size?: number;
  status: "compressing" | "uploading" | "ready";
  path?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  localPreviewUrl?: string;
}

export interface AttachedImage {
  path: string;
  mimeType: string;
  width?: number;
  height?: number;
  previewUrl: string;
}

export interface SendableImage {
  path: string;
  mimeType: string;
  width?: number;
  height?: number;
}

export interface FileChangeOp {
  toolCallId: string;
  toolName: "write_file" | "edit_file";
  args: Record<string, unknown>;
}

export interface FileChangeCard {
  path: string;
  ops: FileChangeOp[];
}

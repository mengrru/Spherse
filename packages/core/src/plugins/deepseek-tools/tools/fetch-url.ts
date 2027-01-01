import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import {
  collapseInlineText,
  isRecord,
  MAX_HTTP_URL_LENGTH,
  postDeepSeekJson,
  truncateText,
  validateHttpUrl,
} from "../client.js";

export const FETCH_URL_TOOL_NAME = "fetch_url";

const TIMEOUT_MS = 60_000;

const FetchUrlParams = Type.Object({
  url: Type.String({
    minLength: 1,
    maxLength: MAX_HTTP_URL_LENGTH,
    description: "Public HTTP or HTTPS URL of the webpage to fetch (no credentials, <=8192 chars).",
  }),
});

export interface FetchUrlDetails {
  url: string;
  title: string;
  contentLength: number;
}

export interface FetchUrlDeps {
  fetch?: typeof fetch;
  getApiKey: () => string | undefined;
  timeoutMs?: number;
}

export function parseFetchResponse(body: unknown): { title: string; content: string } {
  if (!isRecord(body)) return { title: "", content: "" };
  const title = typeof body.title === "string" ? collapseInlineText(body.title) : "";
  const content = typeof body.content === "string" ? body.content.trim() : "";
  return { title, content };
}

export function formatFetchResult(url: string, title: string, content: string): string {
  const parts: string[] = [];
  if (title) parts.push(`# ${title}`);
  parts.push(`Source: ${url}`);
  parts.push(content || "(Page returned no extractable text content.)");
  return parts.join("\n\n");
}

export function createFetchUrlTool(
  deps: FetchUrlDeps,
): TypeBoxAgentTool<typeof FetchUrlParams, FetchUrlDetails> {
  const doFetch = deps.fetch ?? fetch;
  const getApiKey = deps.getApiKey;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;

  return {
    name: FETCH_URL_TOOL_NAME,
    label: "Fetch URL",
    description:
      "Fetch a public web page via DeepSeek Fetch API and return its title and Markdown content. Useful for reading articles, documentation, or links found via web_search.",
    parameters: FetchUrlParams,
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) {
        throw new Error("Fetch URL was aborted.");
      }
      const apiKey = getApiKey();
      if (!apiKey) {
        throw new Error("Fetch URL is not available: DeepSeek API Key is not configured in settings.");
      }

      const normalizedUrl = validateHttpUrl(typeof params.url === "string" ? params.url : "");

      const parsed = await postDeepSeekJson({
        path: "/fetch",
        apiKey,
        body: { url: normalizedUrl },
        fetch: doFetch,
        signal,
        timeoutMs,
        label: "Fetch URL",
      });

      const { title, content } = parseFetchResponse(parsed);
      const details: FetchUrlDetails = {
        url: normalizedUrl,
        title: truncateText(title, 240),
        contentLength: content.length,
      };

      return {
        content: [{ type: "text" as const, text: formatFetchResult(normalizedUrl, title, content) }],
        details,
      };
    },
  };
}

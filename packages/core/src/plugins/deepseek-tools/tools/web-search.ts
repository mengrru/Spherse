import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import {
  collapseInlineText,
  escapeLinkText,
  escapeLinkUrl,
  isRecord,
  postDeepSeekJson,
  sanitizeExternalUrl,
  truncateText,
} from "../client.js";

export const WEB_SEARCH_TOOL_NAME = "web_search";

const DEFAULT_COUNT = 10;
const MIN_COUNT = 1;
const MAX_COUNT = 50;
const MAX_QUERY_CHARS = 10_000;
const TIMEOUT_MS = 60_000;

const WebSearchParams = Type.Object({
  query: Type.String({
    minLength: 1,
    maxLength: MAX_QUERY_CHARS,
    description:
      'Search query (1-10000 chars, non-empty). Supports operators: site:example.com, -site:example.com, -exclude, "exact phrase", lang:zh,en, after:2025-01-01, before:2026-06-01.',
  }),
  count: Type.Optional(
    Type.Integer({
      minimum: MIN_COUNT,
      maximum: MAX_COUNT,
      description: "Number of results to return (1-50, default 10).",
    }),
  ),
  ori_question: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: MAX_QUERY_CHARS,
      description: "Optional original user question that triggered this search, to improve intent understanding.",
    }),
  ),
  need_content: Type.Optional(
    Type.Boolean({
      description:
        "Whether to include full page body text in each result (default false). Keep false unless full page text is needed.",
    }),
  ),
});

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  summary: string;
  content: string;
  siteName?: string;
  date?: string;
  rerankScore?: number;
  authority?: number;
}

export interface WebSearchSource {
  title: string;
  url: string;
  siteName?: string;
  date?: string;
}

export interface WebSearchDetails {
  query: string;
  count: number;
  sources: WebSearchSource[];
}

export interface WebSearchDeps {
  fetch?: typeof fetch;
  getApiKey: () => string | undefined;
  timeoutMs?: number;
}

export function parseTextSearchResponse(body: unknown): WebSearchResultItem[] {
  if (!isRecord(body) || !Array.isArray(body.results)) return [];
  const items: WebSearchResultItem[] = [];
  for (const raw of body.results) {
    if (items.length >= MAX_COUNT) break;
    if (!isRecord(raw)) continue;
    const url = sanitizeExternalUrl(raw.url);
    if (!url) continue;
    const rawTitle = typeof raw.title === "string" ? collapseInlineText(raw.title) : "";
    const title = rawTitle || url;
    const snippet = typeof raw.snippet === "string" ? raw.snippet.trim() : "";
    const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
    const content = typeof raw.content === "string" ? raw.content.trim() : "";
    const siteName = typeof raw.site_name === "string" ? collapseInlineText(raw.site_name) || undefined : undefined;
    const date = typeof raw.date === "string" ? collapseInlineText(raw.date) || undefined : undefined;
    const rerankScore = typeof raw.rerank_score === "number" && Number.isFinite(raw.rerank_score) ? raw.rerank_score : undefined;
    const authority = typeof raw.authority === "number" && Number.isFinite(raw.authority) ? raw.authority : undefined;
    items.push({
      title,
      url,
      snippet,
      summary,
      content,
      ...(siteName ? { siteName } : {}),
      ...(date ? { date } : {}),
      ...(rerankScore !== undefined ? { rerankScore } : {}),
      ...(authority !== undefined ? { authority } : {}),
    });
  }
  return items;
}

export function formatTextSearchResults(query: string, items: readonly WebSearchResultItem[]): string {
  if (items.length === 0) {
    return `No search results found for: ${query}`;
  }
  const blocks = items.map((item, idx) => {
    const lines: string[] = [];
    lines.push(`${idx + 1}. [${escapeLinkText(item.title)}](${escapeLinkUrl(item.url)})`);
    const meta: string[] = [];
    if (item.siteName) meta.push(item.siteName);
    if (item.date) meta.push(item.date);
    if (meta.length > 0) lines.push(`   ${meta.join(" · ")}`);
    const desc = item.summary || item.snippet;
    if (desc) lines.push(`   ${desc}`);
    if (item.content) lines.push(`\n${item.content}`);
    return lines.join("\n");
  });
  return blocks.join("\n\n");
}

export function createWebSearchTool(
  deps: WebSearchDeps,
): TypeBoxAgentTool<typeof WebSearchParams, WebSearchDetails> {
  const doFetch = deps.fetch ?? fetch;
  const getApiKey = deps.getApiKey;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;

  return {
    name: WEB_SEARCH_TOOL_NAME,
    label: "Web Search",
    description:
      "Search the web via DeepSeek Search API for up-to-date information (news, docs, versions, facts). Returns ranked structured search results with summaries and source URLs. Supports operators like site:, -site:, \"phrase\", lang:, after:, before:. Cite relevant sources in your answer.",
    parameters: WebSearchParams,
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) {
        throw new Error("Web search was aborted.");
      }
      const apiKey = getApiKey();
      if (!apiKey) {
        throw new Error("Web search is not available: DeepSeek API Key is not configured in settings.");
      }

      const query = typeof params.query === "string" ? params.query.trim() : "";
      if (!query) {
        throw new Error("Web search query must not be empty.");
      }
      if (query.length > MAX_QUERY_CHARS) {
        throw new Error(`Web search query exceeds maximum length of ${MAX_QUERY_CHARS} characters.`);
      }

      const count = params.count ?? DEFAULT_COUNT;
      if (!Number.isInteger(count) || count < MIN_COUNT || count > MAX_COUNT) {
        throw new Error(`count must be an integer between ${MIN_COUNT} and ${MAX_COUNT}.`);
      }

      const oriQuestion =
        typeof params.ori_question === "string" ? params.ori_question.trim() : "";
      if (oriQuestion.length > MAX_QUERY_CHARS) {
        throw new Error(`ori_question exceeds maximum length of ${MAX_QUERY_CHARS} characters.`);
      }

      const needContent = params.need_content === true;
      const body: Record<string, unknown> = {
        type: "text",
        query,
        count,
        need_content: needContent,
      };
      if (oriQuestion) {
        body.ori_question = oriQuestion;
      }

      const parsed = await postDeepSeekJson({
        path: "/search",
        apiKey,
        body,
        fetch: doFetch,
        signal,
        timeoutMs,
        label: "Web search",
      });

      const items = parseTextSearchResponse(parsed);
      const details: WebSearchDetails = {
        query: truncateText(query, 500),
        count: items.length,
        sources: items.map((item) => ({
          title: truncateText(item.title, 240),
          url: item.url,
          ...(item.siteName ? { siteName: truncateText(item.siteName, 120) } : {}),
          ...(item.date ? { date: truncateText(item.date, 40) } : {}),
        })),
      };

      return {
        content: [{ type: "text" as const, text: formatTextSearchResults(query, items) }],
        details,
      };
    },
  };
}

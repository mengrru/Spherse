import {
  createPromptMarketplaceClient,
  DEFAULT_PROMPT_MARKETPLACE_BASE_URL,
  promptFallbackChain,
  type MarketplaceFetch,
  type PromptMarketplaceClient,
} from "@spherse/rpc/marketplace";
import { marketplaceUserAgent } from "./marketplace.js";

export { promptFallbackChain };

export const PROMPTS_BASE_URL =
  process.env.SPHERSE_PROMPT_MARKETPLACE_BASE_URL ?? DEFAULT_PROMPT_MARKETPLACE_BASE_URL;

export type PromptMarketplaceService = PromptMarketplaceClient;

export function createPromptMarketplaceService(options?: {
  fetchFn?: MarketplaceFetch;
  baseUrl?: string;
  cacheTtlMs?: number;
}): PromptMarketplaceService {
  return createPromptMarketplaceClient({
    fetchFn: options?.fetchFn,
    baseUrl: options?.baseUrl ?? PROMPTS_BASE_URL,
    cacheTtlMs: options?.cacheTtlMs,
    headers: () => ({ "User-Agent": marketplaceUserAgent() }),
  });
}

export const promptMarketplaceService: PromptMarketplaceService = createPromptMarketplaceService();

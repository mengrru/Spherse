import { useQuery } from "@tanstack/react-query";
import type { Locale } from "@spherse/i18n";
import type { GlobalRpcClient } from "../lib/rpc/typed";
import { queryClient } from "./client";
import { marketplaceQueryKeys } from "./keys";

export function promptLanguageFromLocale(locale: Locale): string {
  switch (locale) {
    case "zh-CN":
      return "zh-cn";
    case "zh-TW":
      return "zh-tw";
    default:
      return "en-us";
  }
}

export function marketplacePromptsQueryOptions(
  rpc: GlobalRpcClient | null,
  language: string,
  enabled: boolean,
) {
  return {
    queryKey: marketplaceQueryKeys.prompts(language),
    queryFn: () => {
      if (!rpc) throw new Error("GlobalRpcClient unavailable");
      return rpc.call("marketplace.prompts", { language });
    },
    enabled: enabled && rpc !== null,
    staleTime: 0,
  };
}

export function useMarketplacePrompts(
  rpc: GlobalRpcClient | null,
  language: string,
  enabled: boolean,
) {
  return useQuery(marketplacePromptsQueryOptions(rpc, language, enabled));
}

export async function invalidateMarketplacePromptQueries(language: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: marketplaceQueryKeys.prompts(language) });
}

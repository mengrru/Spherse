import { useQuery } from "@tanstack/react-query";
import type { GlobalRpcClient } from "../lib/rpc/typed";
import { queryClient } from "./client";
import { marketplaceQueryKeys } from "./keys";

export function useMarketplaceProjects(rpc: GlobalRpcClient, enabled: boolean) {
  return useQuery({
    queryKey: marketplaceQueryKeys.projects(),
    queryFn: () => rpc.call("marketplace.projects"),
    enabled,
    staleTime: 0,
  });
}

export async function invalidateMarketplaceProjectQueries(): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: marketplaceQueryKeys.projects() });
}

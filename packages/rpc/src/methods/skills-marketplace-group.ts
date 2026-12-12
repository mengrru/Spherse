import { parseContract, schemas, type MarketplaceManifestResponse } from "@spherse/contracts";
import { defineAppGroup } from "../registry/index.js";

export interface SkillsMarketplaceGroupConfig {
  listMarketplace(): Promise<MarketplaceManifestResponse>;
}

export const skillsMarketplaceGroup = defineAppGroup<SkillsMarketplaceGroupConfig>({
  name: "rpc-skills-marketplace",
  methods: {
    "skills.listMarketplace": (_ctx, config) => {
      const { listMarketplace } = config;
      return async () => parseContract(schemas.marketplaceManifestResponse, await listMarketplace());
    },
  },
});

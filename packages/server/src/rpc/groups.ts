import {
  agentsGroup,
  chatGroup,
  connectionGroup,
  contentGroup,
  dataGroup,
  debugGroup,
  marketplaceGroup,
  mcpGroup,
  memoryGroup,
  sessionsGroup,
  settingsGlobalGroup,
  settingsProjectGroup,
  skillsGroup,
  skillsMarketplaceGroup,
  skillsMarketplaceInstallGroup,
  triggersGroup,
  type ConnectionGroupConfig,
  type MarketplaceGroupConfig,
  type SettingsGlobalGroupConfig,
  type SkillsMarketplaceGroupConfig,
  type SkillsMarketplaceInstallGroupConfig,
} from "@spherse/rpc/methods";
import { busAgentSessionChannels, busFsWatchChannel, busTriggerChannel } from "@spherse/rpc/bus";
import type { AnyRpcChannel, AnyRpcGroup } from "@spherse/rpc/registry";
import { marketplaceService } from "../marketplace.js";
import { debugChannel } from "./debug-channel.js";
import { imagesExportGroup } from "./images-export-group.js";
import { skillsInstallGroup } from "./skills-install-group.js";

export type AppRpcConfig = ConnectionGroupConfig &
  SettingsGlobalGroupConfig &
  SkillsMarketplaceGroupConfig &
  MarketplaceGroupConfig;

export type ProjectRpcConfig = SkillsMarketplaceInstallGroupConfig;

export const projectRpcConfig: ProjectRpcConfig = {
  skillsMarketplace: marketplaceService,
};

export const projectRpcGroups: readonly AnyRpcGroup[] = [
  sessionsGroup,
  agentsGroup,
  mcpGroup,
  memoryGroup,
  triggersGroup,
  contentGroup,
  dataGroup,
  settingsProjectGroup,
  debugGroup,
  skillsGroup,
  skillsMarketplaceInstallGroup,
  skillsInstallGroup,
  imagesExportGroup,
];

export const projectRpcChannels: readonly AnyRpcChannel[] = [
  busAgentSessionChannels,
  busTriggerChannel,
  busFsWatchChannel,
];

export const appRpcGroups: readonly AnyRpcGroup[] = [
  connectionGroup,
  chatGroup,
  settingsGlobalGroup,
  skillsMarketplaceGroup,
  marketplaceGroup,
];

export const appRpcChannels: readonly AnyRpcChannel[] = [debugChannel];

import {
  agentsGroup,
  chatGroup,
  connectionGroup,
  contentGroup,
  dataGroup,
  debugGroup,
  memoryGroup,
  sessionsGroup,
  settingsGlobalGroup,
  settingsProjectGroup,
  skillsGroup,
  skillsMarketplaceGroup,
  triggersGroup,
  type ConnectionGroupConfig,
  type SettingsGlobalGroupConfig,
  type SkillsMarketplaceGroupConfig,
} from "@spherse/rpc/methods";
import { busAgentSessionChannels, busFsWatchChannel, busTriggerChannel } from "@spherse/rpc/bus";
import type { AnyRpcChannel, AnyRpcGroup } from "@spherse/rpc/registry";
import { marketplaceService } from "../marketplace.js";
import { debugChannel } from "./debug-channel.js";
import { marketplaceGroup, type MarketplaceGroupConfig } from "./marketplace-group.js";
import { skillsInstallGroup, type SkillsInstallGroupConfig } from "./skills-install-group.js";

export type AppRpcConfig = ConnectionGroupConfig &
  SettingsGlobalGroupConfig &
  SkillsMarketplaceGroupConfig &
  MarketplaceGroupConfig;

export type ProjectRpcConfig = SkillsInstallGroupConfig;

export const projectRpcConfig: ProjectRpcConfig = {
  skillsMarketplace: marketplaceService,
};

export const projectRpcGroups: readonly AnyRpcGroup[] = [
  sessionsGroup,
  agentsGroup,
  memoryGroup,
  triggersGroup,
  contentGroup,
  dataGroup,
  settingsProjectGroup,
  debugGroup,
  skillsGroup,
  skillsInstallGroup,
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

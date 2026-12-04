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
import { busAgentSessionChannels, busTriggerChannel } from "@spherse/rpc/bus";
import type { AnyRpcChannel, AnyRpcGroup } from "@spherse/rpc/registry";
import { debugChannel } from "./debug-channel.js";
import { fsWatchChannel } from "./fs-watch-channel.js";
import { marketplaceGroup, type MarketplaceGroupConfig } from "./marketplace-group.js";
import { skillsInstallGroup } from "./skills-install-group.js";

export type AppRpcConfig = ConnectionGroupConfig &
  SettingsGlobalGroupConfig &
  SkillsMarketplaceGroupConfig &
  MarketplaceGroupConfig;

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
  fsWatchChannel,
];

export const appRpcGroups: readonly AnyRpcGroup[] = [
  connectionGroup,
  chatGroup,
  settingsGlobalGroup,
  skillsMarketplaceGroup,
  marketplaceGroup,
];

export const appRpcChannels: readonly AnyRpcChannel[] = [debugChannel];

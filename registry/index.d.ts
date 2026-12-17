// SPDX-License-Identifier: Apache-2.0

export type ClientConfigFormat = 'json' | 'toml' | 'yaml' | 'portal';
export type ClientTransport = 'streamable-http' | 'stdio';
export type ClientTier = 'oss-team' | 'oss-local' | 'everyday' | 'ide';
export type RemoteConfigKind =
  | 'mcpServers'
  | 'zedContextServers'
  | 'opencodeMcp'
  | 'gooseYaml'
  | 'hermesYaml'
  | 'tomlMcpServers'
  | 'vscodeServers'
  | 'windsurfServerUrl';

export interface AiClientEntry {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly name: string;
  readonly configPath: string;
  readonly configFormat: ClientConfigFormat;
  readonly transports: readonly ClientTransport[];
  readonly storeSafe: boolean;
  readonly tier?: ClientTier;
  readonly oss?: boolean;
  readonly localOpenWeight?: boolean;
  readonly mcpApps?: boolean;
  readonly recommended?: boolean;
  readonly licenseNote?: string | null;
  readonly docUrl: string;
  readonly checkedAt: string;
  readonly remoteCliTemplate: string | null;
  readonly stdioCliTemplate: string | null;
  readonly deeplinkTemplate: string | null;
  readonly remoteConfigKind: RemoteConfigKind;
  readonly stepsTemplate: readonly string[];
}

export interface AiClientsRegistry {
  readonly schemaVersion: string;
  readonly checkedAt: string;
  readonly clients: readonly AiClientEntry[];
}

export interface AppRecipeConfig {
  slug: string;
  name: string;
  mcpUrl: string;
  stdioPackage?: string | null;
}

export interface RenderedClientRecipe {
  id: string;
  name: string;
  configPath: string;
  configFormat: ClientConfigFormat;
  docUrl: string;
  checkedAt: string;
  tier: ClientTier;
  oss: boolean;
  localOpenWeight: boolean;
  mcpApps: boolean;
  recommended: boolean;
  licenseNote: string | null;
  deeplink: string | null;
  remoteCli: string | null;
  stdioCli: string | null;
  remoteConfig: string;
  stdioConfig: string | null;
  steps: string[];
}

export const REGISTRY_VERSION: string;
export const CHECKED_AT: string;
export const AI_CLIENTS: readonly AiClientEntry[];
export const CLIENT_TIERS: readonly ClientTier[];
export const PRC_EXCLUDED_TOKENS: ReadonlySet<string>;
export const PRC_EXCLUDED_PHRASES: readonly string[];
export const PRC_BLOCKED_DOMAINS: readonly string[];

export function isBlockedPrcHost(hostname: string): boolean;
export function isAllowedAiClient(nameOrId: string): boolean;
export function resolveClientId(idOrAlias: string): string | null;
export function getClient(idOrAlias: string): AiClientEntry | null;
export function filterClientsForApp(ids: readonly string[]): AiClientEntry[];
export function groupClientsByTier<T extends { tier?: ClientTier }>(clients?: readonly T[]): Record<ClientTier, T[]>;
export function renderClientRecipe(clientOrId: string | AiClientEntry, appConfig: AppRecipeConfig): RenderedClientRecipe;
export function validateRegistry(registry?: AiClientsRegistry): { count: number; checkedAt: string };

export type OssStackDomainId =
  | 'game-design'
  | 'character-3d'
  | 'rigging-animation'
  | 'images-pbr'
  | 'videos-cutscenes'
  | 'web-3d-interactivity'
  | 'vector-2d-ui'
  | 'audio-voice-sfx';

export type OptionalPaidAdapterId = 'meshy3d' | 'riveEditor' | 'elevenLabs' | 'suno' | 'briaFibo2';

export interface OssToolEntry {
  readonly id: string;
  readonly name: string;
  readonly domain: OssStackDomainId | string;
  readonly license: string;
  readonly costUsd: number;
  readonly commercialUse: boolean;
  readonly deprecated?: boolean;
  readonly docUrl: string;
  readonly checkedAt: string;
  readonly summary: string;
}

export interface CommunityCappedOssToolEntry extends OssToolEntry {
  readonly revenueCapUsd: number;
  readonly revenueCapLabel: string;
  readonly enabledByDefault: boolean;
}

export interface OssStackDomain {
  readonly id: OssStackDomainId | string;
  readonly name: string;
  readonly description: string;
  readonly tools: readonly OssToolEntry[];
}

export interface OptionalPaidAdapterEntry {
  readonly id: OptionalPaidAdapterId | string;
  readonly name: string;
  readonly domain: OssStackDomainId | string;
  readonly enabledByDefault: boolean;
  readonly ossDefaultIds: readonly string[];
  readonly revenueCapUsd?: number;
  readonly freeCallsPerMonth?: number;
  readonly cardRequired?: boolean;
  readonly overageUsdPerCall?: number;
  readonly fineTuningIncluded?: boolean;
  readonly attributionRequired?: boolean;
  readonly docUrl: string;
  readonly checkedAt: string;
  readonly summary: string;
}

export interface OssCreativeStack {
  readonly schemaVersion: string;
  readonly checkedAt: string;
  readonly defaultModelIds: readonly string[];
  readonly domains: readonly OssStackDomain[];
  readonly communityCappedOptional: readonly CommunityCappedOssToolEntry[];
  readonly optionalPaidAdapters: Readonly<Record<OptionalPaidAdapterId, OptionalPaidAdapterEntry>>;
  readonly excludedModelTokens: readonly string[];
}

export interface ValidateOssModelListOptions {
  allowCommunityCapped?: boolean;
}

export const OSS_CREATIVE_STACK: OssCreativeStack;
export const OSS_STACK_DOMAINS: readonly OssStackDomain[];
export const DEFAULT_OSS_MODEL_IDS: readonly string[];
export const OPTIONAL_PAID_ADAPTERS: Readonly<Record<OptionalPaidAdapterId, OptionalPaidAdapterEntry>>;
export const EXCLUDED_OSS_MODEL_TOKENS: readonly string[];

export function getOssTool(id: string): OssToolEntry | CommunityCappedOssToolEntry | null;
export function listOssToolsByDomain(domainId: string): readonly OssToolEntry[];
export function validateOssModelList(
  ids: readonly string[],
  options?: ValidateOssModelListOptions,
): Array<OssToolEntry | CommunityCappedOssToolEntry>;
export function validateOssStackRegistry(stack?: OssCreativeStack): {
  domainCount: number;
  toolCount: number;
  communityCappedCount: number;
  paidAdapterCount: number;
  checkedAt: string;
};

export type {
  WorkersAiFreeTierPolicy,
  WorkersAiModelEntry,
  WorkersAiRegistry,
  WorkersAiTask,
} from './workers-ai.d.ts';

export {
  WORKERS_AI_MODELS,
  WORKERS_AI_REGISTRY,
  getWorkersAiModel,
  validateWorkersAiModelId,
  validateWorkersAiRegistry,
} from './workers-ai.d.ts';

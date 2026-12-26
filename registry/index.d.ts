// SPDX-License-Identifier: Apache-2.0

export * from '@colorado-startups/ai-application-connectors/registry';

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

// SPDX-License-Identifier: Apache-2.0
import type { CreativeHeroAgentSpec } from '../crusoe/index.d.ts';

export type { CreativeHeroAgentSpec };

export interface HfZeroGpuSpec {
  readonly gpuModel: string;
  readonly largeVramGb: number;
  readonly largeQuotaMultiplier: number;
  readonly xlargeVramGb: number;
  readonly xlargeQuotaMultiplier: number;
  readonly idleHourlyUsd: number;
  readonly sdk: 'gradio';
  readonly sdkVersion: string;
  readonly hardware: 'zero-a10g';
  readonly defaultPrivate: true;
  readonly minFreeAccountAgeDays: number;
  readonly freeMaxSpaces: number;
  readonly freeApproxGpuMinPerDay: number;
  readonly proMonthlyUsd: number;
  readonly proMaxSpaces: number;
  readonly proQuotaMultiplier: number;
  readonly proIncludedCreditUsd: number;
  readonly verifiedDate: string;
}

export interface ZeroGpuSlice {
  readonly slice: 'large' | 'xlarge';
  readonly vramGb: number;
  readonly quotaMultiplier: number;
}

export interface SpaceBundleFile {
  readonly path: string;
  readonly content: string;
}

export interface RenderSpaceTemplateOptions {
  packageId?: string;
  title?: string;
  modelId?: string;
  sdkVersion?: string;
  hardware?: 'zero-a10g' | 'cpu-basic';
  private?: boolean;
  mcpServer?: boolean;
  gpuDurationSeconds?: number;
  allowPatterns?: string[];
  agent?: CreativeHeroAgentSpec;
  extraFiles?: SpaceBundleFile[];
}

export interface RenderedSpaceTemplate {
  readonly packageId: string;
  readonly title: string;
  readonly modelId: string;
  readonly sdk: 'gradio';
  readonly sdkVersion: string;
  readonly hardware: 'zero-a10g' | 'cpu-basic';
  readonly private: boolean;
  readonly mcpServer: boolean;
  readonly gpuDurationSeconds: number;
  readonly files: SpaceBundleFile[];
}

export interface SpaceBundleValidation {
  readonly ok: true;
  readonly fileCount: number;
  readonly filePaths: string[];
  readonly packageId: string;
}

export declare const HF_ZEROGPU_SPEC: HfZeroGpuSpec;
export declare const CREATIVE_HERO_AGENTS: readonly CreativeHeroAgentSpec[];
export declare function selectZeroGpuSlice(vramGoalGb: number): ZeroGpuSlice;
export declare function buildSpaceReadme(opts?: RenderSpaceTemplateOptions): string;
export declare function validateSpaceBundle(files: SpaceBundleFile[]): SpaceBundleValidation;
export declare function renderSpaceTemplate(opts?: RenderSpaceTemplateOptions): RenderedSpaceTemplate;

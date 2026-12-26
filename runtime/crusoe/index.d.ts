// SPDX-License-Identifier: Apache-2.0
import type { LicenceEntry } from '../../policy/index.d.ts';

export interface CrusoeSpec {
  readonly vmType: 'l40s-48gb.1x';
  readonly vramGb: number;
  readonly hourlyUsd: number;
  readonly diskMonthlyUsdPerGib: number;
  readonly osDiskGb: number;
  readonly locations: readonly string[];
  readonly comfyBind: string;
  readonly verifiedDate: string;
}

export type CrusoeVmState = 'running' | 'stopped' | 'deleted';

export interface CrusoeCostEstimate {
  readonly workspaceGib: number;
  readonly osDiskGb: number;
  readonly hourlyGpuUsd: number;
  readonly monthlyDiskUsd: number;
}

export interface CreativeHeroAgentSpec {
  readonly slug: string;
  readonly name: string;
  readonly pronunciation: string;
  readonly title: string;
  readonly role: string;
  readonly modelId: string;
  readonly vramGoalGb: number;
  readonly estModelGib: number;
  readonly prop: string;
  readonly miniGameId: string;
  readonly miniGameName: string;
  readonly licensePinRequired?: boolean;
  readonly voiceCloningOptIn?: boolean;
  readonly licence: LicenceEntry;
}

export declare const CRUSOE_L40S_SPEC: CrusoeSpec;
export declare const CREATIVE_HERO_AGENTS: readonly CreativeHeroAgentSpec[];
export declare function computeWorkspaceDiskGib(modelGib: number): number;
export declare function estimateCrusoeCosts(modelGib: number, state?: CrusoeVmState): CrusoeCostEstimate;
export declare function buildSshTunnelCommand(
  vmName: string,
  publicIp: string,
  knownHostsDir?: string,
): string;

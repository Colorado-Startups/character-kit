// SPDX-License-Identifier: Apache-2.0

export type WorkersAiTask = 'text' | 'multimodal' | 'embedding' | 'image' | 'speech';

export interface WorkersAiFreeTierPolicy {
  readonly neuronsPerDay: number;
  readonly resetUtc: string;
  readonly quotaExhaustedStatus: number;
  readonly costUsd: number;
  readonly docUrl: string;
}

export interface WorkersAiModelEntry {
  readonly id: string;
  readonly name: string;
  readonly task: WorkersAiTask;
  readonly license: string;
  readonly freeTier: boolean;
  readonly costUsd: number;
  readonly commercialUse: boolean;
  readonly checkedAt: string;
  readonly docUrl: string;
  readonly summary: string;
}

export interface WorkersAiRegistry {
  readonly schemaVersion: string;
  readonly checkedAt: string;
  readonly provider: string;
  readonly freeTier: WorkersAiFreeTierPolicy;
  readonly excludedPrefixes: readonly string[];
  readonly defaultModelIds: Readonly<Record<WorkersAiTask, string>>;
  readonly models: readonly WorkersAiModelEntry[];
}

export const WORKERS_AI_REGISTRY: WorkersAiRegistry;
export const WORKERS_AI_MODELS: readonly WorkersAiModelEntry[];

export function getWorkersAiModel(id: string): WorkersAiModelEntry | null;
export function validateWorkersAiModelId(id: string): WorkersAiModelEntry;
export function validateWorkersAiRegistry(registry?: WorkersAiRegistry): {
  modelCount: number;
  checkedAt: string;
  freeNeuronsPerDay: number;
};

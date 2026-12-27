// SPDX-License-Identifier: Apache-2.0

import type { WorkersAiFreeTierSpec } from '@colorado-startups/cloudflare-free-tier-guard/workers-ai';

export type WorkersAiFreeTierPolicy = WorkersAiFreeTierSpec;

export type {
  WorkersAiModelEntry,
  WorkersAiRegistry,
  WorkersAiTask,
} from '@colorado-startups/cloudflare-free-tier-guard/workers-ai';

export {
  getWorkersAiModel,
  validateWorkersAiModelId,
  validateWorkersAiRegistry,
  WORKERS_AI_MODELS,
  WORKERS_AI_REGISTRY,
} from '@colorado-startups/cloudflare-free-tier-guard/workers-ai';

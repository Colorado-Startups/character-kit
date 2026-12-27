// SPDX-License-Identifier: Apache-2.0

import type { ZipEntry } from '@colorado-startups/ai-application-connectors/pack';

export * from '@colorado-startups/ai-application-connectors/pack';

export interface TeammatePackConfig {
  slug: string;
  name: string;
  role: string;
  description: string;
  mcpUrl: string;
  version?: string;
  a2aUrl?: string;
  avatarUrl?: string;
  mcpApps?: boolean;
  authSchemes?: readonly string[];
  skills?: ReadonlyArray<{ id: string; name: string; description: string; tags?: readonly string[] }>;
  stdioPackage?: string | null;
  clientIds?: readonly string[];
  handoffTargets?: readonly string[];
}

export function buildTeammatePack(config: TeammatePackConfig): {
  agentJson: Record<string, unknown>;
  recipes: unknown[];
  entries: ZipEntry[];
  zip: Uint8Array;
};

export * from './prepare-bundle.d.ts';

// SPDX-License-Identifier: Apache-2.0

export {
  ARTIFACTS_FREE_TIER_LIMITS,
  ARTIFACTS_SPEND_COUNTERS_MIGRATION_SQL,
  ARTIFACTS_SPEND_METERS,
  breakdownArtifactsBilledOps,
  calculateArtifactsBilledOps,
  createArtifactsBudgetExceededResponse,
  evaluateArtifactsBudget,
  getArtifactsD1OpsUsed,
  reserveArtifactsD1Ops,
  validateArtifactsIdentifier,
  type ArtifactsBilledOpsBreakdown,
  type ArtifactsBudgetCaps,
  type ArtifactsBudgetDecision,
  type ArtifactsBudgetInput,
  type ArtifactsBudgetMetric,
  type ArtifactsBudgetRemaining,
  type ArtifactsBudgetResult,
  type ArtifactsD1OpsReservationInput,
  type ArtifactsD1OpsReservationResult,
  type ArtifactsD1OpsUsage,
  type ArtifactsD1OpsUsageOptions,
  type ArtifactsIdentifierInvalidReason,
  type ArtifactsIdentifierKind,
  type ArtifactsIdentifierValidationResult,
  type ArtifactsOpsInput,
} from '@colorado-startups/cloudflare-free-tier-guard/artifacts';

import type {
  ArtifactsBudgetCaps,
  ArtifactsBudgetInput,
  ArtifactsBudgetMetric,
  ArtifactsBudgetResult,
  ArtifactsD1OpsReservationResult,
} from '@colorado-startups/cloudflare-free-tier-guard/artifacts';

export const DEFAULT_ARTIFACTS_TOKEN_TTL_SECONDS: number;
export const MAX_ARTIFACTS_SHORT_TOKEN_TTL_SECONDS: number;

export const ARTIFACTS_ERROR_CODES: Readonly<{
  AUTH_INSUFFICIENT_SCOPE: 10003;
  GATE_DENIED: 10004;
  INVALID_INPUT: 10100;
  INVALID_REPO_NAME: 10101;
  INVALID_TTL: 10103;
  NOT_FOUND: 10200;
  ALREADY_EXISTS: 10201;
  IMPORT_IN_PROGRESS: 10302;
  FORK_IN_PROGRESS: 10303;
  CREATE_IN_PROGRESS: 10304;
  NAMESPACE_DELETION_IN_PROGRESS: 10305;
  NAMESPACE_ACTIVATION_IN_PROGRESS: 10306;
  OPS_LIMIT_EXCEEDED: 10307;
  STORAGE_LIMIT_EXCEEDED: 10308;
  REPO_COUNT_LIMIT_EXCEEDED: 10309;
  UPSTREAM_UNAVAILABLE: 10401;
  MEMORY_LIMIT: 10402;
  RATE_LIMITED: 10403;
}>;

export type ArtifactsTokenScope = 'read' | 'write';

export interface ArtifactsRepoHandleLike {
  info: () => Promise<Record<string, unknown>>;
  createToken: (scope?: ArtifactsTokenScope, ttl?: number) => Promise<{
    id?: string | null;
    plaintext: string;
    scope?: ArtifactsTokenScope;
    expiresAt?: string | null;
  }>;
  revokeToken: (tokenOrId: string) => Promise<boolean>;
  readFile: (args: { ref: string; path: string }) => Promise<Blob | null>;
  [Symbol.dispose]?: () => void;
}

export interface ArtifactsBindingLike {
  create: (
    name: string,
    opts?: { description?: string; readOnly?: boolean; setDefaultBranch?: string },
  ) => Promise<{ name: string; remote: string; defaultBranch: string; token?: string }>;
  get: (name: string) => Promise<ArtifactsRepoHandleLike>;
  list: (opts?: { limit?: number; cursor?: string }) => Promise<{
    repos: Array<{ name: string; status: string }>;
    cursor?: string | null;
  }>;
}

export interface ArtifactsClientOptions {
  db?: unknown;
  meter?: string;
  dailyOpsCap?: number;
  maxRepos?: number;
  maxTokenTtlSeconds?: number;
  caps?: ArtifactsBudgetCaps;
  now?: Date | (() => Date);
}

export type ArtifactsFailureResult = {
  ok: false;
  status: number;
  reason: string;
  code?: number | null;
  retryable?: boolean;
  retryAfterSeconds?: number;
  breachedMetric?: ArtifactsBudgetMetric | null;
  decision?: ArtifactsBudgetResult | ArtifactsD1OpsReservationResult;
  error?: string;
};

export interface ArtifactsClient {
  checkBudget: (input: ArtifactsBudgetInput) => ArtifactsBudgetResult;
  getRepoInfo: (name: string) => Promise<{ ok: true; repo: Record<string, unknown> } | ArtifactsFailureResult>;
  ensureRepo: (
    name: string,
    opts?: {
      description?: string;
      readOnly?: boolean;
      setDefaultBranch?: string;
      budget?: Partial<ArtifactsBudgetInput>;
    },
  ) => Promise<{ ok: true; created: boolean; repo: Record<string, unknown> } | ArtifactsFailureResult>;
  listRepos: (
    opts?: { limit?: number; cursor?: string },
  ) => Promise<{ ok: true; repos: Array<{ name: string; status: string }>; cursor: string | null } | ArtifactsFailureResult>;
  mintScopedToken: (
    name: string,
    opts?: { scope?: ArtifactsTokenScope; ttlSeconds?: number },
  ) => Promise<{
    ok: true;
    token: {
      id: string | null;
      plaintext: string;
      scope: ArtifactsTokenScope;
      expiresAt: string | null;
      ttlSeconds: number;
    };
  } | ArtifactsFailureResult>;
  revokeToken: (name: string, tokenOrId: string) => Promise<{ ok: true; revoked: boolean } | ArtifactsFailureResult>;
  readFile: (
    name: string,
    args: { ref: string; path: string },
  ) => Promise<
    | { ok: true; found: false; blob: null; contentType: null; size: 0 }
    | { ok: true; found: true; blob: Blob; contentType: string; size: number }
    | ArtifactsFailureResult
  >;
}

export function getArtifactsErrorCode(err: unknown): number | null;
export function stripArtifactsTokenExpiry(token: string): string;
export function validateArtifactsTokenTtl(ttlSeconds: number, maxTtlSeconds?: number): number;
export function createArtifactsClient(
  envArtifacts: ArtifactsBindingLike | null | undefined,
  options?: ArtifactsClientOptions,
): ArtifactsClient;

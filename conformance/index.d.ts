// SPDX-License-Identifier: Apache-2.0

export interface ConformanceLimits {
  iterations?: number;
  maxMeanCpuMs?: number;
  maxP95CpuMs?: number;
  maxMeanWallMs?: number;
  maxBodyBytes?: number;
}

export interface McpConformanceOptions {
  baseUrl?: string;
  mcpPath?: string;
  authMode?: 'none' | 'bearer' | 'oauth';
  bearerToken?: string;
  expectedTools?: string[];
  sampleToolCall?: {
    name: string;
    arguments?: Record<string, unknown>;
  };
  serverCardHandler?: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response | null>;
  serverCardPath?: string;
  limits?: ConformanceLimits;
}

export interface McpConformanceResult {
  passed: boolean;
  checks: string[];
  timing: {
    iterations: number;
    meanCpuMs: number;
    p95CpuMs: number;
    meanWallMs: number;
    p95WallMs: number;
  };
}

export interface GameConformanceOptions {
  handler: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response>;
  baseUrl?: string;
  mcpPath?: string;
  serverCardPath?: string;
  expectServerCard?: boolean;
  authMode?: 'none' | 'bearer' | 'oauth';
  bearerToken?: string;
  html?: string;
  glbBytes?: Uint8Array | ArrayBuffer | ArrayBufferView;
  xpPerLevel?: number;
  stageViewer?: boolean | Record<string, unknown>;
  arena?: boolean | Record<string, unknown>;
}

export interface GameConformanceResult {
  passed: boolean;
  checks: string[];
}

export interface SkeletonConformanceSpec {
  appId?: string;
  requiresGithub?: boolean;
  steps?: readonly string[];
  clients?: readonly string[];
  sampleApprovalPayload?: string;
  sampleDevicePrompt?: Record<string, unknown>;
  verifyApproval?: (envelope: { payload: string; digest: string }) => Promise<{ verified: boolean }> | { verified: boolean };
  checkState?: (verifiedState: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

export interface SkeletonConformanceResult {
  passed: boolean;
  checks: string[];
}

export const DEFAULT_CONFORMANCE_LIMITS: Readonly<Required<ConformanceLimits>>;

export function runMcpConformance(
  handler: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response>,
  options?: McpConformanceOptions,
): Promise<McpConformanceResult>;

export function runGameConformance(options: GameConformanceOptions): Promise<GameConformanceResult>;

export interface FederationBoundaryResult {
  passed: boolean;
  checks: string[];
}

export interface FederationConformanceOptions {
  baseUrl?: string;
  agentCardPath?: string;
  serverCardPath?: string;
  handler?: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response | null>;
  agentCardHandler?: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response | null>;
  serverCardHandler?: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response | null>;
  workerDir?: string;
  requireEmbed?: boolean;
  requireQuestHooks?: boolean;
  requireFederation?: boolean;
  skipRemoteParity?: boolean;
  skipMlDsa65?: boolean;
  verifier?: {
    verifyAssertion: (token: string) => Promise<{ ok: boolean; algorithm?: string; code?: string }>;
  };
  validToken?: string;
  tamperedToken?: string;
  wrongAudienceToken?: string;
}

export interface FederationConformanceResult {
  passed: boolean;
  checks: string[];
  agentCard?: Record<string, unknown>;
  serverCard?: Record<string, unknown>;
}

export function assertNonDuplicatingWorkerBoundaries(options?: { workerDir?: string }): FederationBoundaryResult;

export function runFederationConformance(options?: FederationConformanceOptions): Promise<FederationConformanceResult>;

export function runSkeletonConformance(spec?: SkeletonConformanceSpec): Promise<SkeletonConformanceResult>;

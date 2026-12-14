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

export const DEFAULT_CONFORMANCE_LIMITS: Readonly<Required<ConformanceLimits>>;

export function runMcpConformance(
  handler: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response>,
  options?: McpConformanceOptions,
): Promise<McpConformanceResult>;

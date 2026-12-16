// SPDX-License-Identifier: Apache-2.0

export { createQuestEngine, levelFromXp } from '../app/index.d.ts';

export const DEFAULT_SHIELD_CATEGORIES: readonly string[];

export interface BossDefinition {
  id: string;
  title: string;
  shield: string;
  category?: string;
  xp?: number;
  rule?: string;
}

export interface BossAuditResult {
  passed: boolean;
  evidence: string;
  details?: Record<string, unknown>;
  auditedAt?: string;
}

export interface BossShieldState {
  id: string;
  title: string;
  shield: string;
  category: string;
  xp: number;
  rule: string;
  status: 'pending' | 'defeated' | 'failed';
  evidence: string | null;
  auditedAt: string | null;
  details: Record<string, unknown>;
}

export interface BossAuditSnapshot {
  xp: number;
  level: number;
  defeatedCount: number;
  totalBosses: number;
  allDefeated: boolean;
  shields: BossShieldState[];
}

export function createBossAuditEngine(
  definitions: BossDefinition[],
  initialState?: { xpPerLevel?: number; shields?: Record<string, unknown> },
): {
  recordAudit(id: string, result: BossAuditResult): {
    id: string;
    status: 'defeated' | 'failed';
    newlyDefeated: boolean;
    xp: number;
    level: number;
  };
  isDefeated(id: string): boolean;
  allDefeated(): boolean;
  snapshot(): BossAuditSnapshot;
};

export const DEFAULT_GLB_LIMITS: Readonly<{
  maxBytes: number;
  maxTriangles: number;
  maxStartupJsBytes: number;
}>;

export const DEFAULT_STAGE_CSP: string;

export interface GlbValidationReport {
  ok: boolean;
  errors: string[];
  bytes: number;
  triangles: number;
  meshCount: number;
  materialCount: number;
}

export function validateGlbBuffer(
  input: Uint8Array | ArrayBuffer | ArrayBufferView,
  limits?: { maxBytes?: number; maxTriangles?: number },
): GlbValidationReport;

export function buildMinimalGlb(options?: { name?: string; radius?: number }): Uint8Array;

export function assertStrictCspHtml(html: string): { ok: boolean; errors: string[] };

export interface StageSnapshot {
  motionPaused: boolean;
  muted: boolean;
  mode: 'sample' | 'live';
  cameraAngleDeg: number;
  glbReport: GlbValidationReport | null;
}

export function createStageController(initialState?: Partial<StageSnapshot>): {
  setMotionPaused(next: boolean): boolean;
  toggleMotion(): boolean;
  setMuted(next: boolean): boolean;
  toggleMuted(): boolean;
  setMode(next: 'sample' | 'live'): 'sample' | 'live';
  setCameraAngle(deg: number): number;
  attachGlbReport(report: GlbValidationReport | null): GlbValidationReport | null;
  snapshot(): StageSnapshot;
};

export interface GameMcpToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  handler: (args: Record<string, unknown>, ctx: unknown) => Promise<unknown>;
}

export function createGameMcpTools(options: {
  getState: (ctx: unknown) => Promise<Record<string, unknown>> | Record<string, unknown>;
  performAction?: (args: Record<string, unknown>, ctx: unknown) => Promise<unknown> | unknown;
  previewAction?: (args: Record<string, unknown>, ctx: unknown) => Promise<unknown> | unknown;
  guide?: Record<string, unknown>;
}): GameMcpToolSpec[];

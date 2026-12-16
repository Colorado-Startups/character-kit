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

export interface GlbSummaryReport extends GlbValidationReport {
  limits: {
    maxBytes: number;
    maxTriangles: number;
  };
  byteBudgetPct: number;
  triangleBudgetPct: number;
}

export function validateGlbBuffer(
  input: Uint8Array | ArrayBuffer | ArrayBufferView,
  limits?: { maxBytes?: number; maxTriangles?: number },
): GlbValidationReport;

export function inspectGlbSummary(
  input: Uint8Array | ArrayBuffer | ArrayBufferView,
  limits?: { maxBytes?: number; maxTriangles?: number },
): GlbSummaryReport;

export function buildMinimalGlb(options?: { name?: string; radius?: number }): Uint8Array;

export function assertStrictCspHtml(html: string): { ok: boolean; errors: string[] };

export type CameraPreset = 'hero' | 'orbit' | 'inspect';

export interface StageSnapshot {
  motionPaused: boolean;
  muted: boolean;
  mode: 'sample' | 'live';
  cameraAngleDeg: number;
  cameraZoom: number;
  cameraPitchDeg: number;
  glbReport: GlbValidationReport | null;
}

export interface StageController {
  setMotionPaused(next: boolean): boolean;
  toggleMotion(): boolean;
  setMuted(next: boolean): boolean;
  toggleMuted(): boolean;
  setMode(next: 'sample' | 'live'): 'sample' | 'live';
  setCameraAngle(deg: number): number;
  setCameraZoom(zoom: number): number;
  setCameraPitch(deg: number): number;
  applyPreset(preset: CameraPreset): StageSnapshot;
  attachGlbReport(report: GlbValidationReport | null): GlbValidationReport | null;
  snapshot(): StageSnapshot;
}

export function createStageController(initialState?: Partial<StageSnapshot>): StageController;

export interface ProceduralSfx {
  questComplete(): boolean;
  bossCleared(): boolean;
  shieldBlocked(): boolean;
  levelUp(): boolean;
  click(): boolean;
  setMuted(next: boolean): boolean;
  isMuted(): boolean;
  close(): Promise<void>;
}

export function createProceduralSfx(options?: {
  muted?: boolean;
  audioContextFactory?: (() => unknown) | null;
}): ProceduralSfx;

export interface QuestDefinitionInput {
  id: string;
  title?: string;
  xp?: number;
}

export interface GameSessionJson {
  version: 1;
  xpPerLevel: number;
  quests: {
    completed: Record<string, { questId?: string; completedAt?: string; evidence: string }>;
  };
  bosses: {
    shields: Record<string, {
      status: 'pending' | 'defeated' | 'failed';
      evidence?: string;
      auditedAt?: string | null;
      details?: Record<string, unknown>;
    }>;
  };
  stage: Partial<StageSnapshot>;
}

export interface QuestEngineSnapshot {
  demoMode: boolean;
  muted: boolean;
  xp: number;
  level: number;
  completedCount: number;
  totalQuests: number;
  completed: Record<string, { questId: string; completedAt: string; evidence: string }>;
}

export interface QuestEngine {
  completeQuest(id: string, evidence: string, completedAt?: string): {
    questId: string;
    newlyCompleted: boolean;
    xp: number;
    level: number;
  };
  isCompleted(id: string): boolean;
  setDemoMode(next: boolean): boolean;
  setMuted(next: boolean): boolean;
  snapshot(): QuestEngineSnapshot;
}

export interface GameSessionSnapshot {
  mode: 'sample' | 'live';
  muted: boolean;
  xp: number;
  level: number;
  xpPerLevel: number;
  questDefinitions: Array<{ id: string; title: string; xp: number }>;
  quests: QuestEngineSnapshot;
  bosses: BossAuditSnapshot;
  stage: StageSnapshot;
}

export interface GameSession {
  readonly quests: QuestEngine;
  readonly bosses: ReturnType<typeof createBossAuditEngine>;
  readonly stage: StageController;
  completeQuest(id: string, evidence: string, completedAt?: string): {
    questId: string;
    newlyCompleted: boolean;
    xp: number;
    level: number;
    questXp: number;
    bossXp: number;
  };
  recordBossAudit(id: string, result: BossAuditResult): {
    id: string;
    status: 'defeated' | 'failed';
    newlyDefeated: boolean;
    xp: number;
    level: number;
    questXp: number;
    bossXp: number;
  };
  toggleSampleMode(next?: boolean | 'sample' | 'live'): 'sample' | 'live';
  setMuted(next: boolean): boolean;
  toggleMuted(): boolean;
  setMotionPaused(next: boolean): boolean;
  toggleMotion(): boolean;
  setCameraAngle(deg: number): number;
  setCameraZoom(zoom: number): number;
  setCameraPitch(deg: number): number;
  applyPreset(preset: CameraPreset): StageSnapshot;
  attachGlbReport(report: GlbValidationReport | null): GlbValidationReport | null;
  snapshot(): GameSessionSnapshot;
  toJSON(): GameSessionJson;
  fromJSON(raw: string | Partial<GameSessionJson>): GameSession;
}

export interface CreateGameSessionOptions {
  quests?: QuestDefinitionInput[];
  bosses?: BossDefinition[];
  stage?: Partial<StageSnapshot>;
  initialState?: string | Partial<GameSessionJson>;
  xpPerLevel?: number;
}

export const createGameSession: {
  (options?: CreateGameSessionOptions): GameSession;
  fromJSON(raw: string | Partial<GameSessionJson>, options?: Omit<CreateGameSessionOptions, 'initialState'>): GameSession;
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

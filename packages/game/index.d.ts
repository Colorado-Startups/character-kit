// SPDX-License-Identifier: Apache-2.0

export { createQuestEngine, levelFromXp } from '../app/index.d.ts';
export * from './character-npc.d.ts';
export * from './site-quests.d.ts';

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

export interface ProceduralSfxPlayOptions {
  channel?: 'sfx' | 'voice';
  gain?: number;
  destinationNode?: unknown;
  onEnded?: () => void;
}

export interface ProceduralSfx {
  questComplete(options?: ProceduralSfxPlayOptions): boolean;
  bossCleared(options?: ProceduralSfxPlayOptions): boolean;
  shieldBlocked(options?: ProceduralSfxPlayOptions): boolean;
  levelUp(options?: ProceduralSfxPlayOptions): boolean;
  click(options?: ProceduralSfxPlayOptions): boolean;
  setMuted(next: boolean): boolean;
  isMuted(): boolean;
  close(): Promise<void>;
}

export function createProceduralSfx(options?: {
  muted?: boolean;
  audioContextFactory?: (() => unknown) | null;
  destinationNode?: unknown;
  destinationResolver?: ((playOptions: ProceduralSfxPlayOptions) => unknown) | null;
  ownsAudioContext?: boolean;
}): ProceduralSfx;

export interface AudioClipConfig {
  url: string;
  channel?: 'sfx' | 'voice';
  gain?: number;
}

export interface GameAudioBusSnapshot {
  muted: boolean;
  masterGain: number;
  duckGain: number;
  unlocked: boolean;
  closed: boolean;
  ducked: boolean;
  activeVoiceCount: number;
  configuredCues: string[];
  loadedCues: string[];
  lastCue: string | null;
  lastMode: 'clip' | 'procedural' | 'headless' | 'muted' | null;
}

export interface GameAudioBus {
  unlock(): Promise<boolean>;
  preload(cueIds?: string[]): Promise<{ loaded: string[]; failed: string[] }>;
  playCue(name: string, options?: { channel?: 'sfx' | 'voice'; gain?: number; fallbackPreset?: string }): Promise<boolean>;
  setMuted(next: boolean): boolean;
  isMuted(): boolean;
  setMasterGain(nextGain: number): number;
  getMasterGain(): number;
  snapshot(): GameAudioBusSnapshot;
  close(): Promise<void>;
}

export function createGameAudioBus(options?: {
  clips?: Record<string, string | AudioClipConfig>;
  voiceCues?: Iterable<string>;
  muted?: boolean;
  masterGain?: number;
  duckGain?: number;
  preload?: boolean;
  baseUrl?: string;
  fetchImpl?: ((input: string) => Promise<unknown>) | null;
  audioContextFactory?: (() => unknown) | null;
}): GameAudioBus;

export const RECOMMENDED_GLB_MAX_BYTES: number;

export type StageViewerState = 'idle' | 'loading' | 'ready' | 'fallback';
export type StageViewerAnimation = 'idle' | 'greeting' | 'dance' | 'battle' | 'questComplete' | 'shieldHit' | 'victory';
export type StageViewerTheme = 'light' | 'dark';

export interface StageViewerRendererHandle {
  ok?: boolean;
  error?: string;
  triggerAnimation?(name: StageViewerAnimation): void;
  setTheme?(theme: StageViewerTheme): void;
  dispose?(): void | Promise<void>;
}

export interface StageViewerSnapshot {
  state: StageViewerState;
  renderMode: 'none' | '3d' | 'canvas2d';
  theme: StageViewerTheme;
  animation: StageViewerAnimation;
  prefersReducedMotion: boolean;
  fallbackReason: string | null;
  warnings: string[];
  glbReport: GlbSummaryReport | null;
  stage: StageSnapshot;
  disposed: boolean;
}

export interface StageViewerAdapter {
  readonly stage: StageController;
  load(options?: { force?: boolean }): Promise<StageViewerSnapshot>;
  triggerAnimation(name: StageViewerAnimation): StageViewerSnapshot;
  setTheme(theme: StageViewerTheme): StageViewerSnapshot;
  snapshot(): StageViewerSnapshot;
  dispose(): Promise<StageViewerSnapshot>;
}

export function createStageViewerAdapter(options?: {
  stage?: StageController;
  controller?: StageController;
  initialStage?: Partial<StageSnapshot>;
  theme?: StageViewerTheme;
  animation?: StageViewerAnimation;
  prefersReducedMotion?: boolean | (() => boolean);
  glbUrl?: string;
  glbBytes?: Uint8Array | ArrayBuffer | ArrayBufferView;
  glbLimits?: { maxBytes?: number; maxTriangles?: number };
  canvas?: unknown;
  fetchImpl?: ((input: string) => Promise<unknown>) | null;
  fetchGlb?: (ctx: { glbUrl: string | null; stage: StageController }) => Promise<Uint8Array | ArrayBuffer | ArrayBufferView | unknown> | Uint8Array | ArrayBuffer | ArrayBufferView | unknown;
  loadRenderer?: (ctx: {
    bytes: Uint8Array;
    summary: GlbSummaryReport;
    stage: StageController;
    theme: StageViewerTheme;
    animation: StageViewerAnimation;
    canvas: unknown;
  }) => Promise<StageViewerRendererHandle | null> | StageViewerRendererHandle | null;
  onStateChange?: (snapshot: StageViewerSnapshot) => void;
  onFallbackRender?: (snapshot: StageViewerSnapshot) => void;
}): StageViewerAdapter;

export interface TriageDeckItem {
  id: string;
  title?: string;
  summary?: string;
  category?: string;
  priority?: number;
  questId?: string | null;
  xp?: number;
  meta?: Record<string, unknown>;
}

export interface TriageDeckAction {
  id: string;
  label?: string;
  key?: string | null;
  clarity?: boolean;
  xp?: number;
  completeQuest?: boolean;
}

export interface TriageDeckDecision {
  itemId: string;
  actionId: string;
  clarityStreak: number;
  comboMultiplier: number;
  points: number;
  questId: string | null;
  questEvidence: string | null;
  details: Record<string, unknown>;
}

export interface TriageDeckSnapshot {
  total: number;
  remaining: number;
  reviewedCount: number;
  skippedCount: number;
  clarityStreak: number;
  comboMultiplier: number;
  score: number;
  done: boolean;
  finalized: boolean;
  current: (TriageDeckItem & { title: string; summary: string; category: string; priority: number; questId: string | null; xp: number; meta: Record<string, unknown> }) | null;
  decisions: TriageDeckDecision[];
  actions: Array<Required<Pick<TriageDeckAction, 'id' | 'label' | 'clarity' | 'completeQuest'>> & { key: string | null; xp: number | undefined }>;
}

export interface TriageDeck {
  current(): TriageDeckSnapshot['current'];
  act(actionId: string, details?: Record<string, unknown>): {
    ok: boolean;
    finalized: boolean;
    done: boolean;
    itemId: string | null;
    actionId: string;
    clarityStreak: number;
    comboMultiplier: number;
    points: number;
    score: number;
    remaining: number;
    questResult: unknown;
  };
  skip(): {
    ok: boolean;
    finalized: boolean;
    done: boolean;
    itemId: string | null;
    skipped: boolean;
    clarityStreak: number;
    comboMultiplier: number;
    score: number;
    remaining: number;
  };
  undo(): {
    ok: boolean;
    finalized: boolean;
    restoredItemId: string | null;
    clarityStreak: number;
    comboMultiplier: number;
    score: number;
    current: TriageDeckSnapshot['current'];
  };
  finalize(): {
    ok: boolean;
    alreadyFinalized: boolean;
    finalized: boolean;
    reviewedCount: number;
    skippedCount: number;
    score: number;
    committedQuests: Array<{ questId: string; newlyCompleted: boolean; xp: number; level: number }>;
    questErrors: Array<{ itemId: string; questId: string; error: string }>;
  };
  handleKey(key: string): Record<string, unknown>;
  snapshot(): TriageDeckSnapshot;
}

export function createTriageDeck(options?: {
  items?: TriageDeckItem[];
  actions?: TriageDeckAction[];
  session?: Pick<GameSession, 'completeQuest'> | null;
  comboStep?: number;
  maxComboMultiplier?: number;
  requeueOnSkip?: boolean;
}): TriageDeck;

export interface ApprovalSealRecord {
  id: string;
  digest: string;
  payload: string;
  summary: string;
  status: 'prepared' | 'pending' | 'committed' | 'recalled';
  preparedAt?: string;
  confirmedAt?: string;
  committedAt?: string;
  recalledAt?: string;
  deferMs?: number;
}

export interface ApprovalSealSnapshot {
  deferMs: number;
  preparedCount: number;
  pendingCount: number;
  committedCount: number;
  recalledCount: number;
  activeIds: string[];
  pending: ApprovalSealRecord[];
  committed: ApprovalSealRecord[];
  recalled: ApprovalSealRecord[];
  disposed: boolean;
}

export interface ApprovalSealGate {
  prepare(envelope: string | { id?: string; payload?: unknown; digest?: string; digest_sha256?: string; [key: string]: unknown }, summary?: string): Promise<ApprovalSealRecord>;
  confirm(input: { digest: string; payload: unknown; id?: string; summary?: string; deferMs?: number | false }): Promise<{
    ok: boolean;
    id: string;
    digest: string;
    status: 'pending' | 'committed';
    deferMs: number;
    recallId?: string;
    record?: ApprovalSealRecord;
  }>;
  recall(id?: string): { ok: boolean; id: string | null; status: 'recalled' | 'not_found' };
  flush(): { ok: boolean; committedIds: string[] };
  snapshot(): ApprovalSealSnapshot;
  dispose(): ApprovalSealSnapshot;
}

export function createApprovalSeal(options?: {
  deferMs?: number | false;
  intervalMs?: number;
  countdownSeconds?: number;
  originMode?: 'sample' | 'live';
  originWorkerUrl?: string;
  onCommit?: (record: ApprovalSealRecord) => Promise<void> | void;
  onRecall?: (record: ApprovalSealRecord) => void;
  onChange?: (snapshot: ApprovalSealSnapshot) => void;
}): ApprovalSealGate;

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

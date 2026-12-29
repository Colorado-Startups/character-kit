// SPDX-License-Identifier: Apache-2.0

import type { AppRecipeConfig, RenderedClientRecipe } from '../../registry/index.d.ts';

export const PLUGIN_PREFIX: string;
export const COMMAND_NAMES: readonly string[];
export const WIZARD_STEPS: readonly ['connect-ai', 'github', 'cloudflare', 'pairing', 'play'];
export const CORE_WIZARD_STEPS: readonly ['connect-ai', 'cloudflare', 'pairing', 'play'];
export const DEFAULT_APP_CONFIG: Readonly<{ requiresGithub: false }>;
export const DISTRIBUTIONS: ReadonlySet<'store' | 'linux'>;

export interface CharacterKitIpcOptions {
  invoke?: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;
  prefix?: string;
}

export interface RoomKvSpec {
  binding: string;
  title: string;
}

export interface ProvisionedKv {
  binding: string;
  title: string;
  id: string;
}

export type WorkerAttachment =
  | { kind: 'custom-domain'; hostname: string; zone_id?: string | null; environment?: string | null }
  | { kind: 'route'; pattern: string; zone_id?: string | null };

export interface CfDeployRequest {
  accountId?: string | null;
  subdomain?: string | null;
  scriptName: string;
  d1Name?: string | null;
  kvNamespaces?: RoomKvSpec[];
  attachment?: WorkerAttachment | null;
  workersAiBinding?: string | null;
  healthPath?: string | null;
  secretKeys?: string[];
  addingCrons?: number;
  bundleKey?: string | null;
}

export type AttachedTarget =
  | {
      kind: 'custom-domain';
      id: string;
      zone_id: string;
      zone_name?: string | null;
      hostname: string;
      service: string;
      environment?: string | null;
    }
  | {
      kind: 'route';
      id: string;
      pattern: string;
      script?: string | null;
    };

export type MobileAuthCallback =
  | { mode: 'universal_link'; redirect_uri: string }
  | { mode: 'custom_scheme'; scheme: string; redirect_uri: string };

export interface CfDeployResult {
  accountId: string;
  scriptName: string;
  workerUrl: string;
  d1Id?: string | null;
  kvNamespaces?: ProvisionedKv[];
  attachment?: AttachedTarget | null;
  workersAiBinding?: string | null;
  appliedSecrets: string[];
}

export interface CfRoomWorkerRequest {
  scriptName: string;
  bundleKey?: string | null;
  bindD1?: boolean;
  kvBindingNames?: string[];
  workersAiBinding?: string | null;
  artifactsBindings?: Array<{ name: string; namespace: string }>;
  attachment?: WorkerAttachment | null;
  enableWorkersDev?: boolean;
  healthPath?: string | null;
  skipHealthCheck?: boolean;
  secretKeys?: string[];
  generatedSecrets?: Array<'PQ_SIGNING_SEED_V2' | 'PQ_KEM_PRIVATE_SEED_V1' | 'PASSWORD_PEPPER' | 'PQ_VERIFY_KEYS_V2'> | null;
  addingCrons?: number;
}

export interface RoomPqAuthSeamRequest {
  clientId: string;
  issuer?: string | null;
  authorizeUrl?: string | null;
  tokenUrl?: string | null;
  audience?: string | null;
  allowedOrigins?: string[];
  mobileCallback?: MobileAuthCallback | null;
  prefersEphemeralSession?: boolean;
  passkeyRpId?: string | null;
}

export interface CfRoomDeployRequest {
  accountId?: string | null;
  subdomain?: string | null;
  d1Name?: string | null;
  kvNamespaces?: RoomKvSpec[];
  r2Buckets?: string[];
  web: CfRoomWorkerRequest;
  mcp: CfRoomWorkerRequest;
  backup?: CfRoomWorkerRequest | null;
  mintPqSecrets?: boolean;
  rotatePqSecrets?: boolean;
  signingKid?: string | null;
  kemKid?: string | null;
  pqAuthSeam?: RoomPqAuthSeamRequest | null;
}

export interface RoomWorkerOutcome {
  role: 'web' | 'mcp' | 'backup';
  scriptName: string;
  workerUrl: string | null;
  workersDevUrl: string | null;
  attachment: AttachedTarget | null;
  workersAiBinding: string | null;
  artifactsBindings: Array<{ name: string; namespace: string }>;
  kvBindings: Array<{ name: string; namespace_id: string }>;
  appliedSecrets: string[];
}

export interface CfRoomDeployResult {
  accountId: string;
  d1Id: string | null;
  kvNamespaces: ProvisionedKv[];
  r2Buckets: string[];
  web: RoomWorkerOutcome;
  mcp: RoomWorkerOutcome;
  backup: RoomWorkerOutcome | null;
  pqSecrets: {
    signingKid: string;
    kemKid: string;
    verifyKeySha256: string;
    generatedSecretNames: string[];
  } | null;
  pqAuthConfigured: boolean;
}

export interface GhCreateRepoRequest {
  owner?: string | null;
  name: string;
  description: string;
  branch?: string | null;
  commitMessage?: string | null;
  files?: Array<{ path: string; content: string }>;
  enableActionsPr?: boolean;
}

export interface HfZeroGpuEligibility {
  eligible: boolean;
  tier: 'pro' | 'free' | 'ineligible';
  maxZerogpuSpaces: number;
  quotaMultiplier: number;
  accountAgeDays: number | null;
  reasons: Array<
    | { kind: 'email-unverified' }
    | { kind: 'account-too-new'; accountAgeDays: number; requiredDays: number }
    | { kind: 'account-age-unknown' }
  >;
}

export interface HfWhoamiResult {
  id: string;
  username: string;
  fullname: string | null;
  isPro: boolean;
  emailVerified: boolean | null;
  canPay: boolean | null;
  createdAtUnix: number | null;
  eligibility: HfZeroGpuEligibility;
  orgs: Array<{ name: string; fullname: string | null; role: string | null }>;
}

export interface HfGatedModelCheck {
  modelId: string;
  gated: boolean;
  accessGranted: boolean;
  status: 'accessible' | 'gated-approval-required' | 'not-found' | 'unauthorized';
  acceptUrl: string | null;
}

export interface HfCreateSpaceRequest {
  name: string;
  organization?: string | null;
  private?: boolean;
  hardware?: 'zero-gpu' | 'cpu-basic';
  sdk?: string;
  existOk?: boolean;
}

export interface HfCreatedSpace {
  repoId: string;
  url: string;
  private: boolean;
  sdk: string;
  hardware: 'zero-gpu' | 'cpu-basic';
  alreadyExisted: boolean;
}

export interface HfUploadSpaceRequest {
  repoId: string;
  revision?: string;
  commitMessage: string;
  files: Array<{ path: string; content: string }>;
  dryRun?: boolean;
}

export interface HfUploadedSpaceCommit {
  repoId: string;
  revision: string;
  commitOid: string | null;
  commitUrl: string | null;
  fileCount: number;
  filePaths: string[];
  totalBytes: number;
  dryRun: boolean;
}

export interface IapSkuEntry {
  id: string;
  title: string;
  kind: 'character' | 'bundle';
  unlocks: string[];
  priceLabel?: string | null;
}

export interface EntitlementSnapshot {
  mode: 'always_unlocked' | 'store_kit2' | 'winrt_store' | 'sample_only';
  fullTeam: boolean;
  unlockedSlugs: string[];
  purchasedSkus: string[];
}

export type DeskProvider = 'ollama_local' | 'anthropic' | 'openai' | 'gemini' | 'openrouter';

export interface DeskChatRequest {
  provider: DeskProvider;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  systemPrompt?: string | null;
  characterSlug?: string | null;
  cloudConsentGranted?: boolean;
  ollamaBaseUrl?: string | null;
}

export interface DeskChatResponse {
  provider: DeskProvider;
  model: string;
  reply: string;
  usageTokens?: number | null;
}

export interface HttpBridgeRequest {
  method: string;
  url: string;
  headers?: Array<[string, string]> | Record<string, string>;
  body?: string | null;
}

export interface PqSessionSummary {
  authenticated: boolean;
  member_id: string | null;
  display_name: string | null;
  email_verified: boolean;
  expires_at: number | null;
}

export interface PqLogoutResponse {
  logged_out: boolean;
}

export interface PqAuthenticatedFetchRequest {
  url: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  headers?: Record<string, string>;
  body?: string | null;
}

export interface PqAuthenticatedFetchResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface PasskeyCredentialDescriptor {
  type: 'public-key';
  id: string;
  transports?: string[];
}

export interface PasskeyCreationOptions {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>;
  timeout: number;
  attestation: 'none';
  authenticatorSelection: {
    residentKey: 'preferred' | 'required' | 'discouraged';
    requireResidentKey: boolean;
    userVerification: 'required' | 'preferred' | 'discouraged';
  };
  excludeCredentials?: PasskeyCredentialDescriptor[];
}

export interface PasskeyRequestOptions {
  challenge: string;
  rpId: string;
  timeout: number;
  userVerification: 'required' | 'preferred' | 'discouraged';
  allowCredentials?: PasskeyCredentialDescriptor[];
}

export interface PasskeyRegistrationResponse {
  id: string;
  rawId?: string;
  type: 'public-key';
  response: {
    clientDataJSON: string;
    attestationObject: string;
    transports?: string[];
  };
}

export interface PasskeyAuthenticationResponse {
  id: string;
  rawId?: string;
  type: 'public-key';
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string;
  };
}

export interface CharacterKitIpc {
  call<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
  secretHas(key: string): Promise<boolean>;
  secretSet(key: string, value: string): Promise<void>;
  secretDelete(key: string): Promise<void>;
  secretClearAll(): Promise<void>;
  secretGet(key: string): Promise<string | null>;
  approveReady(): Promise<{ payload: string; digest: string }>;
  approveAnswer(approved: boolean, digest: string): Promise<boolean>;
  cfConnect(): Promise<boolean>;
  cfDisconnect(): Promise<void>;
  cfAccounts(): Promise<Array<Record<string, unknown>>>;
  cfDeploy(req: CfDeployRequest): Promise<CfDeployResult>;
  cfDeployRoom(req: CfRoomDeployRequest): Promise<CfRoomDeployResult>;
  cfSetSecrets(params: { accountId: string; scriptName: string; secretKeys: string[] }): Promise<unknown>;
  cfRemove(params: { accountId: string; scriptName: string }): Promise<boolean>;
  ghDeviceStart(): Promise<Record<string, unknown>>;
  ghDevicePoll(): Promise<unknown>;
  ghDisconnect(): Promise<void>;
  ghOrgs(): Promise<Array<Record<string, unknown>>>;
  ghCreateRepo(req: GhCreateRepoRequest): Promise<Record<string, unknown>>;
  hfConnect(): Promise<boolean>;
  hfDisconnect(): Promise<void>;
  hfWhoami(): Promise<HfWhoamiResult>;
  hfCheckGatedModels(modelIds: string[]): Promise<HfGatedModelCheck[]>;
  hfCreateSpace(req: HfCreateSpaceRequest): Promise<HfCreatedSpace>;
  hfUploadSpace(req: HfUploadSpaceRequest): Promise<HfUploadedSpaceCommit>;
  oauthLoopbackStart(providerId: string): Promise<string>;
  oauthLoopbackWait(providerId: string): Promise<boolean>;
  httpRequest(req: HttpBridgeRequest): Promise<Record<string, unknown>>;
  fetchPublicHttps(url: string, maxBytes?: number | null): Promise<Record<string, unknown>>;
  saveDownload(name: string, bytes: Uint8Array | number[]): Promise<string>;
  stateLoad(): Promise<string | null>;
  stateSave(stateJson: string): Promise<void>;
  iapCatalog(): Promise<IapSkuEntry[]>;
  iapEntitlements(): Promise<EntitlementSnapshot>;
  iapPurchase(skuId: string): Promise<EntitlementSnapshot>;
  iapRestore(): Promise<EntitlementSnapshot>;
  characterDeskChat(req: DeskChatRequest): Promise<DeskChatResponse>;
  pqAuthStartLogin(): Promise<PqSessionSummary>;
  pqAuthSessionStatus(): Promise<PqSessionSummary>;
  pqAuthLogout(): Promise<PqLogoutResponse>;
  pqAuthFetchAuthenticated(request: PqAuthenticatedFetchRequest): Promise<PqAuthenticatedFetchResponse>;
  pqPasskeyAvailable(): Promise<boolean>;
  pqPasskeyRegister(options: PasskeyCreationOptions): Promise<PasskeyRegistrationResponse>;
  pqPasskeyAuthenticate(options: PasskeyRequestOptions): Promise<PasskeyAuthenticationResponse>;
}

export function createCharacterKitIpc(opts?: CharacterKitIpcOptions): CharacterKitIpc;

export interface WizardAppConfig {
  requiresGithub?: boolean;
}

export interface WizardState {
  selectedClients: string[];
  demoMode: boolean;
  requiresGithub: boolean;
  githubOptIn: boolean;
  github: { repoFullName: string | null; seededAt: string | null };
  cloudflare: { accountId: string | null; workerUrl: string | null; healthCheckedAt: string | null };
  pairing: { verifiedClients: string[]; verifiedAt: string | null };
  play: { completedQuestIds: string[]; lastResultAt: string | null };
}

export function isGithubStepEnabled(state: Partial<WizardState> | null | undefined, appConfig?: WizardAppConfig): boolean;
export function getActiveWizardSteps(
  state: Partial<WizardState> | null | undefined,
  appConfig?: WizardAppConfig,
): readonly string[];
export function createWizardState(
  initial?: Partial<WizardState> & { github?: Partial<WizardState['github']> & { optedIn?: boolean } },
  appConfig?: WizardAppConfig,
): WizardState;
export function isStepComplete(state: WizardState, stepId: string): boolean;
export function evaluateWizardProgress(state: WizardState, appConfig?: WizardAppConfig): {
  steps: Array<{ id: string; stepNumber: number; completed: boolean }>;
  currentStep: string;
  completedCount: number;
  totalSteps: number;
  complete: boolean;
  githubEnabled: boolean;
};
export function canAccessWizardStep(state: WizardState, stepId: string, appConfig?: WizardAppConfig): boolean;

export function computeSha256Hex(payload: string): Promise<string>;
export function verifyApprovalEnvelope(envelope: { payload: string; digest?: string; digest_sha256?: string }): Promise<{
  computedHex: string;
  expectedHex: string;
  verified: boolean;
}>;

export interface RecallArmInput {
  id: string;
  label?: string;
  originMode?: 'sample' | 'live';
  originWorkerUrl?: string;
  onUndo?: () => void;
  onCommit?: () => void;
  onChange?: () => void;
}

export interface RecallQueue {
  arm(item: RecallArmInput): void;
  undoLatest(): boolean;
  cancelAll(): void;
  cancelWhere(predicate: (entry: { id: string; label: string; left: number; originMode: 'sample' | 'live'; originWorkerUrl: string }) => boolean): string[];
  flushAll(): void;
  current(): { id: string; label: string; left: number; undo: () => boolean } | null;
  activeIds(): string[];
  count(): number;
}

export function createRecallQueue(opts?: { intervalMs?: number; countdownSeconds?: number }): RecallQueue;
export function reconcileHydratedQueue<T extends { id: string }>(
  existing: T[],
  incoming: T[],
  activeRecallIds: Set<string> | Iterable<string>,
): T[];

export function levelFromXp(xp: number, xpPerLevel?: number): number;
export function createQuestEngine(
  definitions: Array<{ id: string; xp?: number }>,
  initialState?: { xpPerLevel?: number; demoMode?: boolean; muted?: boolean; completed?: Record<string, { completedAt?: string; evidence?: string }> },
): {
  completeQuest(id: string, evidence: string, completedAt?: string): { questId: string; newlyCompleted: boolean; xp: number; level: number };
  isCompleted(id: string): boolean;
  setDemoMode(next: boolean): boolean;
  setMuted(next: boolean): boolean;
  snapshot(): {
    demoMode: boolean;
    muted: boolean;
    xp: number;
    level: number;
    completedCount: number;
    totalQuests: number;
    completed: Record<string, { questId: string; completedAt: string; evidence: string }>;
  };
};

export function sanitizePlainData<T>(value: T): T;
export function createStatePersistence<T extends Record<string, unknown>>(
  ipc: Pick<CharacterKitIpc, 'stateLoad' | 'stateSave'>,
  opts?: {
    schemaVersion?: number;
    defaults?: Partial<T>;
    migrate?: (oldState: Record<string, unknown>, targetVersion: number) => Record<string, unknown>;
  },
): {
  load(): Promise<T & { schemaVersion: number }>;
  save(state: Partial<T>): Promise<T & { schemaVersion: number }>;
};

export interface ClientUiCard extends RenderedClientRecipe {
  distribution: 'store' | 'linux';
  canCopyUrl: boolean;
  canCopyCli: boolean;
  canCopyConfig: boolean;
  canOpenDeeplink: boolean;
  canSavePanel: boolean;
  canWriteConfigFile: boolean;
}

export function buildClientCards(opts: {
  clientIds: readonly string[];
  appConfig: AppRecipeConfig;
  distribution?: 'store' | 'linux';
}): ClientUiCard[];

export type RosterStatus = 'sample' | 'idle' | 'drafting' | 'needs_approval' | 'live';

export const ROSTER_STATUSES: readonly RosterStatus[];

export interface RosterCharacterInput {
  slug: string;
  name?: string;
  role?: string;
  handoffTargets?: readonly string[];
}

export interface RosterCharacterState {
  slug: string;
  name: string;
  role: string;
  unlocked: boolean;
  status: RosterStatus;
  workerUrl: string | null;
  handoffTargets: string[];
  lastNote: string | null;
}

export interface RosterHandoff {
  id: string;
  from: string;
  to: string;
  summary: string;
  payload: unknown;
  status: 'pending' | 'completed';
  createdAt: string;
}

export function createRosterState(
  characters: readonly RosterCharacterInput[],
  initial?: {
    unlockedSlugs?: readonly string[];
    allUnlocked?: boolean;
    selectedSlug?: string;
    statuses?: Record<string, RosterStatus>;
    workerUrls?: Record<string, string>;
  },
): {
  select(slug: string): RosterCharacterState;
  setUnlocked(unlockedSlugs: readonly string[], allUnlocked?: boolean): void;
  setStatus(slug: string, status: RosterStatus, note?: string | null): RosterCharacterState;
  setWorkerUrl(slug: string, workerUrl: string): RosterCharacterState;
  enqueueHandoff(input: { from: string; to: string; summary: string; payload?: unknown; createdAt?: string }): RosterHandoff;
  completeHandoff(id: string): RosterHandoff;
  snapshot(): {
    selectedSlug: string;
    selected: RosterCharacterState;
    unlockedCount: number;
    totalCount: number;
    characters: RosterCharacterState[];
    handoffs: RosterHandoff[];
  };
};

export function disconnectAll(
  ipc: Partial<CharacterKitIpc>,
  opts?: {
    removeWorker?: boolean;
    accountId?: string;
    scriptName?: string;
    clearSecrets?: boolean;
  },
): Promise<{
  ok: boolean;
  steps: Array<{ step: string; ok: boolean; error?: string }>;
  errors: Array<{ step: string; error: string }>;
}>;

export type SetupTierId = 'tier0_local' | 'tier1_cloudflare' | 'tier2_zerogpu';
export type DeploymentTier = 'tier0_local' | 'tier1_cloudflare';

export const SETUP_TIER_IDS: readonly ['tier0_local', 'tier1_cloudflare', 'tier2_zerogpu'];
export const TIER0_WIZARD_STEPS: readonly ['connect-ai', 'local-mcp', 'pairing', 'play'];
export const DEPLOYMENT_TIERS: readonly ['tier0_local', 'tier1_cloudflare'];

export interface SetupTierCatalogEntry {
  readonly id: SetupTierId;
  readonly order: number;
  readonly accountsRequired: number;
  readonly label: string;
  readonly shortLabel: string;
  readonly summary: string;
  readonly transports: readonly string[];
  readonly bindHost: string | null;
  readonly storage: string;
  readonly creativeOnly: boolean;
  readonly optional: boolean;
}

export const SETUP_TIER_CATALOG: readonly SetupTierCatalogEntry[];

export interface SetupTierGuidanceItem extends SetupTierCatalogEntry {
  readonly active: boolean;
  readonly configured: boolean;
  readonly endpointUrl: string | null;
}

export interface BuildTierSetupGuidanceOptions {
  hasLocalMcp?: boolean;
  hasCloudflareWorker?: boolean;
  isCreativeAgent?: boolean;
  includeTier2?: boolean;
  localUrl?: string | null;
  remoteUrl?: string | null;
}

export interface TierSetupGuidance {
  readonly tiers: SetupTierGuidanceItem[];
  readonly activeTier: 'sample' | 'tier0_local' | 'tier1_cloudflare';
  readonly recommendedNextTier: SetupTierId | null;
  readonly canUpgradeToTier1: boolean;
  readonly sameSchemaGuarantee: true;
  readonly upgradeHeadline: string;
  readonly upgradeReasons: readonly string[];
}

export function isStrictLoopbackMcpUrl(rawUrl: string): boolean;
export function buildTierSetupGuidance(options?: BuildTierSetupGuidanceOptions): TierSetupGuidance;

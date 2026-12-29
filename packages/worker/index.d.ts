// SPDX-License-Identifier: Apache-2.0

export type AuthMode = 'none' | 'bearer' | 'oauth';

export interface AuthResult {
  ok: boolean;
  via?: 'none' | 'bearer' | 'session' | 'public_discovery';
  principal?: unknown;
  status?: number;
  error?: string;
  headers?: Record<string, string>;
}

export interface McpToolAnnotations {
  title: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDefinition<TArgs = Record<string, unknown>, TContext = McpToolContext> {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
  _meta?: Record<string, unknown>;
  handler: (args: TArgs, ctx: TContext) => Promise<unknown> | unknown;
}

export interface McpToolContext {
  auth: AuthResult;
  request: Request;
  url: URL;
  tool: Omit<McpToolDefinition, 'handler'>;
  [key: string]: unknown;
}

export interface RateLimitConfig {
  maxRequests?: number;
  windowMs?: number;
  maxKeys?: number;
}

export interface AuthGateConfig {
  mode?: AuthMode;
  bearerSecret?: string;
  verifyBearer?: (token: string, request: Request) => Promise<unknown> | unknown;
  verifyToken?: (token: string, request: Request) => Promise<unknown> | unknown;
  verifySession?: (request: Request, cookies: Map<string, string>) => Promise<unknown> | unknown;
  authorizationServers?: string[];
  authorizationServer?: {
    issuer?: string;
    authorization_endpoint: string;
    token_endpoint: string;
    registration_endpoint?: string;
    scopes_supported?: string[];
    response_types_supported?: string[];
    grant_types_supported?: string[];
    code_challenge_methods_supported?: string[];
    token_endpoint_auth_methods_supported?: string[];
  };
  scopesSupported?: string[];
  resourceName?: string;
  resourceDocumentation?: string;
}

export interface McpWorkerHandlerConfig {
  server: {
    name: string;
    version: string;
  };
  tools: Array<McpToolDefinition<any, McpToolContext>>;
  resources?: Array<Record<string, unknown>>;
  readResource?: (uri: string, ctx: Record<string, unknown>) => Promise<unknown> | unknown;
  prompts?: Array<Record<string, unknown>>;
  getPrompt?: (name: string, args: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<unknown> | unknown;
  instructions?: string;
  mcpPath?: string;
  maxBodyBytes?: number;
  csp?: string;
  publicDiscovery?: boolean;
  trustForwardedHeaders?: boolean;
  auth?: AuthGateConfig;
  csrf?: {
    csrfHeader?: string;
    expectedCsrf?: string;
    verifyCsrf?: (token: string, request: Request) => Promise<boolean> | boolean;
    allowedFetchSites?: string[];
    allowMissingOrigin?: boolean;
  };
  rateLimit?: RateLimitConfig | false;
  rateLimitKey?: (request: Request) => string;
  corsOrigins?: string[] | ((origin: string, request: Request) => boolean);
  cardExtras?: Record<string, unknown> | ((origin: string, ctx: Record<string, unknown>) => Record<string, unknown>);
  fallback?: (request: Request, ctx: Record<string, unknown>) => Promise<Response | null> | Response | null;
}

export const AUTH_MODES: ReadonlySet<AuthMode>;
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[];
export const LATEST_PROTOCOL_VERSION: '2026-07-28';
export const DEFAULT_PROTOCOL_VERSION: string;
export const LEGACY_PROTOCOL_VERSION: '2025-06-18';
export const DUAL_SPEC_PROTOCOL_VERSIONS: readonly string[];
export const DEFAULT_CSP: string;
export const DEFAULT_MAX_BODY_BYTES: number;

export function escapeHtml(value: unknown): string;
export function applySecurityHeaders(response: Response, opts?: { csp?: string; includeCsp?: boolean; cacheControl?: string | false; corsOrigin?: string }): Response;
export function jsonResponse(data: unknown, status?: number, headers?: HeadersInit, securityOpts?: Record<string, unknown>): Response;
export function rpcOk(id: unknown, result: unknown, headers?: HeadersInit, securityOpts?: Record<string, unknown>): Response;
export function rpcError(id: unknown, code: number, message: string, status?: number, headers?: HeadersInit, securityOpts?: Record<string, unknown>): Response;
export function timingSafeEqual(a: string, b: string): Promise<boolean>;
export function readBoundedBody(request: Request, maxBytes?: number): Promise<{ ok: true; bytes: Uint8Array; text: string } | { ok: false; status: number; error: string }>;
export function checkOriginAndCsrf(request: Request, allowedOrigin: string, opts?: Record<string, unknown>): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
export function createRateLimiter(config?: RateLimitConfig): {
  check: (rawKey: string, now?: number) => { allowed: boolean; remaining: number; resetMs: number; retryAfterSec: number };
  size: () => number;
};
export function signHmacSha256(secret: string, data: string): Promise<string>;
export function verifyHmacSha256(secret: string, data: string, signature: string): Promise<boolean>;
export function parseCookies(request: Request): Map<string, string>;
export function formatSessionCookie(name: string, value: string, maxAgeSeconds: number, opts?: { secure?: boolean; sameSite?: string; path?: string }): string;
export function createAuthGate(config?: AuthGateConfig): {
  mode: AuthMode;
  authenticate: (request: Request, url: URL) => Promise<AuthResult>;
  protectedResourceMetadata: (origin: string, mcpPath?: string) => Record<string, unknown> | null;
  authorizationServerMetadata: (origin: string) => Record<string, unknown> | null;
  unauthorizedHeaders: (origin: string, mcpPath?: string) => Record<string, string>;
};
export function createMcpWorkerHandler(config: McpWorkerHandlerConfig): (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response>;

export type {
  CardFederationDocument,
  CardFederationInput,
  EmbedAuthMode,
  EmbedContractDocument,
  EmbedContractInput,
  EmbedSandboxToken,
  EmbedSectionInput,
  EmbedSectionNormalized,
  EmbedSurfaceMode,
  FederationVerifier,
  FederationVerifierConfig,
  FederationVerifierPrincipal,
  NonDuplicatingDomainBoundary,
  QuestHookVerificationMode,
  QuestHooksDocument,
  QuestHooksInput,
  SafeFederationUrlOptions,
} from './federation.d.ts';

import type {
  CardFederationDocument,
  CardFederationInput,
  EmbedContractDocument,
  EmbedContractInput,
  QuestHooksDocument,
  QuestHooksInput,
} from './federation.d.ts';

export interface ServerCardBase {
  name: string;
  title: string;
  description: string;
  version: string;
  agentCardUrl?: string;
  embed?: EmbedContractInput;
  questHooks?: QuestHooksInput;
  federation?: CardFederationInput;
}

export type ServerCardInput =
  | (ServerCardBase & { remoteUrl: string; remotes?: undefined })
  | (ServerCardBase & { remoteUrl?: undefined; remotes: ReadonlyArray<{ readonly type: 'streamable-http'; readonly url: string }> });

export interface ServerCardDocument {
  readonly $schema: string;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly version: string;
  readonly remotes: ReadonlyArray<{ readonly type: 'streamable-http'; readonly url: string }>;
  readonly agentCardUrl?: string;
  readonly capabilities?: {
    readonly embeddableSections?: boolean;
    readonly questHooks?: boolean;
    readonly pqFederation?: boolean;
  };
  readonly embed?: EmbedContractDocument;
  readonly questHooks?: QuestHooksDocument;
  readonly federation?: CardFederationDocument;
}

export interface ServerCardHandlerOptions {
  basePath?: string;
  defaultTarget?: string;
  cacheControl?: string;
  checkRateLimit?: (
    request: Request,
    info: { target: string; path: string; runtimeCtx: Record<string, unknown> },
  ) => Promise<boolean> | boolean;
}

export const SERVER_CARD_SCHEMA: string;
export const SERVER_CARD_MEDIA_TYPE: string;
export const SERVER_CARD_CACHE_CONTROL: string;
export const SERVER_CARD_CORS_HEADERS: ReadonlyArray<readonly [string, string]>;

export function makeServerCardEtag(body: string | ServerCardDocument | Record<string, unknown>): string;
export function etagMatches(ifNoneMatch: string | null, etag: string): boolean;
export function buildServerCard(input: ServerCardInput): ServerCardDocument;
export function createServerCardHandler(
  cardsByTarget: Record<string, ServerCardInput | ServerCardDocument>,
  opts?: ServerCardHandlerOptions,
): (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response | null>;

export type {
  WorkersAiFreeTierPolicy,
  WorkersAiModelEntry,
  WorkersAiRegistry,
  WorkersAiTask,
} from '../../registry/workers-ai.d.ts';

export {
  getWorkersAiModel,
  validateWorkersAiModelId,
  validateWorkersAiRegistry,
  WORKERS_AI_MODELS,
  WORKERS_AI_REGISTRY,
} from '../../registry/workers-ai.d.ts';

import type { WorkersAiModelEntry, WorkersAiTask } from '../../registry/workers-ai.d.ts';

export interface WorkersAiBinding {
  run: (model: string, input: Record<string, unknown>, options?: { signal?: AbortSignal }) => Promise<unknown>;
}

export interface WorkersAiClientOptions {
  maxInputChars?: number;
  maxTokens?: number;
  timeoutMs?: number;
  maxAudioBytes?: number;
  defaultModels?: Partial<Record<WorkersAiTask, string>>;
}

export type WorkersAiFallbackReason =
  | 'binding_unavailable'
  | 'daily_neuron_limit'
  | 'upstream_error'
  | 'invalid_json'
  | 'timeout'
  | 'aborted';

export interface WorkersAiFallbackResult {
  readonly ok: false;
  readonly fallback: true;
  readonly rateLimited: boolean;
  readonly reason: WorkersAiFallbackReason;
  readonly model: string;
  readonly retryAtUtc?: string;
  readonly error?: string;
}

export interface WorkersAiTextSuccess {
  readonly ok: true;
  readonly fallback: false;
  readonly rateLimited: false;
  readonly model: string;
  readonly text: string;
}

export interface WorkersAiJsonSuccess<T = unknown> {
  readonly ok: true;
  readonly fallback: false;
  readonly rateLimited: false;
  readonly model: string;
  readonly data: T;
  readonly text: string;
}

export interface WorkersAiEmbedSuccess {
  readonly ok: true;
  readonly fallback: false;
  readonly rateLimited: false;
  readonly model: string;
  readonly embeddings: number[][];
  readonly shape: number[] | null;
}

export interface WorkersAiImageSuccess {
  readonly ok: true;
  readonly fallback: false;
  readonly rateLimited: false;
  readonly model: string;
  readonly image: string | Uint8Array | ReadableStream;
  readonly format: 'base64' | 'bytes' | 'stream';
}

export interface WorkersAiTranscribeSuccess {
  readonly ok: true;
  readonly fallback: false;
  readonly rateLimited: false;
  readonly model: string;
  readonly text: string;
  readonly words: unknown[] | null;
  readonly vtt: string | null;
}

export interface WorkersAiClient {
  runText: (params: {
    model?: string;
    prompt: string;
    system?: string;
    maxTokens?: number;
    signal?: AbortSignal;
  }) => Promise<WorkersAiTextSuccess | WorkersAiFallbackResult>;
  runJson: <T = unknown>(params: {
    model?: string;
    prompt: string;
    system?: string;
    schemaName?: string;
    maxTokens?: number;
    signal?: AbortSignal;
  }) => Promise<WorkersAiJsonSuccess<T> | WorkersAiFallbackResult>;
  embed: (params: {
    model?: string;
    text: string | string[];
    signal?: AbortSignal;
  }) => Promise<WorkersAiEmbedSuccess | WorkersAiFallbackResult>;
  generateImage: (params: {
    model?: string;
    prompt: string;
    steps?: number;
    width?: number;
    height?: number;
    signal?: AbortSignal;
  }) => Promise<WorkersAiImageSuccess | WorkersAiFallbackResult>;
  transcribe: (params: {
    model?: string;
    audio: string | Uint8Array | ArrayBuffer | number[];
    signal?: AbortSignal;
  }) => Promise<WorkersAiTranscribeSuccess | WorkersAiFallbackResult>;
  listModels: (task?: WorkersAiTask) => readonly WorkersAiModelEntry[];
}

export const DEFAULT_WORKERS_AI_MAX_INPUT_CHARS: number;
export const DEFAULT_WORKERS_AI_MAX_TOKENS: number;
export const HARD_MAX_WORKERS_AI_TOKENS: number;
export const DEFAULT_WORKERS_AI_TIMEOUT_MS: number;
export const DEFAULT_WORKERS_AI_AUDIO_BYTES: number;
export const WORKERS_AI_RETRY_AT_UTC: string;
export const MIN_WORKERS_AI_IMAGE_DIM: number;
export const MAX_WORKERS_AI_IMAGE_DIM: number;

export function isWorkersAiQuotaError(err: unknown): boolean;
export function createWorkersAiClient(envAi: WorkersAiBinding | null | undefined, options?: WorkersAiClientOptions): WorkersAiClient;

export interface AgentCardSkill {
  id: string;
  name: string;
  description: string;
  tags?: readonly string[];
}

export interface AgentCardInterface {
  readonly url: string;
  readonly protocolBinding: 'HTTP+JSON' | 'JSONRPC' | 'GRPC';
  readonly protocolVersion: string;
}

export interface AgentCardInput {
  slug: string;
  name: string;
  role: string;
  description: string;
  version?: string;
  a2aUrl?: string;
  url?: string;
  mcpUrl?: string;
  protocolBinding?: 'HTTP+JSON' | 'JSONRPC' | 'GRPC';
  supportedInterfaces?: readonly AgentCardInterface[];
  defaultInputModes?: readonly string[];
  defaultOutputModes?: readonly string[];
  avatarUrl?: string;
  mcpApps?: boolean;
  authSchemes?: readonly string[];
  skills?: readonly AgentCardSkill[];
  handoffTargets?: readonly string[];
  serverCardUrl?: string;
  embed?: EmbedContractInput;
  questHooks?: QuestHooksInput;
  federation?: CardFederationInput;
}

export interface AgentCardDocument {
  readonly schemaVersion: 'a2a/1.0';
  readonly slug: string;
  readonly name: string;
  readonly role: string;
  readonly description: string;
  readonly version: string;
  readonly supportedInterfaces: readonly AgentCardInterface[];
  readonly url: string;
  readonly mcpUrl: string;
  readonly serverCardUrl?: string;
  readonly iconUrl?: string;
  readonly avatarUrl?: string;
  readonly capabilities: {
    readonly streaming: boolean;
    readonly pushNotifications: boolean;
    readonly extendedAgentCard: boolean;
    readonly mcpApps: boolean;
    readonly humanApprovalGate: boolean;
    readonly embeddableSections?: boolean;
    readonly questHooks?: boolean;
    readonly pqFederation?: boolean;
  };
  readonly defaultInputModes: readonly string[];
  readonly defaultOutputModes: readonly string[];
  readonly securitySchemes: Readonly<Record<string, Record<string, unknown>>>;
  readonly skills: readonly AgentCardSkill[];
  readonly handoffTargets: readonly string[];
  readonly embed?: EmbedContractDocument;
  readonly questHooks?: QuestHooksDocument;
  readonly federation?: CardFederationDocument;
}

export const AGENT_CARD_PATH: string;
export const AGENT_CARD_MEDIA_TYPE: string;
export function buildAgentCard(input: AgentCardInput): AgentCardDocument;
export function createAgentCardHandler(
  cardInput: AgentCardInput,
  opts?: {
    path?: string;
    cacheControl?: string;
    checkRateLimit?: (request: Request, info: { slug: string; path: string; runtimeCtx: Record<string, unknown> }) => Promise<boolean> | boolean;
  },
): (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response | null>;

export interface McpAppCardState {
  slug?: string;
  name: string;
  role?: string;
  status?: 'sample' | 'idle' | 'drafting' | 'needs_approval' | 'live';
  summary?: string;
  xp?: number;
  pendingAction?: string;
  handoffTo?: string;
  avatarDataUri?: string;
}

export const MCP_APP_MIME_TYPE: string;
export function buildCharacterCardHtml(cardState: McpAppCardState): string;
export function buildMcpAppToolMeta(slugOrUri: string): { ui: { resourceUri: string } };
export function buildMcpAppUiResource(
  cardState: McpAppCardState,
  opts?: { uri?: string; name?: string; description?: string },
): { uri: string; name: string; mimeType: string; description?: string; text: string };
export function buildMcpAppToolResult(data: unknown, cardState?: McpAppCardState): {
  content: Array<Record<string, unknown>>;
};

export {
  assertSafeFederationUrl,
  attachVerifiedSessionHeader,
  buildFederationJwks,
  createFederationSigningKeyring,
  createFederationVerifier,
  createMlDsa65KeyEntryFromSeed,
  createRemoteJwksVerifier,
  DEFAULT_ASSERTION_TTL_SECONDS,
  DEFAULT_FEDERATION_CLOCK_SKEW_SECONDS,
  DEFAULT_JWKS_CACHE_TTL_MS,
  DEFAULT_JWKS_FETCH_TIMEOUT_MS,
  DEFAULT_JWKS_MIN_REFRESH_INTERVAL_MS,
  DEFAULT_MAX_VERIFY_LIFETIME_SECONDS,
  EMBED_ALLOWED_SANDBOX_TOKENS,
  EMBED_AUTH_MODES,
  EMBED_CONTRACT_VERSION,
  EMBED_SURFACE_MODES,
  exportEs256PublicJwk,
  exportMlDsa65PublicJwk,
  extractVerifiedSessionToken,
  FEDERATION_CONTRACT_VERSION,
  fetchFederationJwks,
  importKeyringFromJwks,
  issueVerifiedMemberAssertionV1Legacy,
  issueVerifiedMemberAssertionV2,
  MAX_FEDERATION_JWKS_BYTES,
  MAX_FEDERATION_JWKS_KEYS,
  NON_DUPLICATING_DOMAIN_API_BOUNDARIES,
  normalizeCardFederation,
  normalizeEmbedContract,
  normalizeQuestHooks,
  QUEST_HOOK_CONTRACT_VERSION,
  QUEST_HOOK_VERIFICATION_MODES,
  requireVerifiedMember,
  signFederationIdToken,
  toDualVerifyKeyring,
  VERIFIED_SESSION_HEADER,
  verifyFederationIdToken,
  verifyVerifiedMemberAssertion,
  verifyVerifiedSessionRequest,
} from './federation.d.ts';

export {
  createStdioLineFramer,
  createStdioMcpServer,
  DEFAULT_MAX_LINE_BYTES,
  encodeStdioMessage,
  startStdioMcpServer,
  STDIO_DEFAULT_MCP_PATH,
  STDIO_DEFAULT_ORIGIN,
  type StdioAttachedHandle,
  type StdioAttachOptions,
  type StdioCommonOptions,
  type StdioLineFramer,
  type StdioLineFramerOptions,
  type StdioMcpServer,
  type StdioMcpServerOptions,
  type StdioReadableStreamLike,
  type StdioWritableStreamLike,
} from './stdio-server.d.ts';

export {
  ARTIFACTS_ERROR_CODES,
  ARTIFACTS_FREE_TIER_LIMITS,
  ARTIFACTS_SPEND_COUNTERS_MIGRATION_SQL,
  ARTIFACTS_SPEND_METERS,
  breakdownArtifactsBilledOps,
  calculateArtifactsBilledOps,
  createArtifactsBudgetExceededResponse,
  createArtifactsClient,
  DEFAULT_ARTIFACTS_TOKEN_TTL_SECONDS,
  evaluateArtifactsBudget,
  getArtifactsD1OpsUsed,
  getArtifactsErrorCode,
  MAX_ARTIFACTS_SHORT_TOKEN_TTL_SECONDS,
  reserveArtifactsD1Ops,
  stripArtifactsTokenExpiry,
  validateArtifactsIdentifier,
  validateArtifactsTokenTtl,
  type ArtifactsBindingLike,
  type ArtifactsClient,
  type ArtifactsClientOptions,
  type ArtifactsFailureResult,
  type ArtifactsRepoHandleLike,
  type ArtifactsTokenScope,
} from './artifacts.d.ts';

export {
  buildAlarmIdempotencyKey,
  canScheduleAlarm,
  computeAlarmRetryBackoffMs,
  createDoAlarmScheduler,
  createDurableObjectBudgetExceededResponse,
  DEFAULT_DO_ALARM_SCHEDULER_OPTIONS,
  DO_ALARM_SCHEDULER_MIGRATION_SQL,
  DO_ALARM_SCHEDULER_MIGRATION_STATEMENTS,
  DO_SPEND_COUNTERS_MIGRATION_SQL,
  DURABLE_OBJECT_DEFAULT_MEMORY_MB,
  DURABLE_OBJECT_MIN_ALARM_INTERVAL_MS,
  DURABLE_OBJECT_SPEND_METERS,
  DURABLE_OBJECT_SQL_LEDGER_PAGE_HEADROOM_BYTES,
  DURABLE_OBJECT_SQL_LEDGER_READS,
  DURABLE_OBJECT_SQL_LEDGER_READS_PER_UPSERT,
  DURABLE_OBJECT_SQL_LEDGER_WRITES_PER_METER,
  ensureDoAlarmSchedulerSchema,
  ensureDurableObjectSpendCountersTable,
  estimateDurableObjectGbSeconds,
  estimateDurableObjectMilliGbSeconds,
  evaluateDurableObjectDailyGuard,
  evaluateDurableObjectStorageGuard,
  getDurableObjectSqlUsage,
  reserveDurableObjectD1Budget,
  reserveDurableObjectSqlBudget,
  validateAlarmJobId,
  type DoAlarmBudgetMode,
  type DoAlarmBudgetOptions,
  type DoAlarmExecutedRecord,
  type DoAlarmExecutionContext,
  type DoAlarmFailureRecord,
  type DoAlarmHandleResult,
  type DoAlarmHandlerMap,
  type DoAlarmInfoLike,
  type DoAlarmJobHandler,
  type DoAlarmJobRecord,
  type DoAlarmJobStatus,
  type DoAlarmMaxRetryMode,
  type DoAlarmScheduleJobInput,
  type DoAlarmScheduleJobResult,
  type DoAlarmScheduler,
  type DoAlarmSchedulerOptions,
  type DoAlarmSkippedRecord,
  type DoAlarmStorageLike,
  type DoAlarmSyncAction,
} from './alarm-scheduler.d.ts';

export {
  createPortableSql,
  durableSql,
  isDurableStorage,
  isNodeDatabaseLike,
  isPortableSql,
  nodeSql,
  runSqlMigrations,
  type DurableStorage,
  type NodeDatabaseLike,
  type Sql,
  type SqlValue,
} from './sqlite.d.ts';

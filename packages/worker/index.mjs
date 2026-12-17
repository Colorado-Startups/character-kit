// SPDX-License-Identifier: Apache-2.0
// Barrel export for @colorado-startups/character-kit/worker.

export {
  createWorkersAiClient,
  DEFAULT_WORKERS_AI_AUDIO_BYTES,
  DEFAULT_WORKERS_AI_MAX_INPUT_CHARS,
  DEFAULT_WORKERS_AI_MAX_TOKENS,
  DEFAULT_WORKERS_AI_TIMEOUT_MS,
  getWorkersAiModel,
  HARD_MAX_WORKERS_AI_TOKENS,
  isWorkersAiQuotaError,
  MAX_WORKERS_AI_IMAGE_DIM,
  MIN_WORKERS_AI_IMAGE_DIM,
  validateWorkersAiModelId,
  validateWorkersAiRegistry,
  WORKERS_AI_MODELS,
  WORKERS_AI_REGISTRY,
  WORKERS_AI_RETRY_AT_UTC,
} from './ai.mjs';
export { AUTH_MODES, createAuthGate, formatSessionCookie, parseCookies, signHmacSha256, verifyHmacSha256 } from './auth.mjs';
export { checkOriginAndCsrf, createRateLimiter, DEFAULT_MAX_BODY_BYTES, readBoundedBody, timingSafeEqual } from './gates.mjs';
export { applySecurityHeaders, DEFAULT_CSP, escapeHtml, jsonResponse, rpcError, rpcOk } from './headers.mjs';
export {
  createMcpWorkerHandler,
  DEFAULT_PROTOCOL_VERSION,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  LEGACY_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from './mcp.mjs';
export {
  buildServerCard,
  createServerCardHandler,
  etagMatches,
  makeServerCardEtag,
  SERVER_CARD_CACHE_CONTROL,
  SERVER_CARD_CORS_HEADERS,
  SERVER_CARD_MEDIA_TYPE,
  SERVER_CARD_SCHEMA,
} from './server-card.mjs';
export {
  AGENT_CARD_MEDIA_TYPE,
  AGENT_CARD_PATH,
  buildAgentCard,
  createAgentCardHandler,
} from './agent-card.mjs';
export {
  buildCharacterCardHtml,
  buildMcpAppToolMeta,
  buildMcpAppToolResult,
  buildMcpAppUiResource,
  MCP_APP_MIME_TYPE,
} from './mcp-apps.mjs';

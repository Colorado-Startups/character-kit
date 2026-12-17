// SPDX-License-Identifier: Apache-2.0
// Barrel export for @colorado-startups/character-kit/worker.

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
  buildMcpAppToolResult,
  MCP_APP_MIME_TYPE,
} from './mcp-apps.mjs';

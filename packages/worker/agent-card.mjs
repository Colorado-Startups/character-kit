// SPDX-License-Identifier: Apache-2.0
// Thin facade over @colorado-startups/cloudflare-free-tier-guard/edge adding
// standardized embed, quest-hook, and PQ-6 federation capability metadata for A2A v1.0 Agent Cards.

import {
  AGENT_CARD_MEDIA_TYPE,
  AGENT_CARD_PATH,
  applySecurityHeaders,
  assertSafeHttpsUrl,
  buildAgentCard as cfgBuildAgentCard,
  createAgentCardHandler as cfgCreateAgentCardHandler,
  etagMatches,
  makeServerCardEtag,
  SERVER_CARD_CACHE_CONTROL,
  SERVER_CARD_CORS_HEADERS,
  stripTrailingSlashes,
} from '@colorado-startups/cloudflare-free-tier-guard/edge';
import {
  normalizeCardFederation,
  normalizeEmbedContract,
  normalizeQuestHooks,
} from './federation.mjs';

export { AGENT_CARD_MEDIA_TYPE, AGENT_CARD_PATH };

function hasAgentCardExtensions(input) {
  return Boolean(
    input
    && typeof input === 'object'
    && !Array.isArray(input)
    && (
      input.embed !== undefined
      || input.questHooks !== undefined
      || input.federation !== undefined
      || input.serverCardUrl !== undefined
    ),
  );
}

function applyCorsHeaders(headers) {
  for (const [key, value] of SERVER_CARD_CORS_HEADERS) {
    headers.set(key, value);
  }
  return headers;
}

/**
 * Builds an immutable A2A v1.0 Agent Card, delegating base validation to
 * `@colorado-startups/cloudflare-free-tier-guard/edge` and optionally attaching
 * standardized `embed`, `questHooks`, `federation`, and `serverCardUrl` metadata.
 */
export function buildAgentCard(input) {
  const base = cfgBuildAgentCard(input);
  if (!hasAgentCardExtensions(input)) {
    return base;
  }

  const serverCardUrl = input.serverCardUrl !== undefined
    ? assertSafeHttpsUrl(input.serverCardUrl, 'agentCard.serverCardUrl')
    : undefined;
  const embed = input.embed !== undefined
    ? normalizeEmbedContract(input.embed, 'agentCard.embed')
    : undefined;
  const questHooks = input.questHooks !== undefined
    ? normalizeQuestHooks(input.questHooks, 'agentCard.questHooks')
    : undefined;
  const federation = input.federation !== undefined
    ? normalizeCardFederation(input.federation, 'agentCard.federation')
    : undefined;

  return Object.freeze({
    ...base,
    ...(serverCardUrl !== undefined ? { serverCardUrl } : {}),
    capabilities: Object.freeze({
      ...base.capabilities,
      ...(embed !== undefined ? { embeddableSections: true } : {}),
      ...(questHooks !== undefined ? { questHooks: true } : {}),
      ...(federation !== undefined ? { pqFederation: true } : {}),
    }),
    ...(embed !== undefined ? { embed } : {}),
    ...(questHooks !== undefined ? { questHooks } : {}),
    ...(federation !== undefined ? { federation } : {}),
  });
}

/**
 * Creates a Worker handler serving `/.well-known/agent-card.json` with ETag,
 * CORS, and security headers via `@colorado-startups/cloudflare-free-tier-guard/edge`.
 */
export function createAgentCardHandler(cardInput, opts = {}) {
  if (!hasAgentCardExtensions(cardInput)) {
    return cfgCreateAgentCardHandler(cardInput, opts);
  }

  const card = buildAgentCard(cardInput);
  const path = stripTrailingSlashes(String(opts.path || AGENT_CARD_PATH).trim() || AGENT_CARD_PATH) || AGENT_CARD_PATH;
  const cacheControl =
    typeof opts.cacheControl === 'string' && opts.cacheControl.trim()
      ? opts.cacheControl.trim()
      : SERVER_CARD_CACHE_CONTROL;
  const body = `${JSON.stringify(card, null, 2)}\n`;
  const etag = makeServerCardEtag(body);

  return async function handleAgentCardRequest(request, runtimeCtx = {}) {
    const url = new URL(request.url);
    if (stripTrailingSlashes(url.pathname) !== path) {
      return null;
    }

    if (typeof opts.checkRateLimit === 'function') {
      const limited = await opts.checkRateLimit(request, { slug: card.slug, path, runtimeCtx });
      if (limited) {
        const headers = applyCorsHeaders(
          new Headers([
            ['content-type', AGENT_CARD_MEDIA_TYPE],
            ['retry-after', '60'],
          ]),
        );
        return applySecurityHeaders(
          new Response(JSON.stringify({ error: 'Too many requests. Try again in a minute.' }), { status: 429, headers }),
          { cacheControl: 'no-store' },
        );
      }
    }

    if (request.method === 'OPTIONS') {
      const headers = applyCorsHeaders(new Headers([['cache-control', cacheControl]]));
      return applySecurityHeaders(new Response(null, { status: 204, headers }), { cacheControl });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const headers = applyCorsHeaders(new Headers([['allow', 'GET, HEAD, OPTIONS']]));
      return applySecurityHeaders(new Response(null, { status: 405, headers }), { cacheControl: 'no-store' });
    }

    const headers = applyCorsHeaders(
      new Headers([
        ['content-type', AGENT_CARD_MEDIA_TYPE],
        ['cache-control', cacheControl],
        ['etag', etag],
      ]),
    );

    if (etagMatches(request.headers.get('if-none-match'), etag)) {
      return applySecurityHeaders(new Response(null, { status: 304, headers }), { cacheControl });
    }

    return applySecurityHeaders(
      new Response(request.method === 'HEAD' ? null : body, { status: 200, headers }),
      { cacheControl },
    );
  };
}

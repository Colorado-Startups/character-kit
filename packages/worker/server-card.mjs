// SPDX-License-Identifier: Apache-2.0
// Thin facade over @colorado-startups/cloudflare-free-tier-guard/edge adding
// standardized embed, quest-hook, and PQ-6 federation capability metadata for SEP-2127 Server Cards.

import {
  applySecurityHeaders,
  assertSafeHttpsUrl,
  buildServerCard as cfgBuildServerCard,
  createServerCardHandler as cfgCreateServerCardHandler,
  etagMatches,
  makeServerCardEtag,
  SERVER_CARD_CACHE_CONTROL,
  SERVER_CARD_CORS_HEADERS,
  SERVER_CARD_MEDIA_TYPE,
  SERVER_CARD_SCHEMA,
  stripTrailingSlashes,
} from '@colorado-startups/cloudflare-free-tier-guard/edge';
import {
  normalizeCardFederation,
  normalizeEmbedContract,
  normalizeQuestHooks,
} from './federation.mjs';

export {
  etagMatches,
  makeServerCardEtag,
  SERVER_CARD_CACHE_CONTROL,
  SERVER_CARD_CORS_HEADERS,
  SERVER_CARD_MEDIA_TYPE,
  SERVER_CARD_SCHEMA,
};

function hasServerCardExtensions(input) {
  return Boolean(
    input
    && typeof input === 'object'
    && !Array.isArray(input)
    && (
      input.embed !== undefined
      || input.questHooks !== undefined
      || input.federation !== undefined
      || input.agentCardUrl !== undefined
    ),
  );
}

function applyCors(headers) {
  for (const [key, value] of SERVER_CARD_CORS_HEADERS) {
    headers.set(key, value);
  }
  return headers;
}

/**
 * Builds an immutable SEP-2127 MCP Server Card, delegating base validation to
 * `@colorado-startups/cloudflare-free-tier-guard/edge` and optionally attaching
 * standardized `embed`, `questHooks`, `federation`, and `agentCardUrl` metadata.
 */
export function buildServerCard(input) {
  const base = cfgBuildServerCard(input);
  if (!hasServerCardExtensions(input)) {
    return base;
  }

  const agentCardUrl = input.agentCardUrl !== undefined
    ? assertSafeHttpsUrl(input.agentCardUrl, 'serverCard.agentCardUrl')
    : undefined;
  const embed = input.embed !== undefined
    ? normalizeEmbedContract(input.embed, 'serverCard.embed')
    : undefined;
  const questHooks = input.questHooks !== undefined
    ? normalizeQuestHooks(input.questHooks, 'serverCard.questHooks')
    : undefined;
  const federation = input.federation !== undefined
    ? normalizeCardFederation(input.federation, 'serverCard.federation')
    : undefined;

  return Object.freeze({
    ...base,
    ...(agentCardUrl !== undefined ? { agentCardUrl } : {}),
    capabilities: Object.freeze({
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
 * Creates a Worker handler serving SEP-2127 `/mcp/server-card` and
 * `/mcp/<target>/server-card` with ETag, CORS, and security headers via
 * `@colorado-startups/cloudflare-free-tier-guard/edge`.
 */
export function createServerCardHandler(cardsByTarget, opts = {}) {
  if (!cardsByTarget || typeof cardsByTarget !== 'object' || Array.isArray(cardsByTarget)) {
    throw new TypeError('createServerCardHandler requires a card map object');
  }
  const hasAnyExtension = Object.values(cardsByTarget).some((card) => hasServerCardExtensions(card));
  if (!hasAnyExtension) {
    return cfgCreateServerCardHandler(cardsByTarget, opts);
  }

  const rawBase = stripTrailingSlashes(String(opts.basePath || '/mcp').trim() || '/mcp') || '/mcp';
  const basePath = rawBase.startsWith('/') ? rawBase : `/${rawBase}`;
  const defaultTarget = typeof opts.defaultTarget === 'string' ? opts.defaultTarget : 'default';
  const cacheControl =
    typeof opts.cacheControl === 'string' && opts.cacheControl.trim()
      ? opts.cacheControl.trim()
      : SERVER_CARD_CACHE_CONTROL;

  const serialized = new Map();
  for (const [target, card] of Object.entries(cardsByTarget)) {
    if (!target || target.includes('/')) {
      throw new TypeError(`Invalid server card target key: ${target}`);
    }
    const normalizedCard = buildServerCard(card);
    const body = `${JSON.stringify(normalizedCard, null, 2)}\n`;
    serialized.set(target, {
      body,
      etag: makeServerCardEtag(body),
      path: target === defaultTarget ? `${basePath}/server-card` : `${basePath}/${target}/server-card`,
    });
  }

  return async function handleServerCardRequest(request, runtimeCtx = {}) {
    const url = new URL(request.url);
    const cleanPath = stripTrailingSlashes(url.pathname);
    if (cleanPath !== `${basePath}/server-card` && !cleanPath.startsWith(`${basePath}/`)) {
      return null;
    }

    let target = null;
    let isServerCardRoute = false;
    if (cleanPath === `${basePath}/server-card`) {
      isServerCardRoute = true;
      target = serialized.has(defaultTarget) ? defaultTarget : null;
    } else {
      const rest = cleanPath.slice(basePath.length + 1);
      const parts = rest.split('/');
      if (!parts.includes('server-card')) {
        return null;
      }
      isServerCardRoute = true;
      if (parts.length === 2 && parts[1] === 'server-card' && serialized.has(parts[0])) {
        target = parts[0];
      }
    }

    if (!isServerCardRoute) {
      return null;
    }

    if (!target) {
      const headers = applyCors(
        new Headers([
          ['content-type', 'application/json; charset=utf-8'],
          ['cache-control', 'no-store'],
        ]),
      );
      return applySecurityHeaders(
        new Response(JSON.stringify({ error: 'Unknown MCP server card' }), { status: 404, headers }),
        { cacheControl: 'no-store' },
      );
    }

    const entry = serialized.get(target);
    if (typeof opts.checkRateLimit === 'function') {
      const limited = await opts.checkRateLimit(request, { target, path: entry.path, runtimeCtx });
      if (limited) {
        const headers = applyCors(
          new Headers([
            ['content-type', 'application/json; charset=utf-8'],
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
      const headers = applyCors(new Headers([['cache-control', cacheControl]]));
      return applySecurityHeaders(new Response(null, { status: 204, headers }), { cacheControl });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const headers = applyCors(new Headers([['allow', 'GET, HEAD, OPTIONS']]));
      return applySecurityHeaders(new Response(null, { status: 405, headers }), { cacheControl: 'no-store' });
    }

    const headers = applyCors(
      new Headers([
        ['content-type', SERVER_CARD_MEDIA_TYPE],
        ['cache-control', cacheControl],
        ['etag', entry.etag],
      ]),
    );

    if (etagMatches(request.headers.get('if-none-match'), entry.etag)) {
      return applySecurityHeaders(new Response(null, { status: 304, headers }), { cacheControl });
    }

    return applySecurityHeaders(
      new Response(request.method === 'HEAD' ? null : entry.body, { status: 200, headers }),
      { cacheControl },
    );
  };
}

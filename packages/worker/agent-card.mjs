// SPDX-License-Identifier: Apache-2.0
// A2A-compatible Agent Card builder and Worker handler (/.well-known/agent.json).

import { isBlockedPrcHost } from '../../registry/index.mjs';
import { applySecurityHeaders } from './headers.mjs';
import {
  etagMatches,
  makeServerCardEtag,
  SERVER_CARD_CACHE_CONTROL,
  SERVER_CARD_CORS_HEADERS,
} from './server-card.mjs';

export const AGENT_CARD_PATH = '/.well-known/agent.json';
export const AGENT_CARD_MEDIA_TYPE = 'application/json; charset=utf-8';

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const UNSAFE_URL_CHARS = new Set(['`', '$', '\\', ';', '|', '<', '>', '{', '}', '"', "'", ' ']);

function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function requireSafeText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) {
      throw new TypeError(`${label} cannot contain control characters`);
    }
  }
  return value.trim();
}

function assertSafeHttpsUrl(rawUrl, label) {
  const clean = requireSafeText(rawUrl, label);
  if (!clean.toLowerCase().startsWith('https://')) {
    throw new TypeError(`${label} must use https://`);
  }
  for (let i = 0; i < clean.length; i += 1) {
    if (clean.charCodeAt(i) <= 32 || UNSAFE_URL_CHARS.has(clean[i])) {
      throw new TypeError(`${label} contains unsafe characters`);
    }
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new TypeError(`${label} is not a valid URL`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
    throw new TypeError(`${label} must be a valid https:// URL without credentials`);
  }
  if (isBlockedPrcHost(parsed.hostname)) {
    throw new TypeError(`${label} cannot target blocked PRC hosts: ${parsed.hostname}`);
  }
  return parsed.toString();
}

function normalizeSkill(skill, idx) {
  if (!skill || typeof skill !== 'object' || Array.isArray(skill)) {
    throw new TypeError(`agentCard.skills[${idx}] must be an object`);
  }
  return Object.freeze({
    id: requireSafeText(skill.id, `agentCard.skills[${idx}].id`),
    name: requireSafeText(skill.name, `agentCard.skills[${idx}].name`),
    description: requireSafeText(skill.description, `agentCard.skills[${idx}].description`),
    tags: Array.isArray(skill.tags)
      ? Object.freeze(skill.tags.map((t, tIdx) => requireSafeText(t, `agentCard.skills[${idx}].tags[${tIdx}]`)))
      : Object.freeze([]),
  });
}

/**
 * Builds an immutable A2A-compatible Agent Card manifest for a character teammate.
 */
export function buildAgentCard(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('buildAgentCard expects an options object');
  }
  const slug = requireSafeText(input.slug, 'agentCard.slug').toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new TypeError(`Invalid agentCard.slug: ${slug}`);
  }
  const name = requireSafeText(input.name, 'agentCard.name');
  const role = requireSafeText(input.role, 'agentCard.role');
  const description = requireSafeText(input.description, 'agentCard.description');
  const version = requireSafeText(input.version || '1.0.0', 'agentCard.version');
  const mcpUrl = assertSafeHttpsUrl(input.mcpUrl, 'agentCard.mcpUrl');
  const avatarUrl = input.avatarUrl ? assertSafeHttpsUrl(input.avatarUrl, 'agentCard.avatarUrl') : null;
  const skills = Array.isArray(input.skills) ? input.skills.map(normalizeSkill) : [];
  const handoffTargets = Array.isArray(input.handoffTargets)
    ? input.handoffTargets.map((target, idx) => {
        const clean = requireSafeText(target, `agentCard.handoffTargets[${idx}]`).toLowerCase();
        if (!SLUG_RE.test(clean)) {
          throw new TypeError(`Invalid handoff target slug: ${clean}`);
        }
        return clean;
      })
    : [];

  let schemes = ['oauth2'];
  if (input.authSchemes !== undefined) {
    if (!Array.isArray(input.authSchemes) || input.authSchemes.length === 0) {
      throw new TypeError('agentCard.authSchemes must be a non-empty array when provided');
    }
    schemes = input.authSchemes.map((s, idx) => requireSafeText(s, `agentCard.authSchemes[${idx}]`));
  }

  return Object.freeze({
    schemaVersion: 'a2a/1.0',
    slug,
    name,
    role,
    description,
    version,
    url: mcpUrl,
    ...(avatarUrl ? { avatarUrl } : {}),
    capabilities: Object.freeze({
      streaming: false,
      mcpApps: Boolean(input.mcpApps),
      humanApprovalGate: true,
    }),
    authentication: Object.freeze({
      schemes: Object.freeze(schemes),
    }),
    skills: Object.freeze(skills),
    handoffTargets: Object.freeze(handoffTargets),
  });
}

function applyCorsHeaders(headers) {
  for (const [key, value] of SERVER_CARD_CORS_HEADERS) {
    headers.set(key, value);
  }
  return headers;
}

/**
 * Creates a Worker handler serving `/.well-known/agent.json` with ETag, CORS, and security headers.
 */
export function createAgentCardHandler(cardInput, opts = {}) {
  const card = buildAgentCard(cardInput);
  const path = stripTrailingSlashes(String(opts.path || AGENT_CARD_PATH).trim() || AGENT_CARD_PATH) || AGENT_CARD_PATH;
  const cacheControl = typeof opts.cacheControl === 'string' && opts.cacheControl.trim()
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
        const headers = applyCorsHeaders(new Headers([
          ['content-type', AGENT_CARD_MEDIA_TYPE],
          ['retry-after', '60'],
        ]));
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

    const headers = applyCorsHeaders(new Headers([
      ['content-type', AGENT_CARD_MEDIA_TYPE],
      ['cache-control', cacheControl],
      ['etag', etag],
    ]));

    if (etagMatches(request.headers.get('if-none-match'), etag)) {
      return applySecurityHeaders(new Response(null, { status: 304, headers }), { cacheControl });
    }

    return applySecurityHeaders(
      new Response(request.method === 'HEAD' ? null : body, { status: 200, headers }),
      { cacheControl },
    );
  };
}

// SPDX-License-Identifier: Apache-2.0
// A2A v1.0 Agent Card builder and Worker handler (/.well-known/agent-card.json).

import { isBlockedPrcHost } from '../../registry/index.mjs';
import { applySecurityHeaders } from './headers.mjs';
import {
  etagMatches,
  makeServerCardEtag,
  SERVER_CARD_CACHE_CONTROL,
  SERVER_CARD_CORS_HEADERS,
} from './server-card.mjs';

export const AGENT_CARD_PATH = '/.well-known/agent-card.json';
export const AGENT_CARD_MEDIA_TYPE = 'application/json; charset=utf-8';

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_BINDINGS = new Set(['HTTP+JSON', 'JSONRPC', 'GRPC']);
const UNSAFE_URL_CHARS = new Set(['`', '$', '\\', ';', '|', '<', '>', '{', '}', '"', "'", ' ']);

function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

export function hasControlOrLoneSurrogate(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function requireSafeText(value, label) {
  if (typeof value !== 'string' || !value.trim() || hasControlOrLoneSurrogate(value)) {
    throw new TypeError(`${label} must be a non-empty string without control characters or unpaired surrogates`);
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

function normalizeInterfaces(input, fallbackUrl) {
  if (input.supportedInterfaces === undefined) {
    const binding = VALID_BINDINGS.has(input.protocolBinding) ? input.protocolBinding : 'HTTP+JSON';
    return Object.freeze([
      Object.freeze({
        url: fallbackUrl,
        protocolBinding: binding,
        protocolVersion: '1.0',
      }),
    ]);
  }
  if (!Array.isArray(input.supportedInterfaces) || input.supportedInterfaces.length === 0) {
    throw new TypeError('agentCard.supportedInterfaces must be a non-empty array when provided');
  }
  return Object.freeze(
    input.supportedInterfaces.map((iface, idx) => {
      if (!iface || typeof iface !== 'object' || Array.isArray(iface)) {
        throw new TypeError(`agentCard.supportedInterfaces[${idx}] must be an object`);
      }
      const url = assertSafeHttpsUrl(iface.url, `agentCard.supportedInterfaces[${idx}].url`);
      const binding = requireSafeText(
        iface.protocolBinding || 'HTTP+JSON',
        `agentCard.supportedInterfaces[${idx}].protocolBinding`,
      );
      if (!VALID_BINDINGS.has(binding)) {
        throw new TypeError(`Unsupported A2A protocolBinding: ${binding}`);
      }
      const protocolVersion = requireSafeText(
        iface.protocolVersion || '1.0',
        `agentCard.supportedInterfaces[${idx}].protocolVersion`,
      );
      return Object.freeze({ url, protocolBinding: binding, protocolVersion });
    }),
  );
}

const FORBIDDEN_SCHEME_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function buildSecuritySchemes(schemes) {
  const out = Object.create(null);
  for (const scheme of schemes) {
    if (FORBIDDEN_SCHEME_KEYS.has(scheme)) {
      throw new TypeError(`Invalid auth scheme name: ${scheme}`);
    }
    if (scheme === 'oauth2') {
      out.oauth2 = Object.freeze({
        type: 'oauth2',
        description: 'OAuth 2.1 Authorization Code with PKCE and Dynamic Client Registration',
      });
    } else if (scheme === 'bearer') {
      out.bearer = Object.freeze({
        type: 'http',
        scheme: 'bearer',
      });
    } else {
      out[scheme] = Object.freeze({ type: scheme });
    }
  }
  return Object.freeze(out);
}

/**
 * Builds an immutable A2A v1.0 compliant Agent Card manifest for a character teammate.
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
  const endpointRaw = input.a2aUrl || input.url || input.mcpUrl;
  const endpointUrl = assertSafeHttpsUrl(endpointRaw, 'agentCard.a2aUrl');
  const mcpUrl = input.mcpUrl ? assertSafeHttpsUrl(input.mcpUrl, 'agentCard.mcpUrl') : endpointUrl;
  const avatarUrl = input.avatarUrl ? assertSafeHttpsUrl(input.avatarUrl, 'agentCard.avatarUrl') : null;
  const supportedInterfaces = normalizeInterfaces(input, endpointUrl);
  const skills = Array.isArray(input.skills) ? input.skills.map(normalizeSkill) : [];
  const defaultInputModes = Array.isArray(input.defaultInputModes) && input.defaultInputModes.length > 0
    ? Object.freeze(input.defaultInputModes.map((m, idx) => requireSafeText(m, `agentCard.defaultInputModes[${idx}]`)))
    : Object.freeze(['text/plain', 'application/json']);
  const defaultOutputModes = Array.isArray(input.defaultOutputModes) && input.defaultOutputModes.length > 0
    ? Object.freeze(input.defaultOutputModes.map((m, idx) => requireSafeText(m, `agentCard.defaultOutputModes[${idx}]`)))
    : Object.freeze(['text/plain', 'application/json']);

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
    supportedInterfaces,
    url: supportedInterfaces[0].url,
    mcpUrl,
    ...(avatarUrl ? { iconUrl: avatarUrl, avatarUrl } : {}),
    capabilities: Object.freeze({
      streaming: false,
      pushNotifications: false,
      extendedAgentCard: false,
      mcpApps: Boolean(input.mcpApps),
      humanApprovalGate: true,
    }),
    defaultInputModes,
    defaultOutputModes,
    securitySchemes: buildSecuritySchemes(schemes),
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
 * Creates a Worker handler serving `/.well-known/agent-card.json` with ETag, CORS, and security headers.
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

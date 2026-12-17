// SPDX-License-Identifier: Apache-2.0
const PRC_EXCLUDED_TOKENS = new Set([
  'deepseek',
  'qwen',
  'kimi',
  'moonshot',
  'zhipu',
  'zhipuai',
  'bigmodel',
  'glm',
  'minimax',
  'minimaxi',
  'ernie',
  'doubao',
  'trae',
  'baidu',
  'alibaba',
  'aliyun',
  'alibabacloud',
  'aliyuncs',
  'tencent',
  'bytedance',
  'volces',
  'baichuan',
  'sensetime',
  'lingyiwanwu',
  'cherrystudio',
  'cherryhq',
]);

const UNSAFE_URL_CHARS = new Set(['`', '$', '\\', ';', '|', '<', '>', '{', '}', '"', "'", ' ']);

import { applySecurityHeaders } from './headers.mjs';

export const SERVER_CARD_SCHEMA = 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';
export const SERVER_CARD_MEDIA_TYPE = 'application/mcp-server-card+json; charset=utf-8';
export const SERVER_CARD_CACHE_CONTROL = 'public, max-age=3600';

export const SERVER_CARD_CORS_HEADERS = Object.freeze([
  Object.freeze(['access-control-allow-origin', '*']),
  Object.freeze(['access-control-allow-methods', 'GET, HEAD, OPTIONS']),
  Object.freeze(['access-control-allow-headers', 'Accept, Content-Type, If-None-Match']),
  Object.freeze(['access-control-expose-headers', 'ETag']),
]);

const PRC_BLOCKED_DOMAINS = [
  'deepseek.com',
  'moonshot.ai',
  'moonshot.cn',
  'zhipuai.cn',
  'bigmodel.cn',
  'baichuan-ai.com',
  'minimax.chat',
  'minimaxi.com',
  '01.ai',
  'aliyun.com',
  'alibabacloud.com',
  'aliyuncs.com',
  'volces.com',
  'bytedance.com',
  'baidu.com',
  'tencent.com',
  'sensetime.com',
  'lingyiwanwu.com',
  'cherry-ai.com',
  'cherryhq.com',
  'cherry-studio.com',
];

function stripTrailingDots(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 46) {
    end -= 1;
  }
  return value.slice(0, end);
}

function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function hasControlOrLoneSurrogate(text) {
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
  if (typeof value !== 'string') {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  const clean = value.trim();
  if (!clean || hasControlOrLoneSurrogate(clean)) {
    throw new TypeError(`${label} must be a non-empty string without control characters`);
  }
  return clean;
}

function assertSafeRemoteUrl(rawUrl, label = 'remoteUrl') {
  const clean = requireSafeText(rawUrl, label);
  if (clean.slice(0, 8).toLowerCase() !== 'https://') {
    throw new TypeError(`${label} must start with https://`);
  }
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (clean.charCodeAt(i) <= 32 || UNSAFE_URL_CHARS.has(ch)) {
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
    throw new TypeError(`${label} must be a valid https:// URL without embedded credentials`);
  }
  const host = stripTrailingDots(parsed.hostname.toLowerCase());
  const hasPrcLabel = host.split('.').some((label) => (
    label.split('-').some((part) => PRC_EXCLUDED_TOKENS.has(part))
  ));
  if (host === 'cn' || host.endsWith('.cn') || hasPrcLabel || PRC_BLOCKED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) {
    throw new TypeError(`${label} cannot target blocked PRC hosts: ${host}`);
  }
  return parsed.toString();
}

function fnv1aHex(input, seed) {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function makeServerCardEtag(body) {
  if (body === undefined || body === null) {
    throw new TypeError('makeServerCardEtag expects a non-null string or JSON value');
  }
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  if (typeof text !== 'string') {
    throw new TypeError('makeServerCardEtag value is not serializable');
  }
  return `"sc-${fnv1aHex(text, 0x811c9dc5)}${fnv1aHex(text, 0x9e3779b1)}"`;
}

function stripWeakTagPrefix(tag) {
  const clean = tag.trim();
  if (clean.length >= 2 && (clean[0] === 'W' || clean[0] === 'w') && clean[1] === '/') {
    return clean.slice(2);
  }
  return clean;
}

export function etagMatches(ifNoneMatch, etag) {
  if (typeof ifNoneMatch !== 'string' || !ifNoneMatch.trim()) {
    return false;
  }
  const target = stripWeakTagPrefix(String(etag || ''));
  if (!target) {
    return false;
  }
  return ifNoneMatch
    .split(',')
    .some((part) => {
      const trimmed = part.trim();
      return trimmed === '*' || stripWeakTagPrefix(trimmed) === target;
    });
}

const OWNER_SLUG_RE = /^[A-Za-z0-9.-]{1,100}\/[A-Za-z0-9._-]{1,100}$/;

export function buildServerCard(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('buildServerCard expects an options object');
  }
  const name = requireSafeText(input.name, 'serverCard.name');
  if (!OWNER_SLUG_RE.test(name)) {
    throw new TypeError('serverCard.name must match owner/slug (alphanumeric, dot, underscore, hyphen)');
  }
  const title = requireSafeText(input.title, 'serverCard.title');
  const description = requireSafeText(input.description, 'serverCard.description');
  const version = requireSafeText(input.version, 'serverCard.version');

  let normalizedRemotes;
  if (Array.isArray(input.remotes)) {
    if (input.remotes.length === 0) {
      throw new TypeError('serverCard.remotes must be a non-empty array');
    }
    normalizedRemotes = input.remotes.map((remote, idx) => {
      if (!remote || typeof remote !== 'object' || Array.isArray(remote)) {
        throw new TypeError(`serverCard.remotes[${idx}] must be an object`);
      }
      if (remote.type !== 'streamable-http') {
        throw new TypeError(`serverCard.remotes[${idx}].type must be streamable-http`);
      }
      const url = assertSafeRemoteUrl(remote.url, `serverCard.remotes[${idx}].url`);
      return Object.freeze({ type: 'streamable-http', url });
    });
  } else {
    const remoteUrl = assertSafeRemoteUrl(input.remoteUrl, 'serverCard.remoteUrl');
    normalizedRemotes = [Object.freeze({ type: 'streamable-http', url: remoteUrl })];
  }

  return Object.freeze({
    $schema: SERVER_CARD_SCHEMA,
    name,
    title,
    description,
    version,
    remotes: Object.freeze(normalizedRemotes),
  });
}

function applyCors(headers, extra) {
  for (const [key, value] of SERVER_CARD_CORS_HEADERS) {
    headers.set(key, value);
  }
  if (extra) {
    for (const [key, value] of extra) {
      headers.set(key, value);
    }
  }
  return headers;
}

export function createServerCardHandler(cardsByTarget, opts = {}) {
  if (!cardsByTarget || typeof cardsByTarget !== 'object' || Array.isArray(cardsByTarget)) {
    throw new TypeError('createServerCardHandler requires a card map object');
  }
  const rawBase = stripTrailingSlashes(String(opts.basePath || '/mcp').trim() || '/mcp') || '/mcp';
  const basePath = rawBase.startsWith('/') ? rawBase : `/${rawBase}`;
  const defaultTarget = typeof opts.defaultTarget === 'string' ? opts.defaultTarget : 'default';
  const cacheControl = typeof opts.cacheControl === 'string' && opts.cacheControl.trim()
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
      const headers = applyCors(new Headers([['content-type', 'application/json; charset=utf-8'], ['cache-control', 'no-store']]));
      return applySecurityHeaders(
        new Response(JSON.stringify({ error: 'Unknown MCP server card' }), { status: 404, headers }),
        { cacheControl: 'no-store' },
      );
    }

    const entry = serialized.get(target);
    if (typeof opts.checkRateLimit === 'function') {
      const limited = await opts.checkRateLimit(request, { target, path: entry.path, runtimeCtx });
      if (limited) {
        const headers = applyCors(new Headers([
          ['content-type', 'application/json; charset=utf-8'],
          ['retry-after', '60'],
        ]));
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

    const headers = applyCors(new Headers([
      ['content-type', SERVER_CARD_MEDIA_TYPE],
      ['cache-control', cacheControl],
      ['etag', entry.etag],
    ]));

    if (etagMatches(request.headers.get('if-none-match'), entry.etag)) {
      return applySecurityHeaders(new Response(null, { status: 304, headers }), { cacheControl });
    }

    return applySecurityHeaders(
      new Response(request.method === 'HEAD' ? null : entry.body, { status: 200, headers }),
      { cacheControl },
    );
  };
}

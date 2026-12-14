// SPDX-License-Identifier: Apache-2.0
// Unified Streamable HTTP /mcp handler for Cloudflare Workers & Node web servers.

import { createAuthGate } from './auth.mjs';
import { checkOriginAndCsrf, createRateLimiter, DEFAULT_MAX_BODY_BYTES, readBoundedBody } from './gates.mjs';
import { applySecurityHeaders, jsonResponse, rpcError, rpcOk } from './headers.mjs';

export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_INTERNAL_ERROR = -32603;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateTools(tools) {
  if (!Array.isArray(tools)) {
    throw new TypeError('config.tools must be an array');
  }
  const map = new Map();
  const listed = [];
  for (const tool of tools) {
    if (!tool || typeof tool.name !== 'string' || !tool.name.trim()) {
      throw new TypeError('Every MCP tool must have a non-empty string name');
    }
    if (map.has(tool.name)) {
      throw new TypeError(`Duplicate MCP tool name: ${tool.name}`);
    }
    if (typeof tool.description !== 'string' || !tool.description.trim()) {
      throw new TypeError(`Tool "${tool.name}" must have a non-empty description`);
    }
    if (!isPlainObject(tool.inputSchema)) {
      throw new TypeError(`Tool "${tool.name}" must define an object inputSchema`);
    }
    if (!isPlainObject(tool.annotations) || typeof tool.annotations.title !== 'string' || !tool.annotations.title.trim()) {
      throw new TypeError(`Tool "${tool.name}" must define non-empty annotations.title`);
    }
    if (typeof tool.handler !== 'function') {
      throw new TypeError(`Tool "${tool.name}" must define a handler function`);
    }
    const spec = {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: { ...tool.annotations },
    };
    listed.push(spec);
    map.set(tool.name, { spec, handler: tool.handler });
  }
  return { map, listed };
}

function normalizeCorsOrigin(request, allowlist) {
  const reqOrigin = request.headers.get('origin');
  if (!reqOrigin) return null;
  if (typeof allowlist === 'function') {
    return allowlist(reqOrigin, request) ? reqOrigin : null;
  }
  if (Array.isArray(allowlist) && allowlist.includes(reqOrigin)) {
    return reqOrigin;
  }
  return null;
}

function normalizeToolResult(result) {
  if (isPlainObject(result) && Array.isArray(result.content)) {
    return result;
  }
  const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  return {
    content: [{ type: 'text', text }],
    ...(isPlainObject(result) ? { structuredContent: result } : {}),
  };
}

export function createMcpWorkerHandler(config) {
  if (!isPlainObject(config) || !isPlainObject(config.server)) {
    throw new TypeError('createMcpWorkerHandler requires config.server metadata');
  }
  const serverName = String(config.server.name || '').trim();
  const serverVersion = String(config.server.version || '').trim();
  if (!serverName || !serverVersion) {
    throw new TypeError('config.server requires non-empty name and version');
  }

  const mcpPath = config.mcpPath
    ? (config.mcpPath.startsWith('/') ? config.mcpPath : `/${config.mcpPath}`)
    : '/mcp';
  const maxBodyBytes = config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const securityOpts = {
    ...(typeof config.csp === 'string' ? { csp: config.csp } : {}),
  };

  const { map: toolMap, listed: toolList } = validateTools(config.tools || []);
  const resources = Array.isArray(config.resources) ? config.resources : [];
  const prompts = Array.isArray(config.prompts) ? config.prompts : [];
  const authGate = createAuthGate(config.auth || { mode: 'none' });
  const limiter = config.rateLimit === false
    ? null
    : createRateLimiter(config.rateLimit || { maxRequests: 120, windowMs: 60_000, maxKeys: 2048 });

  function rateLimitKey(request) {
    if (typeof config.rateLimitKey === 'function') return config.rateLimitKey(request);
    return (
      request.headers.get('cf-connecting-ip')
      || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || 'anonymous'
    );
  }

  return async function handleMcpRequest(request, runtimeCtx = {}) {
    const url = new URL(request.url);
    const origin = url.origin;
    const method = String(request.method || 'GET').toUpperCase();
    const corsOrigin = normalizeCorsOrigin(request, config.corsOrigins);
    const respSecurity = { ...securityOpts, ...(corsOrigin ? { corsOrigin } : {}) };

    if (url.pathname === '/.well-known/oauth-protected-resource'
      || url.pathname === `/.well-known/oauth-protected-resource${mcpPath}`) {
      if (method !== 'GET' && method !== 'HEAD') {
        return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' }, respSecurity);
      }
      const prm = authGate.protectedResourceMetadata(origin, mcpPath);
      if (!prm) {
        return jsonResponse({ error: 'oauth_not_configured' }, 404, {}, respSecurity);
      }
      if (method === 'HEAD') {
        return applySecurityHeaders(new Response(null, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } }), respSecurity);
      }
      return jsonResponse(prm, 200, {}, respSecurity);
    }

    if (url.pathname === '/.well-known/oauth-authorization-server') {
      if (method !== 'GET' && method !== 'HEAD') {
        return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' }, respSecurity);
      }
      const asMeta = authGate.authorizationServerMetadata(origin);
      if (!asMeta) {
        return jsonResponse({ error: 'oauth_not_configured' }, 404, {}, respSecurity);
      }
      if (method === 'HEAD') {
        return applySecurityHeaders(new Response(null, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } }), respSecurity);
      }
      return jsonResponse(asMeta, 200, {}, respSecurity);
    }

    if (url.pathname !== mcpPath) {
      if (typeof config.fallback === 'function') {
        const res = await config.fallback(request, runtimeCtx);
        return res ? applySecurityHeaders(res, respSecurity) : jsonResponse({ error: 'not_found' }, 404, {}, respSecurity);
      }
      return jsonResponse({ error: 'not_found' }, 404, {}, respSecurity);
    }

    if (method === 'OPTIONS') {
      if (!corsOrigin) {
        return jsonResponse({ error: 'origin_not_allowed' }, 403, {}, securityOpts);
      }
      return applySecurityHeaders(
        new Response(null, {
          status: 204,
          headers: {
            'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
            'access-control-allow-headers': 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
            'access-control-max-age': '300',
          },
        }),
        respSecurity,
      );
    }

    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST' && method !== 'DELETE') {
      return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD, POST, DELETE, OPTIONS' }, respSecurity);
    }

    if (limiter && (method === 'POST' || method === 'DELETE')) {
      const rate = limiter.check(rateLimitKey(request));
      if (!rate.allowed) {
        return jsonResponse(
          { error: 'rate_limited', retry_after_seconds: rate.retryAfterSec },
          429,
          { 'retry-after': String(rate.retryAfterSec) },
          respSecurity,
        );
      }
    }

    const requireDiscoveryAuth = config.publicDiscovery !== true || authGate.mode === 'bearer';
    if (method === 'POST' || method === 'DELETE' || requireDiscoveryAuth) {
      const auth = await authGate.authenticate(request, url);
      if (!auth.ok) {
        return jsonResponse({ error: auth.error }, auth.status, auth.headers || {}, respSecurity);
      }
      runtimeCtx = { ...runtimeCtx, auth };
    } else {
      runtimeCtx = { ...runtimeCtx, auth: { ok: true, via: 'public_discovery', principal: null } };
    }

    // Browser cookie sessions calling mutating /mcp (POST/DELETE) must satisfy Origin/Sec-Fetch-Site/CSRF checks.
    if (runtimeCtx.auth?.via === 'session') {
      const csrfCheck = await checkOriginAndCsrf(request, origin, config.csrf || {});
      if (!csrfCheck.ok) {
        return jsonResponse({ error: csrfCheck.error }, csrfCheck.status, {}, respSecurity);
      }
    }

    if (method === 'DELETE') {
      return applySecurityHeaders(new Response(null, { status: 204 }), respSecurity);
    }

    if (method === 'GET' || method === 'HEAD') {
      const prm = authGate.protectedResourceMetadata(origin, mcpPath);
      const card = {
        service: serverName,
        version: serverVersion,
        mcp_protocol_version: SUPPORTED_PROTOCOL_VERSIONS[0],
        mcp_endpoint: `${origin}${mcpPath}`,
        auth_mode: authGate.mode,
        tools: toolList.map((t) => ({ name: t.name, title: t.annotations.title, description: t.description })),
        ...(prm ? { oauth_protected_resource: `${origin}/.well-known/oauth-protected-resource` } : {}),
        ...(typeof config.cardExtras === 'function' ? config.cardExtras(origin, runtimeCtx) : (config.cardExtras || {})),
      };
      if (method === 'HEAD') {
        return applySecurityHeaders(new Response(null, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } }), respSecurity);
      }
      return jsonResponse(card, 200, {}, respSecurity);
    }

    const bodyRead = await readBoundedBody(request, maxBodyBytes);
    if (!bodyRead.ok) {
      return jsonResponse({ error: bodyRead.error }, bodyRead.status, {}, respSecurity);
    }

    let rpc;
    try {
      rpc = JSON.parse(bodyRead.text);
    } catch {
      return rpcError(null, JSONRPC_PARSE_ERROR, 'Parse error', 400, {}, respSecurity);
    }

    if (!isPlainObject(rpc) || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string' || !rpc.method) {
      return rpcError(isPlainObject(rpc) ? rpc.id : null, JSONRPC_INVALID_REQUEST, 'Invalid Request', 400, {}, respSecurity);
    }

    const id = Object.hasOwn(rpc, 'id') ? rpc.id : undefined;
    const isNotification = id === undefined;

    if (rpc.method === 'notifications/initialized' || isNotification) {
      return applySecurityHeaders(new Response(null, { status: 202 }), respSecurity);
    }

    switch (rpc.method) {
      case 'initialize': {
        const params = isPlainObject(rpc.params) ? rpc.params : {};
        const reqVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(reqVersion)
          ? reqVersion
          : SUPPORTED_PROTOCOL_VERSIONS[0];
        return rpcOk(
          id,
          {
            protocolVersion: negotiated,
            capabilities: {
              tools: { listChanged: false },
              ...(resources.length > 0 ? { resources: { listChanged: false } } : {}),
              ...(prompts.length > 0 ? { prompts: { listChanged: false } } : {}),
            },
            serverInfo: {
              name: serverName,
              version: serverVersion,
            },
            ...(config.instructions ? { instructions: String(config.instructions) } : {}),
          },
          { 'mcp-protocol-version': negotiated },
          respSecurity,
        );
      }
      case 'ping':
        return rpcOk(id, {}, {}, respSecurity);
      case 'tools/list':
        return rpcOk(id, { tools: toolList }, {}, respSecurity);
      case 'tools/call': {
        const params = isPlainObject(rpc.params) ? rpc.params : {};
        const name = typeof params.name === 'string' ? params.name : '';
        const entry = toolMap.get(name);
        if (!entry) {
          return rpcError(id, JSONRPC_INVALID_PARAMS, `Unknown tool: ${name}`, 200, {}, respSecurity);
        }
        const args = params.arguments === undefined ? {} : params.arguments;
        if (!isPlainObject(args)) {
          return rpcError(id, JSONRPC_INVALID_PARAMS, 'Tool arguments must be an object', 200, {}, respSecurity);
        }
        try {
          const raw = await entry.handler(args, { ...runtimeCtx, request, url, tool: entry.spec });
          return rpcOk(id, normalizeToolResult(raw), {}, respSecurity);
        } catch (err) {
          if (err && err.rpcCode !== undefined) {
            return rpcError(id, Number(err.rpcCode) || JSONRPC_INTERNAL_ERROR, err.message || 'Tool failed', 200, {}, respSecurity);
          }
          const message = err instanceof Error ? err.message : String(err);
          return rpcOk(
            id,
            { content: [{ type: 'text', text: message }], isError: true },
            {},
            respSecurity,
          );
        }
      }
      case 'resources/list':
        return rpcOk(id, { resources }, {}, respSecurity);
      case 'prompts/list':
        return rpcOk(id, { prompts }, {}, respSecurity);
      default:
        return rpcError(id, JSONRPC_METHOD_NOT_FOUND, `Method not found: ${rpc.method}`, 200, {}, respSecurity);
    }
  };
}

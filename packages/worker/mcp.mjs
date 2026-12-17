// SPDX-License-Identifier: Apache-2.0
// Unified Streamable HTTP /mcp handler for Cloudflare Workers & Node web servers.

import { createAuthGate } from './auth.mjs';
import { checkOriginAndCsrf, createRateLimiter, DEFAULT_MAX_BODY_BYTES, readBoundedBody } from './gates.mjs';
import { applySecurityHeaders, jsonResponse, rpcError, rpcOk } from './headers.mjs';

export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);

export const LATEST_PROTOCOL_VERSION = '2026-07-28';
export const DEFAULT_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
export const LEGACY_PROTOCOL_VERSION = '2025-06-18';
export const DUAL_SPEC_PROTOCOL_VERSIONS = Object.freeze([
  LATEST_PROTOCOL_VERSION,
  ...SUPPORTED_PROTOCOL_VERSIONS,
]);

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_INTERNAL_ERROR = -32603;
const MAX_BATCH_SIZE = 50;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function matchesSchemaType(value, expected) {
  switch (expected) {
    case 'null': return value === null;
    case 'boolean': return typeof value === 'boolean';
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'array': return Array.isArray(value);
    case 'object': return isPlainObject(value);
    default: return true;
  }
}

function jsonDeepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, idx) => jsonDeepEqual(item, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return keysA.length === keysB.length && keysA.every((k) => Object.hasOwn(b, k) && jsonDeepEqual(a[k], b[k]));
  }
  return false;
}

function validateAgainstSchema(schema, value, path = 'arguments') {
  if (!isPlainObject(schema)) return null;
  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowedTypes.some((t) => matchesSchemaType(value, t))) {
      return `${path} must be ${allowedTypes.join(' or ')}`;
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((v) => jsonDeepEqual(v, value))) {
    return `${path} must match one of the allowed enum values`;
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' || typeof schema.maxLength === 'number') {
      let cpLen = 0;
      for (const _cp of value) cpLen += 1;
      if (typeof schema.minLength === 'number' && cpLen < schema.minLength) {
        return `${path} length must be >= ${schema.minLength}`;
      }
      if (typeof schema.maxLength === 'number' && cpLen > schema.maxLength) {
        return `${path} length must be <= ${schema.maxLength}`;
      }
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      return `${path} must be >= ${schema.minimum}`;
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      return `${path} must be <= ${schema.maximum}`;
    }
  }
  if (Array.isArray(value) && isPlainObject(schema.items)) {
    for (let i = 0; i < value.length; i += 1) {
      const err = validateAgainstSchema(schema.items, value[i], `${path}[${i}]`);
      if (err) return err;
    }
  }
  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.hasOwn(value, reqKey) || value[reqKey] === undefined) {
          return `${path}.${reqKey} is required`;
        }
      }
    }
    const props = isPlainObject(schema.properties) ? schema.properties : null;
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!props || !Object.hasOwn(props, key)) {
          return `${path}.${key} is not allowed`;
        }
      }
    }
    if (props) {
      for (const [key, propSchema] of Object.entries(props)) {
        if (Object.hasOwn(value, key) && value[key] !== undefined) {
          const err = validateAgainstSchema(propSchema, value[key], `${path}.${key}`);
          if (err) return err;
        }
      }
    }
  }
  return null;
}

function sanitizeMetaValue(value) {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMetaValue(item));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (v !== undefined) out[k] = sanitizeMetaValue(v);
    }
    return out;
  }
  throw new TypeError('Tool _meta must contain JSON-serializable values only');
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
    let sanitizedMeta;
    if (tool._meta !== undefined) {
      if (!isPlainObject(tool._meta)) {
        throw new TypeError(`Tool "${tool.name}" _meta must be an object when provided`);
      }
      sanitizedMeta = sanitizeMetaValue(tool._meta);
    }
    const spec = {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: { ...tool.annotations },
      ...(sanitizedMeta ? { _meta: sanitizedMeta } : {}),
    };
    listed.push(spec);
    map.set(tool.name, { spec, handler: tool.handler });
  }
  return { map, listed };
}

function normalizeCorsOrigin(request, allowlist) {
  const reqOrigin = request.headers.get('origin');
  if (!reqOrigin || reqOrigin === '*' || reqOrigin === 'null') return null;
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
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new RangeError('config.maxBodyBytes must be a positive integer');
  }
  const securityOpts = {
    ...(typeof config.csp === 'string' ? { csp: config.csp } : {}),
  };

  const { map: toolMap, listed: toolList } = validateTools(config.tools || []);
  const resources = Array.isArray(config.resources) ? config.resources : [];
  const prompts = Array.isArray(config.prompts) ? config.prompts : [];
  const hasResourceRead = typeof config.readResource === 'function'
    || resources.some((r) => isPlainObject(r) && (r.text !== undefined || r.blob !== undefined));
  const hasPromptGet = typeof config.getPrompt === 'function'
    || prompts.some((p) => isPlainObject(p) && Array.isArray(p.messages));
  const resourceMap = new Map(
    resources.filter((r) => isPlainObject(r) && typeof r.uri === 'string').map((r) => [r.uri, r]),
  );
  const promptMap = new Map(
    prompts.filter((p) => isPlainObject(p) && typeof p.name === 'string').map((p) => [p.name, p]),
  );
  const authGate = createAuthGate(config.auth || { mode: 'none' });
  const limiter = config.rateLimit === false
    ? null
    : createRateLimiter(config.rateLimit || { maxRequests: 120, windowMs: 60_000, maxKeys: 2048 });

  function rateLimitKey(request) {
    if (typeof config.rateLimitKey === 'function') return config.rateLimitKey(request);
    // Trust edge-set cf-connecting-ip; ignore client-controlled x-forwarded-for unless opted in.
    const cfIp = request.headers.get('cf-connecting-ip')?.trim();
    if (cfIp) return cfIp;
    if (config.trustForwardedHeaders === true) {
      const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
      if (forwarded) return forwarded;
    }
    return 'direct';
  }

  return async function handleMcpRequest(request, runtimeCtx = {}) {
    const url = new URL(request.url);
    const origin = url.origin;
    const method = String(request.method || 'GET').toUpperCase();
    const corsOrigin = normalizeCorsOrigin(request, config.corsOrigins);
    const respSecurity = { ...securityOpts, ...(corsOrigin ? { corsOrigin } : {}) };

    try {
      return await routeRequest();
    } catch {
      return jsonResponse({ error: 'internal_error' }, 500, {}, respSecurity);
    }

    async function routeRequest() {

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

    const asMeta = authGate.authorizationServerMetadata(origin);
    let expectedAsWellKnown = '/.well-known/oauth-authorization-server';
    if (asMeta) {
      try {
        const issuerUrl = new URL(asMeta.issuer);
        let issuerPath = issuerUrl.pathname;
        while (issuerPath.endsWith('/')) issuerPath = issuerPath.slice(0, -1);
        expectedAsWellKnown = issuerPath
          ? `/.well-known/oauth-authorization-server${issuerPath}`
          : '/.well-known/oauth-authorization-server';
      } catch {
        expectedAsWellKnown = '/.well-known/oauth-authorization-server';
      }
    }
    if (url.pathname === '/.well-known/oauth-authorization-server' || (asMeta && url.pathname === expectedAsWellKnown)) {
      if (method !== 'GET' && method !== 'HEAD') {
        return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' }, respSecurity);
      }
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
      const accept = String(request.headers.get('accept') || '').toLowerCase();
      const wantsSse = accept.split(',').some((part) => part.split(';')[0].trim() === 'text/event-stream');
      if (method === 'GET' && wantsSse) {
        return jsonResponse(
          { error: 'method_not_allowed', detail: 'Server does not offer GET SSE streams' },
          405,
          { allow: 'POST, DELETE, OPTIONS' },
          respSecurity,
        );
      }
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

    let parsed;
    try {
      parsed = JSON.parse(bodyRead.text);
    } catch {
      return rpcError(null, JSONRPC_PARSE_ERROR, 'Parse error', 400, {}, respSecurity);
    }

    async function executeSingle(rpc) {
      if (!isPlainObject(rpc) || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string' || !rpc.method) {
        return {
          status: 400,
          payload: { jsonrpc: '2.0', id: isPlainObject(rpc) ? (rpc.id ?? null) : null, error: { code: JSONRPC_INVALID_REQUEST, message: 'Invalid Request' } },
        };
      }
      const id = Object.hasOwn(rpc, 'id') ? rpc.id : undefined;
      const isNotification = id === undefined;
      if (rpc.method === 'notifications/initialized' || isNotification) {
        return null;
      }

      switch (rpc.method) {
        case 'initialize': {
          const params = isPlainObject(rpc.params) ? rpc.params : {};
          const reqVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
          const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(reqVersion)
            ? reqVersion
            : SUPPORTED_PROTOCOL_VERSIONS[0];
          return {
            status: 200,
            headers: { 'mcp-protocol-version': negotiated },
            payload: {
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: negotiated,
                capabilities: {
                  tools: { listChanged: false },
                  ...(resources.length > 0 && hasResourceRead ? { resources: { listChanged: false } } : {}),
                  ...(prompts.length > 0 && hasPromptGet ? { prompts: { listChanged: false } } : {}),
                },
                serverInfo: {
                  name: serverName,
                  version: serverVersion,
                },
                ...(config.instructions ? { instructions: String(config.instructions) } : {}),
              },
            },
          };
        }
        case 'ping':
          return { status: 200, payload: { jsonrpc: '2.0', id, result: {} } };
        case 'tools/list':
          return { status: 200, payload: { jsonrpc: '2.0', id, result: { tools: toolList } } };
        case 'tools/call': {
          const params = isPlainObject(rpc.params) ? rpc.params : {};
          const name = typeof params.name === 'string' ? params.name : '';
          const entry = toolMap.get(name);
          if (!entry) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: `Unknown tool: ${name}` } } };
          }
          const args = params.arguments === undefined ? {} : params.arguments;
          if (!isPlainObject(args)) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: 'Tool arguments must be an object' } } };
          }
          const schemaErr = validateAgainstSchema(entry.spec.inputSchema, args);
          if (schemaErr) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: schemaErr } } };
          }
          try {
            const raw = await entry.handler(args, { ...runtimeCtx, request, url, tool: entry.spec });
            return { status: 200, payload: { jsonrpc: '2.0', id, result: normalizeToolResult(raw) } };
          } catch (err) {
            if (err && err.rpcCode !== undefined) {
              return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: Number(err.rpcCode) || JSONRPC_INTERNAL_ERROR, message: err.message || 'Tool failed' } } };
            }
            const message = err instanceof Error ? err.message : String(err);
            return { status: 200, payload: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: message }], isError: true } } };
          }
        }
        case 'resources/list':
          return {
            status: 200,
            payload: {
              jsonrpc: '2.0',
              id,
              result: {
                resources: resources.map(({ text: _t, blob: _b, ...meta }) => meta),
              },
            },
          };
        case 'resources/read': {
          if (!hasResourceRead) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_METHOD_NOT_FOUND, message: 'Method not found: resources/read' } } };
          }
          const params = isPlainObject(rpc.params) ? rpc.params : {};
          const uri = typeof params.uri === 'string' ? params.uri : '';
          if (!uri) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: 'Resource uri is required' } } };
          }
          const staticRes = resourceMap.get(uri);
          if (typeof config.readResource === 'function') {
            try {
              const loaded = await config.readResource(uri, { ...runtimeCtx, request, url, resource: staticRes || null });
              if (!loaded) {
                return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: `Unknown resource: ${uri}` } } };
              }
              const contents = Array.isArray(loaded.contents) ? loaded.contents : [loaded];
              return { status: 200, payload: { jsonrpc: '2.0', id, result: { contents } } };
            } catch (err) {
              const message = err instanceof Error && err.message ? err.message : 'Internal error';
              return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INTERNAL_ERROR, message } } };
            }
          }
          if (!staticRes || (staticRes.text === undefined && staticRes.blob === undefined)) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: `Unknown resource: ${uri}` } } };
          }
          const item = {
            uri: staticRes.uri,
            ...(staticRes.mimeType ? { mimeType: staticRes.mimeType } : {}),
            ...(staticRes.text !== undefined ? { text: staticRes.text } : { blob: staticRes.blob }),
            ...(isPlainObject(staticRes._meta) ? { _meta: sanitizeMetaValue(staticRes._meta) } : {}),
          };
          return { status: 200, payload: { jsonrpc: '2.0', id, result: { contents: [item] } } };
        }
        case 'prompts/list':
          return {
            status: 200,
            payload: {
              jsonrpc: '2.0',
              id,
              result: {
                prompts: prompts.map(({ messages: _m, ...meta }) => meta),
              },
            },
          };
        case 'prompts/get': {
          if (!hasPromptGet) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_METHOD_NOT_FOUND, message: 'Method not found: prompts/get' } } };
          }
          const params = isPlainObject(rpc.params) ? rpc.params : {};
          const name = typeof params.name === 'string' ? params.name : '';
          if (!name) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: 'Prompt name is required' } } };
          }
          const args = params.arguments === undefined ? {} : params.arguments;
          if (!isPlainObject(args)) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: 'Prompt arguments must be an object' } } };
          }
          const staticPrompt = promptMap.get(name);
          if (typeof config.getPrompt === 'function') {
            try {
              const loaded = await config.getPrompt(name, args, { ...runtimeCtx, request, url, prompt: staticPrompt || null });
              if (!loaded) {
                return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: `Unknown prompt: ${name}` } } };
              }
              return { status: 200, payload: { jsonrpc: '2.0', id, result: loaded } };
            } catch (err) {
              const message = err instanceof Error && err.message ? err.message : 'Internal error';
              return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INTERNAL_ERROR, message } } };
            }
          }
          if (!staticPrompt || !Array.isArray(staticPrompt.messages)) {
            return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_INVALID_PARAMS, message: `Unknown prompt: ${name}` } } };
          }
          return {
            status: 200,
            payload: {
              jsonrpc: '2.0',
              id,
              result: {
                ...(staticPrompt.description ? { description: staticPrompt.description } : {}),
                messages: staticPrompt.messages,
              },
            },
          };
        }
        default:
          return { status: 200, payload: { jsonrpc: '2.0', id, error: { code: JSONRPC_METHOD_NOT_FOUND, message: `Method not found: ${rpc.method}` } } };
      }
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0 || parsed.length > MAX_BATCH_SIZE) {
        return rpcError(null, JSONRPC_INVALID_REQUEST, 'Invalid Request', 400, {}, respSecurity);
      }
      const results = [];
      let batchHeaders = {};
      for (const item of parsed) {
        const out = await executeSingle(item);
        if (out !== null) {
          results.push(out.payload);
          if (out.headers) batchHeaders = { ...batchHeaders, ...out.headers };
        }
      }
      if (results.length === 0) {
        return applySecurityHeaders(new Response(null, { status: 202 }), respSecurity);
      }
      return jsonResponse(results, 200, batchHeaders, respSecurity);
    }

    const single = await executeSingle(parsed);
    if (single === null) {
      return applySecurityHeaders(new Response(null, { status: 202 }), respSecurity);
    }
    if (single.status !== 200) {
      return jsonResponse(single.payload, single.status, single.headers || {}, respSecurity);
    }
    return jsonResponse(single.payload, 200, single.headers || {}, respSecurity);
    }
  };
}

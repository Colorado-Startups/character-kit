// SPDX-License-Identifier: Apache-2.0
// Cookie, HMAC-SHA256 signing, and 3-mode auth gate ('none' | 'bearer' | 'oauth').

import { timingSafeEqual } from '@colorado-startups/cloudflare-free-tier-guard/edge';

const enc = new TextEncoder();
export const AUTH_MODES = new Set(['none', 'bearer', 'oauth']);

function toBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function importHmacKey(secret, usage) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new TypeError('HMAC secret must be at least 16 characters');
  }
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

export async function signHmacSha256(secret, data) {
  const key = await importHmacKey(secret, 'sign');
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(String(data)));
  return toBase64Url(new Uint8Array(sig));
}

export async function verifyHmacSha256(secret, data, signature) {
  if (typeof signature !== 'string' || signature.length === 0) return false;
  const expected = await signHmacSha256(secret, data);
  return timingSafeEqual(expected, signature);
}

export function parseCookies(request) {
  const cookies = new Map();
  const raw = request.headers.get('cookie');
  if (!raw) return cookies;
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (name) cookies.set(name, val);
  }
  return cookies;
}

const CONTROL_OR_SEMI_RE = /[;\r\n\u0000-\u001f\u007f]/;

export function formatSessionCookie(name, value, maxAgeSeconds, opts = {}) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(name)) {
    throw new TypeError('Cookie name contains invalid characters');
  }
  const cleanValue = String(value ?? '');
  const cleanSameSite = String(opts.sameSite || 'Lax');
  const cleanPath = String(opts.path || '/');
  if (CONTROL_OR_SEMI_RE.test(cleanValue) || CONTROL_OR_SEMI_RE.test(cleanSameSite) || CONTROL_OR_SEMI_RE.test(cleanPath)) {
    throw new TypeError('Cookie attributes cannot contain control characters or semicolons');
  }
  if (!Number.isFinite(maxAgeSeconds)) {
    throw new TypeError('Cookie maxAgeSeconds must be finite');
  }
  const parts = [
    `${name}=${cleanValue}`,
    'HttpOnly',
    opts.secure === false ? '' : 'Secure',
    `SameSite=${cleanSameSite}`,
    `Path=${cleanPath}`,
    `Max-Age=${Math.max(0, Math.trunc(maxAgeSeconds))}`,
  ].filter(Boolean);
  return parts.join('; ');
}

function readBearerToken(request) {
  const header = request.headers.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

function hasValidAuthServerEndpoints(asMeta) {
  return Boolean(
    asMeta
    && typeof asMeta.authorization_endpoint === 'string'
    && asMeta.authorization_endpoint.trim().length > 0
    && typeof asMeta.token_endpoint === 'string'
    && asMeta.token_endpoint.trim().length > 0,
  );
}

function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function originOfServer(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).origin;
  } catch {
    return stripTrailingSlashes(trimmed).toLowerCase();
  }
}

export function createAuthGate(config = {}) {
  const mode = config.mode || 'none';
  if (!AUTH_MODES.has(mode)) {
    throw new TypeError(`Unsupported auth mode: ${mode}`);
  }
  if (mode === 'bearer') {
    const hasSecret = typeof config.bearerSecret === 'string' && config.bearerSecret.length >= 16;
    if (!hasSecret && typeof config.verifyBearer !== 'function') {
      throw new TypeError('bearer auth mode requires bearerSecret (>= 16 chars) or verifyBearer');
    }
  }
  if (mode === 'oauth') {
    if (typeof config.verifyToken !== 'function' && typeof config.verifySession !== 'function') {
      throw new TypeError('oauth auth mode requires verifyToken and/or verifySession');
    }
  }

  function authorizationServerMetadata(origin) {
    if (mode !== 'oauth' || !hasValidAuthServerEndpoints(config.authorizationServer)) {
      return null;
    }
    const asMeta = config.authorizationServer;
    return {
      issuer: asMeta.issuer || origin,
      authorization_endpoint: asMeta.authorization_endpoint,
      token_endpoint: asMeta.token_endpoint,
      ...(asMeta.registration_endpoint ? { registration_endpoint: asMeta.registration_endpoint } : {}),
      response_types_supported: asMeta.response_types_supported || ['code'],
      grant_types_supported: asMeta.grant_types_supported || ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: asMeta.code_challenge_methods_supported || ['S256'],
      token_endpoint_auth_methods_supported: asMeta.token_endpoint_auth_methods_supported || ['none'],
      ...(Array.isArray(asMeta.scopes_supported) ? { scopes_supported: asMeta.scopes_supported } : {}),
    };
  }

  function protectedResourceMetadata(origin, mcpPath = '/mcp') {
    if (mode !== 'oauth') return null;
    const asMeta = authorizationServerMetadata(origin);
    const rawServers = Array.isArray(config.authorizationServers)
      ? config.authorizationServers
        .filter((s) => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim())
      : [];
    const authServers = rawServers.length > 0 ? rawServers : (asMeta ? [asMeta.issuer] : []);
    if (authServers.length === 0) return null;
    // Refuse serving metadata pointing at our own origin unless sign-in endpoints exist here.
    const cleanOrigin = originOfServer(origin);
    if (authServers.some((s) => originOfServer(s) === cleanOrigin) && !asMeta) {
      return null;
    }
    const cleanPath = mcpPath.startsWith('/') ? mcpPath : `/${mcpPath}`;
    return {
      resource: `${origin}${cleanPath}`,
      authorization_servers: authServers,
      bearer_methods_supported: ['header'],
      ...(Array.isArray(config.scopesSupported) ? { scopes_supported: config.scopesSupported } : {}),
      ...(config.resourceName ? { resource_name: config.resourceName } : {}),
      ...(config.resourceDocumentation ? { resource_documentation: config.resourceDocumentation } : {}),
    };
  }

  function unauthorizedHeaders(origin, mcpPath) {
    if (mode === 'oauth') {
      const prm = protectedResourceMetadata(origin, mcpPath);
      if (prm) {
        return {
          'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
        };
      }
    }
    return { 'www-authenticate': 'Bearer' };
  }

  async function authenticate(request, url) {
    const origin = url.origin;
    if (mode === 'none') {
      return { ok: true, via: 'none', principal: null };
    }
    const token = readBearerToken(request);
    if (mode === 'bearer') {
      if (!token) {
        return { ok: false, status: 401, error: 'unauthorized', headers: unauthorizedHeaders(origin) };
      }
      const valid = typeof config.verifyBearer === 'function'
        ? await config.verifyBearer(token, request)
        : await timingSafeEqual(token, config.bearerSecret);
      if (!valid) {
        return { ok: false, status: 401, error: 'invalid_token', headers: unauthorizedHeaders(origin) };
      }
      return { ok: true, via: 'bearer', principal: typeof valid === 'object' ? valid : { role: 'bearer' } };
    }
    if (token && typeof config.verifyToken === 'function') {
      const verified = await config.verifyToken(token, request);
      if (verified) {
        return { ok: true, via: 'bearer', principal: typeof verified === 'object' ? verified : { verified: true } };
      }
      return { ok: false, status: 401, error: 'invalid_token', headers: unauthorizedHeaders(origin) };
    }
    if (typeof config.verifySession === 'function') {
      const session = await config.verifySession(request, parseCookies(request));
      if (session) {
        return { ok: true, via: 'session', principal: session };
      }
    }
    return { ok: false, status: 401, error: 'unauthorized', headers: unauthorizedHeaders(origin) };
  }

  return {
    mode,
    authenticate,
    protectedResourceMetadata,
    authorizationServerMetadata,
    unauthorizedHeaders,
  };
}

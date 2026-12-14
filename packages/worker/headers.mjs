// SPDX-License-Identifier: Apache-2.0
// Security header, HTML escaping, and JSON/JSON-RPC response helpers (Web Standards only).

export const DEFAULT_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

const HTML_ESCAPE = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE[ch]);
}

export function applySecurityHeaders(response, opts = {}) {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('x-frame-options', 'DENY');
  if (opts.cacheControl !== false && !headers.has('cache-control')) {
    headers.set('cache-control', typeof opts.cacheControl === 'string' ? opts.cacheControl : 'no-store');
  }
  const contentType = headers.get('content-type') || '';
  if (typeof opts.csp === 'string' && opts.csp.length > 0) {
    headers.set('content-security-policy', opts.csp);
  } else if ((opts.includeCsp || contentType.startsWith('text/html')) && !headers.has('content-security-policy')) {
    headers.set('content-security-policy', DEFAULT_CSP);
  }
  if (typeof opts.corsOrigin === 'string' && opts.corsOrigin.length > 0) {
    headers.set('access-control-allow-origin', opts.corsOrigin);
    const existingVary = headers.get('vary');
    if (!existingVary) {
      headers.set('vary', 'Origin');
    } else if (!existingVary.split(',').some((v) => v.trim().toLowerCase() === 'origin')) {
      headers.set('vary', `${existingVary}, Origin`);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function jsonResponse(data, status = 200, headers = {}, securityOpts = {}) {
  const merged = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  for (const [k, v] of new Headers(headers).entries()) {
    merged.set(k, v);
  }
  return applySecurityHeaders(
    new Response(JSON.stringify(data), { status, headers: merged }),
    securityOpts,
  );
}

export function rpcOk(id, result, headers = {}, securityOpts = {}) {
  return jsonResponse({ jsonrpc: '2.0', id: id ?? null, result }, 200, headers, securityOpts);
}

export function rpcError(id, code, message, status = 200, headers = {}, securityOpts = {}) {
  return jsonResponse(
    { jsonrpc: '2.0', id: id ?? null, error: { code, message: String(message || 'Error') } },
    status,
    headers,
    securityOpts,
  );
}

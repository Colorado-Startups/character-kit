// SPDX-License-Identifier: Apache-2.0
// CSP-safe interactive MCP Apps UI card builder adapter for Hero Agent hosts.

import {
  buildMcpAppToolMeta as cfgBuildMcpAppToolMeta,
  buildMcpAppToolResult as cfgBuildMcpAppToolResult,
  buildMcpAppUiResource as cfgBuildMcpAppUiResource,
  escapeHtml,
  MCP_APP_MIME_TYPE,
} from '@colorado-startups/cloudflare-free-tier-guard/edge';

export { MCP_APP_MIME_TYPE };

const CHARACTER_KIT_NAMESPACE = 'character-kit';
const VALID_STATUSES = new Set(['sample', 'idle', 'drafting', 'needs_approval', 'live']);
const PNG_DATA_URI_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

function normalizeStatus(status) {
  const clean = String(status || 'idle').trim().toLowerCase();
  return VALID_STATUSES.has(clean) ? clean : 'idle';
}

function statusLabel(status) {
  switch (status) {
    case 'sample':
      return 'Sample Mode';
    case 'drafting':
      return 'Drafting';
    case 'needs_approval':
      return 'Needs Approval';
    case 'live':
      return 'Connected Live';
    default:
      return 'Ready at Desk';
  }
}

/**
 * Builds a strict, self-contained HTML card (no external scripts or remote images) for MCP Apps hosts.
 */
export function buildCharacterCardHtml(cardState) {
  if (!cardState || typeof cardState !== 'object' || Array.isArray(cardState)) {
    throw new TypeError('buildCharacterCardHtml expects a cardState object');
  }
  const rawName = String(cardState.name || 'Character').trim() || 'Character';
  const name = escapeHtml(rawName);
  const initial = escapeHtml(Array.from(rawName)[0] || 'C');
  const role = escapeHtml(String(cardState.role || 'Hero Agent').trim());
  const status = normalizeStatus(cardState.status);
  const badge = escapeHtml(statusLabel(status));
  const summary = escapeHtml(String(cardState.summary || '').trim());
  const xp = Number.isFinite(Number(cardState.xp)) ? Math.max(0, Math.floor(Number(cardState.xp))) : 0;
  const pendingAction = cardState.pendingAction ? escapeHtml(String(cardState.pendingAction).trim()) : '';
  const handoffTo = cardState.handoffTo ? escapeHtml(String(cardState.handoffTo).trim()) : '';
  const rawAvatar = typeof cardState.avatarDataUri === 'string' ? cardState.avatarDataUri.trim() : '';
  const avatarDataUri = PNG_DATA_URI_RE.test(rawAvatar) ? escapeHtml(rawAvatar) : '';

  const avatarMarkup = avatarDataUri
    ? `<img src="${avatarDataUri}" alt="${name}" width="48" height="48" style="border-radius:12px;object-fit:cover;border:1px solid #d5e2f5;">`
    : `<div style="width:48px;height:48px;border-radius:12px;background:#001970;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:18px;">${initial}</div>`;

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${name}</title>`,
    '<style>',
    'body{margin:0;padding:12px;font-family:system-ui,-apple-system,sans-serif;background:#f8fbff;color:#0f172a;}',
    '.card{border:1px solid #cbd5e1;border-radius:14px;padding:14px;background:#ffffff;max-width:460px;}',
    '.row{display:flex;align-items:center;gap:12px;}',
    '.meta{flex:1;min-width:0;}',
    '.name{font-size:15px;font-weight:700;margin:0;color:#001970;}',
    '.role{font-size:12px;color:#475569;margin:2px 0 0;}',
    '.badge{font-size:11px;font-weight:600;padding:4px 8px;border-radius:999px;background:#e0f2fe;color:#0369a1;white-space:nowrap;}',
    '.badge.needs_approval{background:#fef3c7;color:#92400e;}',
    '.badge.live{background:#dcfce7;color:#166534;}',
    '.summary{margin:10px 0 0;font-size:13px;line-height:1.45;color:#1e293b;}',
    '.foot{margin-top:10px;padding-top:10px;border-top:1px solid #e2e8f0;display:flex;justify-content:space-between;font-size:11px;color:#475569;}',
    '</style>',
    '</head>',
    '<body>',
    '<article class="card">',
    '<div class="row">',
    avatarMarkup,
    '<div class="meta">',
    `<h2 class="name">${name}</h2>`,
    `<p class="role">${role}</p>`,
    '</div>',
    `<span class="badge ${escapeHtml(status)}">${badge}</span>`,
    '</div>',
    summary ? `<p class="summary">${summary}</p>` : '',
    pendingAction ? `<p class="summary"><strong>Approval waiting in Desktop App:</strong> ${pendingAction}</p>` : '',
    '<div class="foot">',
    `<span>${xp} XP</span>`,
    handoffTo ? `<span>Next handoff: ${handoffTo}</span>` : '<span>Protected by human approval gate</span>',
    '</div>',
    '</article>',
    '</body>',
    '</html>',
  ].join('');
}

function normalizeUiUri(slugOrUri) {
  const raw = String(slugOrUri || 'character').trim();
  if (raw.startsWith('ui://')) {
    return raw;
  }
  const slug = raw.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'character';
  return `ui://${CHARACTER_KIT_NAMESPACE}/${slug}/card.html`;
}

/**
 * Builds SEP-1865 `_meta.ui.resourceUri` tool metadata linking a tool to its interactive UI resource.
 */
export function buildMcpAppToolMeta(slugOrUri) {
  return cfgBuildMcpAppToolMeta(String(slugOrUri || 'character'), { namespace: CHARACTER_KIT_NAMESPACE });
}

/**
 * Builds a static `resources/list` + `resources/read` MCP Apps resource entry for `createMcpWorkerHandler`.
 */
export function buildMcpAppUiResource(cardState, opts = {}) {
  const resource = cfgBuildMcpAppUiResource(
    {
      ...cardState,
      name: String(cardState?.name || 'Character').trim() || 'Character',
      role: String(cardState?.role || 'Hero Agent').trim(),
    },
    {
      namespace: CHARACTER_KIT_NAMESPACE,
      uri: normalizeUiUri(opts.uri || cardState.slug || 'character'),
      name: String(opts.name || cardState.name || 'Character Card').trim() || 'Character Card',
      ...(opts.description ? { description: opts.description } : {}),
    },
  );
  return {
    ...resource,
    text: buildCharacterCardHtml(cardState),
  };
}

/**
 * Formats an MCP tool result combining structured JSON text and an optional MCP Apps HTML resource block.
 */
export function buildMcpAppToolResult(data, cardState) {
  const result = cfgBuildMcpAppToolResult(data, cardState, { namespace: CHARACTER_KIT_NAMESPACE });
  if (!cardState) {
    return result;
  }
  const html = buildCharacterCardHtml(cardState);
  return {
    content: [
      result.content[0],
      {
        type: 'resource',
        resource: {
          uri: normalizeUiUri(cardState.slug || 'character'),
          mimeType: MCP_APP_MIME_TYPE,
          text: html,
        },
      },
    ],
  };
}

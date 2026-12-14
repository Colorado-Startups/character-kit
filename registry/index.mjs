// SPDX-License-Identifier: Apache-2.0
// Pure portable ESM interface over registry/ai-clients.json (Cloudflare Workers, webviews, and Node >=24).

import registryData from './ai-clients.json' with { type: 'json' };

export const REGISTRY_VERSION = registryData.schemaVersion;
export const CHECKED_AT = registryData.checkedAt;
export const AI_CLIENTS = Object.freeze(registryData.clients);

export const PRC_EXCLUDED_TOKENS = new Set([
  'deepseek',
  'qwen',
  'kimi',
  'moonshot',
  'zhipu',
  'glm',
  'minimax',
  'ernie',
  'doubao',
  'trae',
  'baidu',
  'alibaba',
  'alibabacloud',
  'aliyuncs',
  'tencent',
  'bytedance',
  'volces',
  'baichuan',
  'sensetime',
  'lingyiwanwu',
]);

const VALID_CONFIG_FORMATS = new Set(['json', 'toml', 'yaml', 'portal']);
const VALID_TRANSPORTS = new Set(['streamable-http', 'stdio']);
const VALID_REMOTE_KINDS = new Set([
  'mcpServers',
  'zedContextServers',
  'opencodeMcp',
  'gooseYaml',
  'tomlMcpServers',
  'vscodeServers',
  'windsurfServerUrl',
]);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PACKAGE_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UNSAFE_CLI_CHARS = new Set(['`', '$', '\\', ';', '|', '&', '<', '>', '(', ')', '{', '}', '!', '*', '?', '"', "'", '\r', '\n', '\t', ' ']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function tokenizeWords(input) {
  const words = [];
  let current = '';
  const lower = String(input || '').toLowerCase();
  for (let i = 0; i < lower.length; i += 1) {
    const ch = lower.charCodeAt(i);
    const isAlnum = (ch >= 48 && ch <= 57) || (ch >= 97 && ch <= 122);
    if (isAlnum) {
      current += lower[i];
    } else if (current) {
      words.push(current);
      current = '';
    }
  }
  if (current) words.push(current);
  return words;
}

function stripTrailingDots(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 46) {
    end -= 1;
  }
  return value.slice(0, end);
}

function hasUnsafeCliOrControlChars(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 31 || code === 127 || UNSAFE_CLI_CHARS.has(text[i])) {
      return true;
    }
  }
  return false;
}

function isSafeHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('https://')) {
    return false;
  }
  if (hasUnsafeCliOrControlChars(rawUrl)) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return false;
  }
  const host = stripTrailingDots(parsed.hostname.toLowerCase());
  if (!host || host === 'cn' || host.endsWith('.cn')) {
    return false;
  }
  return !host.split('.').some((label) => PRC_EXCLUDED_TOKENS.has(label));
}

export function isAllowedAiClient(nameOrId) {
  const raw = String(nameOrId || '').trim();
  if (!raw) return false;
  const words = tokenizeWords(raw);
  if (words.length === 0) return false;
  if (words.some((w) => PRC_EXCLUDED_TOKENS.has(w))) return false;
  const lower = stripTrailingDots(raw.toLowerCase());
  if (lower.endsWith('.cn') || lower.includes('.cn/')) return false;
  return true;
}

function buildLookup(clients) {
  const byId = new Map();
  const aliasToId = new Map();
  for (const client of clients) {
    byId.set(client.id, client);
    aliasToId.set(client.id, client.id);
    if (Array.isArray(client.aliases)) {
      for (const alias of client.aliases) {
        aliasToId.set(alias, client.id);
      }
    }
  }
  return { byId, aliasToId };
}

const DEFAULT_LOOKUP = buildLookup(AI_CLIENTS);

export function resolveClientId(idOrAlias) {
  const clean = String(idOrAlias || '').trim().toLowerCase();
  if (!clean) return null;
  return DEFAULT_LOOKUP.aliasToId.get(clean) || null;
}

export function getClient(idOrAlias) {
  const canonical = resolveClientId(idOrAlias);
  return canonical ? (DEFAULT_LOOKUP.byId.get(canonical) || null) : null;
}

export function filterClientsForApp(ids) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new TypeError('filterClientsForApp requires a non-empty array of client IDs');
  }
  const seen = new Set();
  const out = [];
  for (const rawId of ids) {
    if (!isAllowedAiClient(rawId)) {
      throw new TypeError(`China-hosted AI platforms remain excluded: ${rawId}`);
    }
    const resolved = getClient(rawId);
    if (!resolved) {
      throw new TypeError(`Unknown AI client ID: ${rawId}`);
    }
    if (!seen.has(resolved.id)) {
      seen.add(resolved.id);
      out.push(resolved);
    }
  }
  return out;
}

function escapeTomlString(value) {
  return String(value)
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t');
}

function escapeYamlDoubleQuoted(value) {
  return escapeTomlString(value);
}

function fillTemplate(template, vars) {
  if (!template) return null;
  let out = String(template);
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{${k}}`, String(v));
  }
  return out;
}

function renderRemoteConfig(client, { slug, name, url }) {
  switch (client.remoteConfigKind) {
    case 'mcpServers':
      return JSON.stringify({ mcpServers: { [slug]: { url } } }, null, 2);
    case 'zedContextServers':
      return JSON.stringify({ context_servers: { [slug]: { url } } }, null, 2);
    case 'opencodeMcp':
      return JSON.stringify({ mcp: { [slug]: { type: 'remote', url } } }, null, 2);
    case 'vscodeServers':
      return JSON.stringify({ servers: { [slug]: { type: 'http', url } } }, null, 2);
    case 'windsurfServerUrl':
      return JSON.stringify({ mcpServers: { [slug]: { serverUrl: url } } }, null, 2);
    case 'tomlMcpServers':
      return `[mcp_servers.${slug}]\nurl = "${escapeTomlString(url)}"`;
    case 'gooseYaml':
      return [
        'extensions:',
        `  ${slug}:`,
        `    name: "${escapeYamlDoubleQuoted(name)}"`,
        '    type: streamable_http',
        `    uri: "${escapeYamlDoubleQuoted(url)}"`,
        '    enabled: true',
      ].join('\n');
    default:
      throw new TypeError(`Unsupported remoteConfigKind: ${client.remoteConfigKind}`);
  }
}

function renderStdioConfig(client, { slug, name, pkg }) {
  if (!pkg) return null;
  switch (client.remoteConfigKind) {
    case 'mcpServers':
    case 'windsurfServerUrl':
      return JSON.stringify({ mcpServers: { [slug]: { command: 'npx', args: ['-y', pkg] } } }, null, 2);
    case 'zedContextServers':
      return JSON.stringify({ context_servers: { [slug]: { command: 'npx', args: ['-y', pkg] } } }, null, 2);
    case 'opencodeMcp':
      return JSON.stringify({ mcp: { [slug]: { type: 'local', command: ['npx', '-y', pkg], environment: {} } } }, null, 2);
    case 'vscodeServers':
      return JSON.stringify({ servers: { [slug]: { type: 'stdio', command: 'npx', args: ['-y', pkg] } } }, null, 2);
    case 'tomlMcpServers':
      return `[mcp_servers.${slug}]\ncommand = "npx"\nargs = ["-y", "${escapeTomlString(pkg)}"]`;
    case 'gooseYaml':
      return [
        'extensions:',
        `  ${slug}:`,
        `    name: "${escapeYamlDoubleQuoted(name)}"`,
        '    type: stdio',
        '    cmd: npx',
        '    args:',
        '      - "-y"',
        `      - "${escapeYamlDoubleQuoted(pkg)}"`,
        '    enabled: true',
      ].join('\n');
    default:
      return null;
  }
}

export function renderClientRecipe(clientOrId, appConfig) {
  const client = typeof clientOrId === 'string' ? getClient(clientOrId) : clientOrId;
  if (!client || !isPlainObject(client)) {
    throw new TypeError(`Unknown AI client: ${String(clientOrId)}`);
  }
  if (!isPlainObject(appConfig)) {
    throw new TypeError('appConfig must be an object');
  }
  const slug = String(appConfig.slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new TypeError(`Invalid appConfig.slug: ${appConfig.slug}`);
  }
  const name = String(appConfig.name || '').trim();
  if (!name) {
    throw new TypeError('appConfig.name must be a non-empty string');
  }
  const url = String(appConfig.mcpUrl || '').trim();
  if (!isSafeHttpsUrl(url)) {
    throw new TypeError(`appConfig.mcpUrl must be a valid non-PRC https:// URL without spaces, quotes, or credentials: ${appConfig.mcpUrl}`);
  }
  let pkg = null;
  if (appConfig.stdioPackage !== undefined && appConfig.stdioPackage !== null && appConfig.stdioPackage !== '') {
    const cleanPkg = String(appConfig.stdioPackage).trim();
    if (!PACKAGE_RE.test(cleanPkg) || cleanPkg.includes('..')) {
      throw new TypeError(`Invalid appConfig.stdioPackage: ${cleanPkg}`);
    }
    pkg = cleanPkg;
  }

  const vars = {
    slug,
    name,
    url,
    pkg: pkg || '',
    encodedUrl: encodeURIComponent(url),
    encodedName: encodeURIComponent(name),
  };

  return {
    id: client.id,
    name: client.name,
    configPath: client.configPath,
    configFormat: client.configFormat,
    docUrl: client.docUrl,
    checkedAt: client.checkedAt,
    deeplink: fillTemplate(client.deeplinkTemplate, vars),
    remoteCli: fillTemplate(client.remoteCliTemplate, vars),
    stdioCli: pkg ? fillTemplate(client.stdioCliTemplate, vars) : null,
    remoteConfig: renderRemoteConfig(client, { slug, name, url }),
    stdioConfig: renderStdioConfig(client, { slug, name, pkg }),
    steps: (client.stepsTemplate || []).map((step) => fillTemplate(step, vars)),
  };
}

export function validateRegistry(registry = registryData) {
  if (!isPlainObject(registry)) {
    throw new TypeError('Registry must be an object');
  }
  if (typeof registry.schemaVersion !== 'string' || !registry.schemaVersion.trim()) {
    throw new TypeError('Registry missing schemaVersion');
  }
  if (!DATE_RE.test(String(registry.checkedAt || ''))) {
    throw new TypeError('Registry checkedAt must use YYYY-MM-DD');
  }
  if (!Array.isArray(registry.clients) || registry.clients.length === 0) {
    throw new TypeError('Registry clients must be a non-empty array');
  }
  const ids = new Set();
  const aliases = new Set();

  for (const client of registry.clients) {
    if (!isPlainObject(client) || typeof client.id !== 'string' || !SLUG_RE.test(client.id)) {
      throw new TypeError(`Invalid client id: ${client?.id}`);
    }
    if (ids.has(client.id) || aliases.has(client.id)) {
      throw new TypeError(`Duplicate client id or alias collision: ${client.id}`);
    }
    ids.add(client.id);
    aliases.add(client.id);
    if (!isAllowedAiClient(client.id) || !isAllowedAiClient(client.name)) {
      throw new TypeError(`Client violates PRC guardrail: ${client.id}`);
    }
    if (!DATE_RE.test(String(client.checkedAt || ''))) {
      throw new TypeError(`Client ${client.id} checkedAt must use YYYY-MM-DD`);
    }
    if (!isSafeHttpsUrl(client.docUrl)) {
      throw new TypeError(`Client ${client.id} docUrl must be a safe https:// URL`);
    }
    if (!VALID_CONFIG_FORMATS.has(client.configFormat)) {
      throw new TypeError(`Client ${client.id} has invalid configFormat: ${client.configFormat}`);
    }
    if (!VALID_REMOTE_KINDS.has(client.remoteConfigKind)) {
      throw new TypeError(`Client ${client.id} has invalid remoteConfigKind: ${client.remoteConfigKind}`);
    }
    if (!Array.isArray(client.transports) || client.transports.length === 0 || !client.transports.every((t) => VALID_TRANSPORTS.has(t))) {
      throw new TypeError(`Client ${client.id} has invalid transports`);
    }
    if (typeof client.storeSafe !== 'boolean') {
      throw new TypeError(`Client ${client.id} storeSafe must be boolean`);
    }
    if (!Array.isArray(client.aliases)) {
      throw new TypeError(`Client ${client.id} aliases must be an array`);
    }
    for (const alias of client.aliases) {
      if (typeof alias !== 'string' || !SLUG_RE.test(alias) || !isAllowedAiClient(alias)) {
        throw new TypeError(`Client ${client.id} has invalid alias: ${alias}`);
      }
      if (ids.has(alias) || aliases.has(alias)) {
        throw new TypeError(`Duplicate alias in registry: ${alias}`);
      }
      aliases.add(alias);
    }
  }
  return { count: registry.clients.length, checkedAt: registry.checkedAt };
}

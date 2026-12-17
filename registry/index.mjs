// SPDX-License-Identifier: Apache-2.0
// Pure portable ESM interface over registry/ai-clients.json and registry/oss-stack.json (Cloudflare Workers, webviews, and Node >=24).

import registryData from './ai-clients.json' with { type: 'json' };
import ossStackData from './oss-stack.json' with { type: 'json' };

export const REGISTRY_VERSION = registryData.schemaVersion;
export const CHECKED_AT = registryData.checkedAt;
export const AI_CLIENTS = Object.freeze(registryData.clients);

export const PRC_EXCLUDED_TOKENS = new Set([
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
]);

export const PRC_BLOCKED_DOMAINS = Object.freeze([
  'deepseek.com',
  'moonshot.ai',
  'moonshot.cn',
  'zhipuai.cn',
  'zhipuai.com',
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
  'bcebos.com',
  'tencent.com',
  'qcloud.com',
  'huaweicloud.com',
  'sensetime.com',
  'lingyiwanwu.com',
  'gitee.com',
]);

export const CLIENT_TIERS = Object.freeze(['oss-team', 'oss-local', 'everyday', 'ide']);

const VALID_CONFIG_FORMATS = new Set(['json', 'toml', 'yaml', 'portal']);
const VALID_TRANSPORTS = new Set(['streamable-http', 'stdio']);
const VALID_TIERS = new Set(CLIENT_TIERS);
const VALID_REMOTE_KINDS = new Set([
  'mcpServers',
  'anythingllmMcp',
  'openclawMcp',
  'zedContextServers',
  'opencodeMcp',
  'gooseYaml',
  'hermesYaml',
  'tomlMcpServers',
  'vscodeServers',
  'windsurfServerUrl',
]);
const ALLOWED_DEEPLINK_VARS = new Set(['slug', 'encodedUrl', 'encodedName']);
const FORBIDDEN_URL_SCHEMES = new Set(['javascript', 'data', 'vbscript', 'file', 'blob', 'about', 'http']);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const OSS_TOOL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PACKAGE_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SCHEME_RE = /^([a-z][a-z0-9+.-]{1,31}):\/\//;
const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;
const UNSAFE_CLI_CHARS = new Set(['`', '$', '\\', ';', '|', '&', '<', '>', '(', ')', '{', '}', '!', '*', '?', '"', "'", '\r', '\n', '\t', ' ']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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

function tokenizeWords(input) {
  const words = [];
  let current = '';
  const lower = input.toLowerCase();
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

export function isBlockedPrcHost(hostname) {
  const normalized = stripTrailingDots(String(hostname || '').trim().toLowerCase());
  if (!normalized) return false;
  if (normalized === 'cn' || normalized.endsWith('.cn')) return true;
  if (PRC_BLOCKED_DOMAINS.some((domain) => normalized === domain || normalized.endsWith(`.${domain}`))) {
    return true;
  }
  return normalized.split('.').some((label) => (
    label.split('-').some((part) => PRC_EXCLUDED_TOKENS.has(part))
  ));
}

function hasUnsafeCliOrControlChars(text) {
  if (hasControlOrLoneSurrogate(text)) return true;
  for (let i = 0; i < text.length; i += 1) {
    if (UNSAFE_CLI_CHARS.has(text[i])) {
      return true;
    }
  }
  return false;
}

const UNSAFE_URI_CHARS = new Set(['`', '$', '\\', ';', '|', '<', '>', '{', '}', '"', "'", ' ']);

function hasUnsafeUriOrControlChars(text) {
  if (hasControlOrLoneSurrogate(text)) return true;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) <= 32 || UNSAFE_URI_CHARS.has(text[i])) {
      return true;
    }
  }
  return false;
}

function isSafeHttpsUrl(rawUrl, opts = {}) {
  if (typeof rawUrl !== 'string' || rawUrl.slice(0, 8).toLowerCase() !== 'https://') {
    return false;
  }
  const unsafe = opts.allowQueryChars ? hasUnsafeUriOrControlChars(rawUrl) : hasUnsafeCliOrControlChars(rawUrl);
  if (unsafe) {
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
  return Boolean(parsed.hostname) && !isBlockedPrcHost(parsed.hostname);
}

export function isAllowedAiClient(nameOrId) {
  if (typeof nameOrId !== 'string') return false;
  const raw = nameOrId.trim();
  if (!raw || hasControlOrLoneSurrogate(raw)) return false;
  const words = tokenizeWords(raw);
  if (words.length === 0) return false;
  if (words.some((w) => PRC_EXCLUDED_TOKENS.has(w))) return false;
  const lower = raw.toLowerCase();
  const tokens = lower.split(/[\s/?#:@()[\],;'"<>=\\]+/);
  return !tokens.some((token) => token && isBlockedPrcHost(token));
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
  if (template === null || template === undefined) return null;
  return String(template).replace(PLACEHOLDER_RE, (match, key) => (
    Object.hasOwn(vars, key) ? String(vars[key]) : match
  ));
}

function assertSafeNullableText(value, label) {
  if (value === null) return;
  if (typeof value !== 'string' || !value.trim() || hasControlOrLoneSurrogate(value)) {
    throw new TypeError(`${label} must be null or a non-empty string without control characters`);
  }
}

function assertSafeDeeplinkTemplate(template, label) {
  if (template === null) return;
  if (typeof template !== 'string' || !template.trim() || hasControlOrLoneSurrogate(template)) {
    throw new TypeError(`${label} must be null or a safe deeplink URI template`);
  }
  for (let i = 0; i < template.length; i += 1) {
    if (template.charCodeAt(i) <= 32) {
      throw new TypeError(`${label} cannot contain whitespace`);
    }
  }
  const lower = template.toLowerCase();
  const schemeMatch = SCHEME_RE.exec(lower);
  if (!schemeMatch) {
    throw new TypeError(`${label} must include an explicit URI scheme (e.g. goose://)`);
  }
  const scheme = schemeMatch[1];
  if (FORBIDDEN_URL_SCHEMES.has(scheme)) {
    throw new TypeError(`${label} uses forbidden scheme: ${scheme}`);
  }
  if (scheme === 'https') {
    const sampleUrl = template.replace(PLACEHOLDER_RE, 'demo');
    if (!isSafeHttpsUrl(sampleUrl, { allowQueryChars: true })) {
      throw new TypeError(`${label} https:// target must be a safe non-PRC host`);
    }
  }
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    if (!ALLOWED_DEEPLINK_VARS.has(match[1])) {
      throw new TypeError(`${label} contains unsafe deeplink placeholder: {${match[1]}}`);
    }
  }
}

function validateClientEntry(client) {
  if (!isPlainObject(client) || typeof client.id !== 'string' || !SLUG_RE.test(client.id)) {
    throw new TypeError(`Invalid client id: ${client?.id}`);
  }
  if (typeof client.name !== 'string' || !client.name.trim() || hasControlOrLoneSurrogate(client.name)) {
    throw new TypeError(`Client ${client.id} name must be a non-empty string without control characters`);
  }
  if (!isAllowedAiClient(client.id) || !isAllowedAiClient(client.name)) {
    throw new TypeError(`Client violates PRC guardrail: ${client.id}`);
  }
  if (!DATE_RE.test(String(client.checkedAt || ''))) {
    throw new TypeError(`Client ${client.id} checkedAt must use YYYY-MM-DD`);
  }
  if (!isSafeHttpsUrl(client.docUrl, { allowQueryChars: true })) {
    throw new TypeError(`Client ${client.id} docUrl must be a safe https:// URL`);
  }
  if (typeof client.configPath !== 'string' || !client.configPath.trim() || hasControlOrLoneSurrogate(client.configPath)) {
    throw new TypeError(`Client ${client.id} configPath must be a non-empty string without control characters`);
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
  }
  assertSafeNullableText(client.remoteCliTemplate, `Client ${client.id} remoteCliTemplate`);
  assertSafeNullableText(client.stdioCliTemplate, `Client ${client.id} stdioCliTemplate`);
  assertSafeDeeplinkTemplate(client.deeplinkTemplate, `Client ${client.id} deeplinkTemplate`);
  if (!Array.isArray(client.stepsTemplate)) {
    throw new TypeError(`Client ${client.id} stepsTemplate must be an array`);
  }
  for (let i = 0; i < client.stepsTemplate.length; i += 1) {
    const step = client.stepsTemplate[i];
    if (typeof step !== 'string' || !step.trim() || hasControlOrLoneSurrogate(step)) {
      throw new TypeError(`Client ${client.id} stepsTemplate[${i}] must be a non-empty string without control characters`);
    }
  }
  if (client.tier !== undefined && !VALID_TIERS.has(client.tier)) {
    throw new TypeError(`Client ${client.id} has invalid tier: ${client.tier}`);
  }
  for (const flag of ['oss', 'localOpenWeight', 'mcpApps', 'recommended']) {
    if (client[flag] !== undefined && typeof client[flag] !== 'boolean') {
      throw new TypeError(`Client ${client.id} ${flag} must be boolean when provided`);
    }
  }
  if (client.licenseNote !== undefined) {
    assertSafeNullableText(client.licenseNote, `Client ${client.id} licenseNote`);
  }
}

function renderRemoteConfig(client, { slug, name, url }) {
  switch (client.remoteConfigKind) {
    case 'mcpServers':
      return JSON.stringify({ mcpServers: { [slug]: { url } } }, null, 2);
    case 'anythingllmMcp':
      return JSON.stringify({ mcpServers: { [slug]: { type: 'streamable', url } } }, null, 2);
    case 'openclawMcp':
      return JSON.stringify(
        { mcp: { servers: { [slug]: { url, transport: 'streamable-http', auth: 'oauth' } } } },
        null,
        2,
      );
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
    case 'hermesYaml':
      return [
        'mcp_servers:',
        `  ${slug}:`,
        `    url: "${escapeYamlDoubleQuoted(url)}"`,
        '    auth: oauth',
      ].join('\n');
    default:
      throw new TypeError(`Unsupported remoteConfigKind: ${client.remoteConfigKind}`);
  }
}

function renderStdioConfig(client, { slug, name, pkg }) {
  if (!pkg) return null;
  switch (client.remoteConfigKind) {
    case 'mcpServers':
    case 'anythingllmMcp':
    case 'windsurfServerUrl':
      return JSON.stringify({ mcpServers: { [slug]: { command: 'npx', args: ['-y', pkg] } } }, null, 2);
    case 'openclawMcp':
      return JSON.stringify({ mcp: { servers: { [slug]: { command: 'npx', args: ['-y', pkg] } } } }, null, 2);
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
    case 'hermesYaml':
      return [
        'mcp_servers:',
        `  ${slug}:`,
        '    command: npx',
        '    args:',
        '      - "-y"',
        `      - "${escapeYamlDoubleQuoted(pkg)}"`,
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
  validateClientEntry(client);
  if (!isPlainObject(appConfig)) {
    throw new TypeError('appConfig must be an object');
  }
  const slug = String(appConfig.slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new TypeError(`Invalid appConfig.slug: ${appConfig.slug}`);
  }
  if (typeof appConfig.name !== 'string') {
    throw new TypeError('appConfig.name must be a non-empty string');
  }
  const name = appConfig.name.trim();
  if (!name || hasControlOrLoneSurrogate(name)) {
    throw new TypeError('appConfig.name must be a non-empty string without control characters or unpaired surrogates');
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

  const supportsStdio = client.transports.includes('stdio');

  return {
    id: client.id,
    name: client.name,
    configPath: client.configPath,
    configFormat: client.configFormat,
    docUrl: client.docUrl,
    checkedAt: client.checkedAt,
    tier: client.tier ?? 'everyday',
    oss: Boolean(client.oss),
    localOpenWeight: Boolean(client.localOpenWeight),
    mcpApps: Boolean(client.mcpApps),
    recommended: Boolean(client.recommended),
    licenseNote: client.licenseNote ?? null,
    deeplink: fillTemplate(client.deeplinkTemplate, vars),
    remoteCli: fillTemplate(client.remoteCliTemplate, vars),
    stdioCli: supportsStdio && pkg ? fillTemplate(client.stdioCliTemplate, vars) : null,
    remoteConfig: renderRemoteConfig(client, { slug, name, url }),
    stdioConfig: supportsStdio ? renderStdioConfig(client, { slug, name, pkg }) : null,
    steps: client.stepsTemplate.map((step) => fillTemplate(step, vars)),
  };
}

export function groupClientsByTier(clients = AI_CLIENTS) {
  if (!Array.isArray(clients)) {
    throw new TypeError('groupClientsByTier requires an array of clients');
  }
  const groups = {
    'oss-team': [],
    'oss-local': [],
    everyday: [],
    ide: [],
  };
  for (const client of clients) {
    const tier = VALID_TIERS.has(client?.tier) ? client.tier : 'everyday';
    groups[tier].push(client);
  }
  return groups;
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
    validateClientEntry(client);
    if (ids.has(client.id) || aliases.has(client.id)) {
      throw new TypeError(`Duplicate client id or alias collision: ${client.id}`);
    }
    ids.add(client.id);
    aliases.add(client.id);
    for (const alias of client.aliases) {
      if (ids.has(alias) || aliases.has(alias)) {
        throw new TypeError(`Duplicate alias in registry: ${alias}`);
      }
      aliases.add(alias);
    }
  }
  return { count: registry.clients.length, checkedAt: registry.checkedAt };
}

function cloneJsonValue(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item));
  }
  const copy = {};
  for (const key of Object.keys(value)) {
    Object.defineProperty(copy, key, {
      value: cloneJsonValue(value[key]),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

export const OSS_CREATIVE_STACK = deepFreeze(cloneJsonValue(ossStackData));
export const OSS_STACK_DOMAINS = OSS_CREATIVE_STACK.domains;
export const DEFAULT_OSS_MODEL_IDS = OSS_CREATIVE_STACK.defaultModelIds;
export const OPTIONAL_PAID_ADAPTERS = OSS_CREATIVE_STACK.optionalPaidAdapters;
export const EXCLUDED_OSS_MODEL_TOKENS = OSS_CREATIVE_STACK.excludedModelTokens;

const EMPTY_OSS_TOOLS = Object.freeze([]);
const REQUIRED_PAID_ADAPTER_IDS = Object.freeze(['meshy3d', 'riveEditor', 'elevenLabs', 'suno', 'briaFibo2']);

function buildOssStackIndex(stack) {
  const domainById = new Map();
  const domainToolById = new Map();
  const allToolById = new Map();

  for (const domain of stack.domains) {
    domainById.set(domain.id, domain);
    for (const tool of domain.tools) {
      domainToolById.set(tool.id, tool);
      allToolById.set(tool.id, tool);
    }
  }
  for (const optionalTool of stack.communityCappedOptional) {
    allToolById.set(optionalTool.id, optionalTool);
  }
  return { domainById, domainToolById, allToolById };
}

const OSS_STACK_INDEX = buildOssStackIndex(OSS_CREATIVE_STACK);

function hasExcludedOssModelToken(rawId, excludedTokens = EXCLUDED_OSS_MODEL_TOKENS) {
  if (!isAllowedAiClient(rawId)) {
    return true;
  }
  const segments = rawId
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (segments.length === 0) {
    return true;
  }
  const normalized = segments.join('-');
  for (const rawToken of excludedTokens) {
    const token = String(rawToken).trim().toLowerCase();
    if (!token) continue;
    if (segments.includes(token)) {
      return true;
    }
    if ((token.includes('-') || token.length >= 4) && normalized.includes(token)) {
      return true;
    }
  }
  return false;
}

export function getOssTool(id) {
  if (typeof id !== 'string') return null;
  const clean = id.trim().toLowerCase();
  if (!clean || hasControlOrLoneSurrogate(clean)) return null;
  return OSS_STACK_INDEX.allToolById.get(clean) || null;
}

export function listOssToolsByDomain(domainId) {
  if (typeof domainId !== 'string') return EMPTY_OSS_TOOLS;
  const clean = domainId.trim().toLowerCase();
  if (!clean || hasControlOrLoneSurrogate(clean)) return EMPTY_OSS_TOOLS;
  const domain = OSS_STACK_INDEX.domainById.get(clean);
  return domain ? domain.tools : EMPTY_OSS_TOOLS;
}

export function validateOssModelList(ids, options = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new TypeError('validateOssModelList requires a non-empty array of OSS model IDs');
  }
  const allowCommunityCapped = options?.allowCommunityCapped !== false;
  const seen = new Set();
  const out = [];

  for (const rawId of ids) {
    if (typeof rawId !== 'string') {
      throw new TypeError('OSS model ID must be a non-empty string');
    }
    const trimmed = rawId.trim();
    if (!trimmed || hasControlOrLoneSurrogate(rawId)) {
      throw new TypeError('OSS model ID must be a non-empty string without control characters or lone surrogates');
    }
    if (hasExcludedOssModelToken(trimmed)) {
      throw new TypeError(`Excluded PRC or non-commercial model ID: ${trimmed}`);
    }
    const tool = getOssTool(trimmed);
    if (!tool) {
      throw new TypeError(`Unknown OSS creative stack tool ID: ${trimmed}`);
    }
    if (!allowCommunityCapped && tool.revenueCapLabel) {
      throw new TypeError(`Community-capped model requires explicit opt-in: ${tool.id}`);
    }
    if (!seen.has(tool.id)) {
      seen.add(tool.id);
      out.push(tool);
    }
  }
  return out;
}

function assertCleanText(value, label) {
  if (typeof value !== 'string' || !value.trim() || hasControlOrLoneSurrogate(value)) {
    throw new TypeError(`${label} must be a non-empty string without control characters or lone surrogates`);
  }
}

function assertIsoDate(value, label) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) {
    throw new TypeError(`${label} must be a string using YYYY-MM-DD`);
  }
}

export function validateOssStackRegistry(stack = OSS_CREATIVE_STACK) {
  if (!isPlainObject(stack)) {
    throw new TypeError('OSS stack registry must be an object');
  }
  assertCleanText(stack.schemaVersion, 'OSS stack schemaVersion');
  assertIsoDate(stack.checkedAt, 'OSS stack checkedAt');
  if (!Array.isArray(stack.excludedModelTokens) || stack.excludedModelTokens.length === 0) {
    throw new TypeError('OSS stack excludedModelTokens must be a non-empty array');
  }
  for (const token of stack.excludedModelTokens) {
    assertCleanText(token, 'OSS stack excludedModelTokens entry');
  }
  if (!Array.isArray(stack.domains) || stack.domains.length === 0) {
    throw new TypeError('OSS stack domains must be a non-empty array');
  }

  const domainIds = new Set();
  const toolIds = new Set();
  const allIds = new Set();
  let toolCount = 0;

  for (const domain of stack.domains) {
    if (!isPlainObject(domain) || typeof domain.id !== 'string' || !SLUG_RE.test(domain.id)) {
      throw new TypeError(`Invalid OSS domain id: ${domain?.id}`);
    }
    if (domainIds.has(domain.id)) {
      throw new TypeError(`Duplicate OSS domain id: ${domain.id}`);
    }
    domainIds.add(domain.id);
    assertCleanText(domain.name, `OSS domain ${domain.id} name`);
    assertCleanText(domain.description, `OSS domain ${domain.id} description`);
    if (!Array.isArray(domain.tools) || domain.tools.length === 0) {
      throw new TypeError(`OSS domain ${domain.id} tools must be a non-empty array`);
    }
    for (const tool of domain.tools) {
      if (!isPlainObject(tool) || typeof tool.id !== 'string' || !OSS_TOOL_ID_RE.test(tool.id) || tool.id.includes('..')) {
        throw new TypeError(`Invalid OSS tool id in ${domain.id}: ${tool?.id}`);
      }
      if (tool.deprecated !== undefined && typeof tool.deprecated !== 'boolean') {
        throw new TypeError(`OSS tool ${tool.id} deprecated must be boolean when provided`);
      }
      if (allIds.has(tool.id)) {
        throw new TypeError(`Duplicate OSS tool id: ${tool.id}`);
      }
      if (tool.domain !== domain.id) {
        throw new TypeError(`OSS tool ${tool.id} domain mismatch: ${tool.domain}`);
      }
      assertCleanText(tool.name, `OSS tool ${tool.id} name`);
      assertCleanText(tool.license, `OSS tool ${tool.id} license`);
      assertCleanText(tool.summary, `OSS tool ${tool.id} summary`);
      if (tool.costUsd !== 0 || tool.commercialUse !== true) {
        throw new TypeError(`OSS tool ${tool.id} must have costUsd 0 and commercialUse true`);
      }
      assertIsoDate(tool.checkedAt, `OSS tool ${tool.id} checkedAt`);
      if (!isSafeHttpsUrl(tool.docUrl, { allowQueryChars: true })) {
        throw new TypeError(`OSS tool ${tool.id} docUrl must be a safe non-PRC https:// URL`);
      }
      if (hasExcludedOssModelToken(tool.id, stack.excludedModelTokens) || hasExcludedOssModelToken(tool.name, stack.excludedModelTokens)) {
        throw new TypeError(`OSS tool ${tool.id} violates PRC or excluded-token guardrail`);
      }
      toolIds.add(tool.id);
      allIds.add(tool.id);
      toolCount += 1;
    }
  }

  if (!Array.isArray(stack.defaultModelIds) || stack.defaultModelIds.length === 0) {
    throw new TypeError('OSS stack defaultModelIds must be a non-empty array');
  }
  const seenDefaults = new Set();
  for (const id of stack.defaultModelIds) {
    if (typeof id !== 'string' || !toolIds.has(id) || seenDefaults.has(id)) {
      throw new TypeError(`Invalid or duplicate defaultModelIds entry: ${id}`);
    }
    seenDefaults.add(id);
  }

  if (!Array.isArray(stack.communityCappedOptional)) {
    throw new TypeError('OSS stack communityCappedOptional must be an array');
  }
  for (const entry of stack.communityCappedOptional) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string' || !OSS_TOOL_ID_RE.test(entry.id) || entry.id.includes('..')) {
      throw new TypeError(`Invalid communityCappedOptional id: ${entry?.id}`);
    }
    if (entry.deprecated !== undefined && typeof entry.deprecated !== 'boolean') {
      throw new TypeError(`Community-capped ${entry.id} deprecated must be boolean when provided`);
    }
    if (allIds.has(entry.id)) {
      throw new TypeError(`Duplicate communityCappedOptional id: ${entry.id}`);
    }
    if (!domainIds.has(entry.domain)) {
      throw new TypeError(`Unknown domain for communityCappedOptional ${entry.id}: ${entry.domain}`);
    }
    assertCleanText(entry.name, `Community-capped ${entry.id} name`);
    assertCleanText(entry.license, `Community-capped ${entry.id} license`);
    assertCleanText(entry.revenueCapLabel, `Community-capped ${entry.id} revenueCapLabel`);
    assertCleanText(entry.summary, `Community-capped ${entry.id} summary`);
    if (typeof entry.revenueCapUsd !== 'number' || !Number.isFinite(entry.revenueCapUsd) || entry.revenueCapUsd <= 0) {
      throw new TypeError(`Community-capped ${entry.id} revenueCapUsd must be a positive finite number`);
    }
    if (entry.enabledByDefault !== false || entry.costUsd !== 0 || entry.commercialUse !== true) {
      throw new TypeError(`Community-capped ${entry.id} must have enabledByDefault: false, costUsd: 0, and commercialUse: true`);
    }
    assertIsoDate(entry.checkedAt, `Community-capped ${entry.id} checkedAt`);
    if (!isSafeHttpsUrl(entry.docUrl, { allowQueryChars: true })) {
      throw new TypeError(`Community-capped ${entry.id} docUrl must be a safe non-PRC https:// URL`);
    }
    if (hasExcludedOssModelToken(entry.id, stack.excludedModelTokens) || hasExcludedOssModelToken(entry.name, stack.excludedModelTokens)) {
      throw new TypeError(`Community-capped ${entry.id} violates PRC or excluded-token guardrail`);
    }
    allIds.add(entry.id);
  }

  if (!isPlainObject(stack.optionalPaidAdapters)) {
    throw new TypeError('OSS stack optionalPaidAdapters must be an object');
  }
  for (const requiredId of REQUIRED_PAID_ADAPTER_IDS) {
    if (!Object.hasOwn(stack.optionalPaidAdapters, requiredId)) {
      throw new TypeError(`OSS stack optionalPaidAdapters missing required adapter: ${requiredId}`);
    }
  }
  const adapterKeys = Object.keys(stack.optionalPaidAdapters);
  for (const key of adapterKeys) {
    const adapter = stack.optionalPaidAdapters[key];
    if (!isPlainObject(adapter) || adapter.id !== key || adapter.enabledByDefault !== false) {
      throw new TypeError(`Optional paid adapter ${key} must be enabledByDefault: false with matching id`);
    }
    if (!domainIds.has(adapter.domain)) {
      throw new TypeError(`Optional paid adapter ${key} references unknown domain: ${adapter.domain}`);
    }
    assertCleanText(adapter.name, `Optional paid adapter ${key} name`);
    assertCleanText(adapter.summary, `Optional paid adapter ${key} summary`);
    assertIsoDate(adapter.checkedAt, `Optional paid adapter ${key} checkedAt`);
    if (!isSafeHttpsUrl(adapter.docUrl, { allowQueryChars: true })) {
      throw new TypeError(`Optional paid adapter ${key} docUrl must be a safe non-PRC https:// URL`);
    }
    if (!Array.isArray(adapter.ossDefaultIds) || adapter.ossDefaultIds.length === 0) {
      throw new TypeError(`Optional paid adapter ${key} ossDefaultIds must be a non-empty array`);
    }
    for (const ossId of adapter.ossDefaultIds) {
      if (typeof ossId !== 'string' || !toolIds.has(ossId)) {
        throw new TypeError(`Optional paid adapter ${key} references unknown OSS default ID: ${ossId}`);
      }
    }
    if (adapter.revenueCapUsd !== undefined && (typeof adapter.revenueCapUsd !== 'number' || !Number.isFinite(adapter.revenueCapUsd) || adapter.revenueCapUsd <= 0)) {
      throw new TypeError(`Optional paid adapter ${key} revenueCapUsd must be a positive finite number`);
    }
    if (adapter.freeCallsPerMonth !== undefined && (typeof adapter.freeCallsPerMonth !== 'number' || !Number.isFinite(adapter.freeCallsPerMonth) || adapter.freeCallsPerMonth < 0)) {
      throw new TypeError(`Optional paid adapter ${key} freeCallsPerMonth must be a non-negative finite number`);
    }
    if (adapter.overageUsdPerCall !== undefined && (typeof adapter.overageUsdPerCall !== 'number' || !Number.isFinite(adapter.overageUsdPerCall) || adapter.overageUsdPerCall < 0)) {
      throw new TypeError(`Optional paid adapter ${key} overageUsdPerCall must be a non-negative finite number`);
    }
    for (const boolField of ['cardRequired', 'fineTuningIncluded', 'attributionRequired']) {
      if (adapter[boolField] !== undefined && typeof adapter[boolField] !== 'boolean') {
        throw new TypeError(`Optional paid adapter ${key} ${boolField} must be a boolean`);
      }
    }
    if (key === 'briaFibo2') {
      if (
        typeof adapter.revenueCapUsd !== 'number'
        || typeof adapter.freeCallsPerMonth !== 'number'
        || typeof adapter.overageUsdPerCall !== 'number'
        || typeof adapter.cardRequired !== 'boolean'
        || typeof adapter.fineTuningIncluded !== 'boolean'
        || typeof adapter.attributionRequired !== 'boolean'
      ) {
        throw new TypeError('Optional paid adapter briaFibo2 must specify pricing and licensing metadata');
      }
    }
  }

  return {
    domainCount: stack.domains.length,
    toolCount,
    communityCappedCount: stack.communityCappedOptional.length,
    paidAdapterCount: adapterKeys.length,
    checkedAt: stack.checkedAt,
  };
}

export {
  WORKERS_AI_REGISTRY,
  WORKERS_AI_MODELS,
  getWorkersAiModel,
  validateWorkersAiModelId,
  validateWorkersAiRegistry,
} from './workers-ai.mjs';

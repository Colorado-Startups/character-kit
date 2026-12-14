// SPDX-License-Identifier: Apache-2.0
// Generators and safety validators for server.json, .mcpb, OpenAI Agent Plugin ZIPs, and M365 Copilot packages.

import { buildZip } from './zip.mjs';

export const SERVER_SCHEMA_URL = 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json';

export const PRC_BLOCKED_DOMAINS = Object.freeze([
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
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function stripTrailingDots(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 46) {
    end -= 1;
  }
  return value.slice(0, end);
}

function requireNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value.trim();
}

export function isBlockedPrcHost(hostname) {
  const normalized = stripTrailingDots(String(hostname || '').trim().toLowerCase());
  if (!normalized) return false;
  if (normalized === 'cn' || normalized.endsWith('.cn')) return true;
  return PRC_BLOCKED_DOMAINS.some((domain) => normalized === domain || normalized.endsWith(`.${domain}`));
}

export function assertSafePublicUrl(rawUrl, label = 'URL', opts = {}) {
  const clean = requireNonEmptyString(rawUrl, label);
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    if (code <= 31 || code === 127 || code === 34 || code === 39 || code === 32) {
      throw new TypeError(`${label} contains unsafe whitespace, quotes, or control characters`);
    }
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new TypeError(`${label} is not a valid URL: ${clean}`);
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(opts.allowLocalhostHttp === true && isLocal && parsed.protocol === 'http:')) {
    throw new TypeError(`${label} must use https:// (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new TypeError(`${label} must not embed credentials`);
  }
  if (isBlockedPrcHost(parsed.hostname)) {
    throw new TypeError(`${label} references a blocked PRC-hosted domain: ${parsed.hostname}`);
  }
  return parsed;
}

export function validateToolAnnotations(tools) {
  if (!Array.isArray(tools) || tools.length === 0) {
    throw new TypeError('tools must be a non-empty array');
  }
  const seen = new Set();
  return tools.map((tool, index) => {
    if (!isPlainObject(tool)) {
      throw new TypeError(`tools[${index}] must be an object`);
    }
    const name = requireNonEmptyString(tool.name, `tools[${index}].name`);
    if (seen.has(name)) {
      throw new TypeError(`Duplicate tool name: ${name}`);
    }
    seen.add(name);
    const description = requireNonEmptyString(tool.description, `tools[${index}].description`);
    if (!isPlainObject(tool.inputSchema)) {
      throw new TypeError(`tools[${index}].inputSchema must be an object`);
    }
    if (!isPlainObject(tool.annotations)) {
      throw new TypeError(`Tool "${name}" must define annotations`);
    }
    const title = requireNonEmptyString(tool.annotations.title, `Tool "${name}" annotations.title`);
    return {
      name,
      description,
      inputSchema: tool.inputSchema,
      annotations: { ...tool.annotations, title },
    };
  });
}

function jsonText(obj) {
  return `${JSON.stringify(obj, null, 2)}\n`;
}

export function buildServerJson(config) {
  if (!isPlainObject(config)) {
    throw new TypeError('config must be an object');
  }
  if (Array.isArray(config.tools)) {
    validateToolAnnotations(config.tools);
  }
  const name = requireNonEmptyString(config.name, 'name');
  const title = requireNonEmptyString(config.title, 'title');
  const description = requireNonEmptyString(config.description, 'description');
  const version = requireNonEmptyString(config.version, 'version');
  const websiteUrl = stripTrailingSlashes(assertSafePublicUrl(config.websiteUrl, 'websiteUrl').toString());
  const repoUrl = assertSafePublicUrl(config.repository?.url, 'repository.url').toString();

  if (!Array.isArray(config.remotes) || config.remotes.length === 0) {
    throw new TypeError('remotes must be a non-empty array');
  }
  const remotes = config.remotes.map((remote, idx) => {
    if (!isPlainObject(remote)) {
      throw new TypeError(`remotes[${idx}] must be an object`);
    }
    const type = requireNonEmptyString(remote.type || 'streamable-http', `remotes[${idx}].type`);
    const url = requireNonEmptyString(remote.url, `remotes[${idx}].url`);
    if (!url.includes('{')) {
      assertSafePublicUrl(url, `remotes[${idx}].url`, { allowLocalhostHttp: false });
    } else if (!url.startsWith('https://')) {
      throw new TypeError(`remotes[${idx}].url template must use https://`);
    }
    return {
      type,
      url,
      ...(isPlainObject(remote.variables) ? { variables: remote.variables } : {}),
    };
  });

  return {
    $schema: SERVER_SCHEMA_URL,
    name,
    title,
    description,
    repository: {
      url: repoUrl,
      source: requireNonEmptyString(config.repository?.source || 'github', 'repository.source'),
    },
    version,
    websiteUrl,
    remotes,
  };
}

export function buildMcpbBundle(config) {
  if (!isPlainObject(config)) {
    throw new TypeError('config must be an object');
  }
  const id = requireNonEmptyString(config.id || config.name, 'id');
  const displayName = requireNonEmptyString(config.displayName || config.title, 'displayName');
  const version = requireNonEmptyString(config.version, 'version');
  const description = requireNonEmptyString(config.description, 'description');
  const authorName = requireNonEmptyString(config.author?.name || 'Colorado Startups', 'author.name');
  const tools = Array.isArray(config.tools) ? validateToolAnnotations(config.tools) : [];
  const homepage = config.homepage ? assertSafePublicUrl(config.homepage, 'homepage').toString() : undefined;
  const documentation = config.documentation ? assertSafePublicUrl(config.documentation, 'documentation').toString() : undefined;
  const mcpUrl = config.mcpUrl ? assertSafePublicUrl(config.mcpUrl, 'mcpUrl').toString() : undefined;

  const manifest = {
    manifest_version: '0.3',
    name: id,
    display_name: displayName,
    version,
    description,
    author: {
      name: authorName,
      ...(config.author?.url ? { url: assertSafePublicUrl(config.author.url, 'author.url').toString() } : {}),
    },
    ...(homepage ? { homepage } : {}),
    ...(documentation ? { documentation } : {}),
    license: requireNonEmptyString(config.license || 'Apache-2.0', 'license'),
    ...(isPlainObject(config.server) ? { server: config.server } : mcpUrl ? {
      server: {
        type: 'streamable-http',
        url: mcpUrl,
      },
    } : {}),
    ...(tools.length > 0 ? {
      tools: tools.map((t) => ({ name: t.name, title: t.annotations.title, description: t.description })),
    } : {}),
  };

  const entries = [{ path: 'manifest.json', content: jsonText(manifest) }];
  if (Array.isArray(config.files)) {
    for (const file of config.files) entries.push(file);
  }
  return {
    manifest,
    entries,
    zip: buildZip(entries),
  };
}

export function buildOpenAiPluginBundle(config) {
  if (!isPlainObject(config)) {
    throw new TypeError('config must be an object');
  }
  const id = requireNonEmptyString(config.id, 'id');
  const displayName = requireNonEmptyString(config.displayName || config.title, 'displayName');
  const shortDescription = requireNonEmptyString(config.shortDescription, 'shortDescription');
  const longDescription = requireNonEmptyString(config.longDescription || config.description || shortDescription, 'longDescription');
  const version = requireNonEmptyString(config.version, 'version');
  const websiteURL = assertSafePublicUrl(config.websiteURL || config.websiteUrl, 'websiteURL').toString();
  const supportURL = assertSafePublicUrl(config.supportURL, 'supportURL').toString();
  const privacyPolicyURL = assertSafePublicUrl(config.privacyPolicyURL, 'privacyPolicyURL').toString();
  const termsOfServiceURL = assertSafePublicUrl(config.termsOfServiceURL || config.termsUrl, 'termsOfServiceURL').toString();
  const mcpUrl = assertSafePublicUrl(config.mcpUrl, 'mcpUrl').toString();

  if (Array.isArray(config.tools)) {
    validateToolAnnotations(config.tools);
  }

  const pluginJson = {
    $schema: config.pluginSchema || 'https://agent-plugins.org/schemas/v1/plugin.schema.json',
    name: id,
    version,
    description: shortDescription,
    license: requireNonEmptyString(config.license || 'Apache-2.0', 'license'),
    extensions: {
      'com.openai': {
        interface: {
          displayName,
          shortDescription,
          longDescription,
          developerName: requireNonEmptyString(config.developerName || 'Colorado Startups', 'developerName'),
          category: requireNonEmptyString(config.category || 'Productivity', 'category'),
          capabilities: Array.isArray(config.capabilities) && config.capabilities.length > 0 ? config.capabilities : ['Interactive'],
          websiteURL,
          supportURL,
          privacyPolicyURL,
          termsOfServiceURL,
          ...(Array.isArray(config.defaultPrompt) ? { defaultPrompt: config.defaultPrompt } : {}),
          ...(config.composerIconPath ? { composerIcon: config.composerIconPath } : {}),
          ...(config.logoPath ? { logo: config.logoPath } : {}),
          ...(config.brandColor ? { brandColor: config.brandColor } : {}),
        },
      },
    },
  };

  const authMode = config.authType === 'oauth' ? { type: 'oauth' } : { type: 'none' };
  const mcpJson = {
    $schema: config.mcpSchema || 'https://agent-plugins.org/schemas/v1/mcp.schema.json',
    mcpServers: {
      [id]: {
        type: 'http',
        url: mcpUrl,
        extensions: {
          'com.openai': {
            auth: authMode,
          },
        },
      },
    },
  };

  const entries = [
    { path: 'plugin.json', content: jsonText(pluginJson) },
    { path: 'mcp.json', content: jsonText(mcpJson) },
  ];
  if (typeof config.skillMarkdown === 'string' && config.skillMarkdown.trim()) {
    entries.push({ path: `skills/${id}/SKILL.md`, content: config.skillMarkdown });
  }
  if (Array.isArray(config.assets)) {
    for (const asset of config.assets) entries.push(asset);
  }

  return {
    pluginJson,
    mcpJson,
    entries,
    zip: buildZip(entries),
  };
}

export function buildM365Bundle(config) {
  if (!isPlainObject(config)) {
    throw new TypeError('config must be an object');
  }
  const id = requireNonEmptyString(config.id, 'id');
  const appId = requireNonEmptyString(config.appId, 'appId');
  const name = requireNonEmptyString(config.name || config.title, 'name');
  const shortDescription = requireNonEmptyString(config.shortDescription, 'shortDescription');
  const longDescription = requireNonEmptyString(config.longDescription || shortDescription, 'longDescription');
  const version = requireNonEmptyString(config.version, 'version');
  const websiteUrl = assertSafePublicUrl(config.websiteUrl, 'websiteUrl').toString();
  const privacyUrl = assertSafePublicUrl(config.privacyUrl, 'privacyUrl').toString();
  const termsOfUseUrl = assertSafePublicUrl(config.termsOfUseUrl || config.termsUrl, 'termsOfUseUrl').toString();
  const mcpUrl = assertSafePublicUrl(config.mcpUrl, 'mcpUrl').toString();
  const tools = validateToolAnnotations(config.tools);
  const authMode = config.auth?.type === 'oauth' ? 'OAuthPluginVault' : 'None';

  const manifestJson = {
    $schema: 'https://developer.microsoft.com/en-us/json-schemas/teams/v1.19/MicrosoftTeams.schema.json',
    manifestVersion: '1.19',
    id: appId,
    version,
    developer: {
      name: requireNonEmptyString(config.developerName || 'Colorado Startups', 'developerName'),
      websiteUrl,
      privacyUrl,
      termsOfUseUrl,
    },
    name: { short: name.slice(0, 30), full: name },
    description: { short: shortDescription.slice(0, 80), full: longDescription.slice(0, 4000) },
    icons: {
      color: config.colorIcon || 'color.png',
      outline: config.outlineIcon || 'outline.png',
    },
    accentColor: config.accentColor || '#002868',
    copilotAgents: {
      declarativeAgents: [{ id, file: 'declarativeAgent.json' }],
    },
  };

  const declarativeAgentJson = {
    $schema: 'https://developer.microsoft.com/json-schemas/copilot/declarative-agent/v1.3/schema.json',
    version: 'v1.3',
    id,
    name,
    description: shortDescription,
    instructions: requireNonEmptyString(config.instructions || longDescription, 'instructions'),
    actions: [{ id: `${id}-mcp`, file: 'ai-plugin.json' }],
  };

  const aiPluginJson = {
    $schema: 'https://aka.ms/json-schemas/copilot-extensions/v2.2/plugin.schema.json',
    schema_version: 'v2.2',
    name_for_human: name,
    description_for_human: shortDescription,
    description_for_model: longDescription,
    namespace: id,
    functions: tools.map((t) => ({
      name: t.name,
      description: `${t.annotations.title}: ${t.description}`,
      parameters: t.inputSchema,
    })),
    runtimes: [
      {
        type: 'RemoteMCPServer',
        spec: { url: mcpUrl },
        auth: {
          type: authMode,
          ...(authMode === 'OAuthPluginVault' && config.auth?.referenceId ? { reference_id: config.auth.referenceId } : {}),
        },
        run_for_functions: tools.map((t) => t.name),
      },
    ],
  };

  const entries = [
    { path: 'manifest.json', content: jsonText(manifestJson) },
    { path: 'declarativeAgent.json', content: jsonText(declarativeAgentJson) },
    { path: 'ai-plugin.json', content: jsonText(aiPluginJson) },
  ];
  if (Array.isArray(config.assets)) {
    for (const asset of config.assets) entries.push(asset);
  }

  return {
    manifestJson,
    declarativeAgentJson,
    aiPluginJson,
    entries,
    zip: buildZip(entries),
  };
}

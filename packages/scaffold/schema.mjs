// SPDX-License-Identifier: Apache-2.0
// Character App Blueprint validator and starter archetype definitions.

import {
  AI_CLIENTS,
  DEFAULT_OSS_MODEL_IDS,
  PRC_EXCLUDED_TOKENS,
  validateOssModelList,
} from '../../registry/index.mjs';
import {
  validateWorkersAiModelId,
  WORKERS_AI_REGISTRY,
} from '../../registry/workers-ai.mjs';

const SLUG_RE = /^[a-z][a-z0-9-]{1,39}$/;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,47}$/;
const WORKERS_AI_BINDING_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
const ARTIFACTS_BINDING_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
const ARTIFACTS_NAMESPACE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/;
const RESERVED_GAME_TOOLS = new Set(['game_state', 'game_quests', 'game_guide', 'game_act']);
export const WORKERS_AI_TOOL_NAME = 'ai_assist';
const RESERVED_WORKERS_AI_TOOLS = new Set([WORKERS_AI_TOOL_NAME]);
const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EXPLICIT_WORKERS_AI_BLUEPRINTS = new WeakSet();
const EXPLICIT_ARTIFACTS_BLUEPRINTS = new WeakSet();

export function hasExplicitWorkersAiBlueprint(blueprint) {
  return Boolean(blueprint && EXPLICIT_WORKERS_AI_BLUEPRINTS.has(blueprint));
}

export function hasExplicitArtifactsBlueprint(blueprint) {
  return Boolean(blueprint && EXPLICIT_ARTIFACTS_BLUEPRINTS.has(blueprint));
}

const VALID_ARCHETYPE_IDS = new Set([
  'directory',
  'calendar',
  'community',
  'workflow',
  'custom',
]);

const DEFAULT_AI_CLIENT_IDS = Object.freeze(AI_CLIENTS.map((c) => c.id));
const VALID_AI_CLIENT_IDS = new Set(DEFAULT_AI_CLIENT_IDS);

export const STARTER_ARCHETYPES = Object.freeze({
  directory: Object.freeze({
    id: 'directory',
    label: 'Resource Directory & Atlas',
    summary: 'Verified A-to-Z corpus, Cloudflare static assets, stateless /mcp search, and completeness quests.',
    defaultTools: ['list_entries', 'search_entries'],
  }),
  calendar: Object.freeze({
    id: 'calendar',
    label: 'Topic & Region Calendar',
    summary: 'Multi-format feed harvester, noise filter, .ics export, and regional event /mcp tools.',
    defaultTools: ['list_events', 'search_events'],
  }),
  community: Object.freeze({
    id: 'community',
    label: 'Gamified Community Guild',
    summary: 'Tiers, trophies, D1/SQLite persistence, and read-only community discovery /mcp tools.',
    defaultTools: ['list_topics', 'get_member_progress'],
  }),
  workflow: Object.freeze({
    id: 'workflow',
    label: 'AI Assistant & Workflow Hub',
    summary: 'Human-in-the-loop approval gates, local sync vault, and multi-client MCP workflow tools.',
    defaultTools: ['list_workflows', 'preview_action'],
  }),
  custom: Object.freeze({
    id: 'custom',
    label: 'Custom Hero Agent App',
    summary: 'Minimal 5-step setup skeleton, base gaming dynamics, 3D .glb stage, and /mcp starter.',
    defaultTools: ['get_status', 'run_domain_check'],
  }),
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasForbiddenPunctuation(text) {
  return text.includes('\u2014') || text.includes(' \u2013 ');
}

function hasControlOrBidi(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f
      || (code >= 0x7f && code <= 0x9f)
      || code === 0x2028
      || code === 0x2029
      || (code >= 0x202a && code <= 0x202e)
      || (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

function checkCleanText(value, label, errors) {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${label} must be a non-empty string`);
    return '';
  }
  const trimmed = value.trim();
  if (hasControlOrBidi(trimmed)) {
    errors.push(`${label} must not contain control, newline, or bidi characters`);
  }
  if (hasForbiddenPunctuation(trimmed)) {
    errors.push(`${label} must not contain em dashes or spaced en dashes`);
  }
  const lowerWords = trimmed.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const w of lowerWords) {
    if (PRC_EXCLUDED_TOKENS.has(w)) {
      errors.push(`${label} references excluded PRC token "${w}"`);
    }
  }
  return trimmed;
}

function normalizeQuests(rawQuests, errors) {
  const source = Array.isArray(rawQuests) && rawQuests.length > 0
    ? rawQuests
    : [
        { id: 'q1-connect-ai', title: 'Connect AI Desktop', xp: 100 },
        { id: 'q2-seed-github', title: 'Create Private GitHub Repo', xp: 150 },
        { id: 'q3-deploy-edge', title: 'Deploy Free Cloudflare Worker', xp: 200 },
        { id: 'q4-verify-pair', title: 'Verify First Live MCP Call', xp: 250 },
      ];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < source.length; i += 1) {
    const q = source[i];
    if (!isPlainObject(q)) {
      errors.push(`quests[${i}] must be an object`);
      continue;
    }
    const id = checkCleanText(q.id, `quests[${i}].id`, errors);
    if (id && RESERVED_OBJECT_KEYS.has(id)) {
      errors.push(`quests[${i}].id "${id}" is reserved`);
    }
    const title = checkCleanText(q.title, `quests[${i}].title`, errors);
    const xp = Number(q.xp ?? 100);
    if (!Number.isFinite(xp) || xp < 0) {
      errors.push(`quests[${i}].xp must be a non-negative finite number`);
    }
    if (id && seen.has(id)) {
      errors.push(`duplicate quest id "${id}"`);
    }
    if (id) seen.add(id);
    out.push(Object.freeze({ id, title, xp }));
  }
  return Object.freeze(out);
}

function normalizeBossAudits(rawBosses, errors) {
  const source = Array.isArray(rawBosses) && rawBosses.length > 0
    ? rawBosses
    : [
        { id: 'siren-secrets', title: 'Siren of Secrets', shield: 'Shield 1: Clean Hull', category: 'secrets-csp', xp: 180 },
        { id: 'hydra-bloat', title: 'Hydra of Bloat', shield: 'Shield 2: Lean Rig', category: 'bundle-budget', xp: 260 },
        { id: 'kraken-edge', title: 'Kraken of Drift', shield: 'Shield 3: Zero-Card Edge', category: 'free-edge', xp: 320 },
        { id: 'warden-glb', title: 'Warden of Meshes', shield: 'Shield 4: 3D Stage Budget', category: 'glb-budget', xp: 400 },
        { id: 'titan-mcp', title: 'Titan of Specs', shield: 'Shield 5: MCP Conformance', category: 'mcp-conformance', xp: 500 },
      ];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < source.length; i += 1) {
    const b = source[i];
    if (!isPlainObject(b)) {
      errors.push(`bossAudits[${i}] must be an object`);
      continue;
    }
    const id = checkCleanText(b.id, `bossAudits[${i}].id`, errors);
    if (id && RESERVED_OBJECT_KEYS.has(id)) {
      errors.push(`bossAudits[${i}].id "${id}" is reserved`);
    }
    const title = checkCleanText(b.title, `bossAudits[${i}].title`, errors);
    const shield = checkCleanText(b.shield, `bossAudits[${i}].shield`, errors);
    const category = typeof b.category === 'string' && b.category.trim() ? b.category.trim() : 'general';
    const xp = Number(b.xp ?? 100);
    if (!Number.isFinite(xp) || xp < 0) {
      errors.push(`bossAudits[${i}].xp must be a non-negative finite number`);
    }
    if (id && seen.has(id)) {
      errors.push(`duplicate bossAudit id "${id}"`);
    }
    if (id) seen.add(id);
    out.push(Object.freeze({ id, title, shield, category, xp }));
  }
  return Object.freeze(out);
}

function isStrictPlainObject(value) {
  if (!isPlainObject(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizeWorkersAi(rawWorkersAi, errors) {
  const defaults = WORKERS_AI_REGISTRY.defaultModelIds;
  const resolved = {
    enabled: false,
    binding: 'AI',
    textModel: defaults.text,
    embeddingModel: defaults.embedding,
    imageModel: defaults.image,
    asrModel: defaults.speech,
  };

  if (rawWorkersAi === undefined) {
    return { explicit: false, config: Object.freeze(resolved) };
  }

  if (!isStrictPlainObject(rawWorkersAi)) {
    errors.push('workersAi must be a plain object');
    return { explicit: true, config: Object.freeze(resolved) };
  }

  for (const key of Object.getOwnPropertyNames(rawWorkersAi)) {
    if (RESERVED_OBJECT_KEYS.has(key)) {
      errors.push(`workersAi key "${key}" is reserved`);
    } else if (hasControlOrBidi(key)) {
      errors.push('workersAi keys must not contain control, newline, or bidi characters');
    }
  }

  if (rawWorkersAi.enabled !== undefined) {
    if (typeof rawWorkersAi.enabled !== 'boolean') {
      errors.push('workersAi.enabled must be a boolean');
    } else {
      resolved.enabled = rawWorkersAi.enabled;
    }
  }

  if (rawWorkersAi.binding !== undefined) {
    if (typeof rawWorkersAi.binding !== 'string') {
      errors.push('workersAi.binding must be a string matching ^[A-Z][A-Z0-9_]{0,31}$');
    } else if (hasControlOrBidi(rawWorkersAi.binding)) {
      errors.push('workersAi.binding must not contain control, newline, or bidi characters');
    } else {
      const trimmedBinding = rawWorkersAi.binding.trim();
      if (!WORKERS_AI_BINDING_RE.test(trimmedBinding) || RESERVED_OBJECT_KEYS.has(trimmedBinding)) {
        errors.push('workersAi.binding must match ^[A-Z][A-Z0-9_]{0,31}$');
      } else {
        resolved.binding = trimmedBinding;
      }
    }
  }

  const modelFields = [
    ['textModel', ['text', 'multimodal']],
    ['embeddingModel', ['embedding']],
    ['imageModel', ['image']],
    ['asrModel', ['speech']],
  ];
  for (const [field, allowedTasks] of modelFields) {
    const rawModel = rawWorkersAi[field];
    if (rawModel === undefined) continue;
    if (typeof rawModel !== 'string') {
      errors.push(`workersAi.${field} must be a non-empty string`);
      continue;
    }
    if (hasControlOrBidi(rawModel)) {
      errors.push(`workersAi.${field} must not contain control, newline, or bidi characters`);
      continue;
    }
    try {
      const entry = validateWorkersAiModelId(rawModel);
      if (!allowedTasks.includes(entry.task)) {
        errors.push(
          `workersAi.${field} model ${entry.id} has task "${entry.task}", expected ${allowedTasks.join(' or ')}`,
        );
      } else {
        resolved[field] = entry.id;
      }
    } catch (err) {
      errors.push(`workersAi.${field}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { explicit: true, config: Object.freeze(resolved) };
}

function normalizeArtifacts(rawArtifacts, errors) {
  const resolved = {
    enabled: false,
    binding: 'ARTIFACTS',
    namespace: 'default',
  };

  if (rawArtifacts === undefined) {
    return { explicit: false, config: Object.freeze(resolved) };
  }

  if (!isStrictPlainObject(rawArtifacts)) {
    errors.push('artifacts must be a plain object');
    return { explicit: true, config: Object.freeze(resolved) };
  }

  for (const key of Object.getOwnPropertyNames(rawArtifacts)) {
    if (RESERVED_OBJECT_KEYS.has(key)) {
      errors.push(`artifacts key "${key}" is reserved`);
    } else if (hasControlOrBidi(key)) {
      errors.push('artifacts keys must not contain control, newline, or bidi characters');
    }
  }

  if (rawArtifacts.enabled !== undefined) {
    if (typeof rawArtifacts.enabled !== 'boolean') {
      errors.push('artifacts.enabled must be a boolean');
    } else {
      resolved.enabled = rawArtifacts.enabled;
    }
  }

  if (rawArtifacts.binding !== undefined) {
    if (typeof rawArtifacts.binding !== 'string') {
      errors.push('artifacts.binding must be a string matching ^[A-Z][A-Z0-9_]{0,31}$');
    } else if (hasControlOrBidi(rawArtifacts.binding)) {
      errors.push('artifacts.binding must not contain control, newline, or bidi characters');
    } else {
      const trimmedBinding = rawArtifacts.binding.trim();
      if (!ARTIFACTS_BINDING_RE.test(trimmedBinding) || RESERVED_OBJECT_KEYS.has(trimmedBinding)) {
        errors.push('artifacts.binding must match ^[A-Z][A-Z0-9_]{0,31}$');
      } else {
        resolved.binding = trimmedBinding;
      }
    }
  }

  if (rawArtifacts.namespace !== undefined) {
    if (typeof rawArtifacts.namespace !== 'string') {
      errors.push('artifacts.namespace must be a string matching ^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$');
    } else if (hasControlOrBidi(rawArtifacts.namespace)) {
      errors.push('artifacts.namespace must not contain control, newline, or bidi characters');
    } else if (!ARTIFACTS_NAMESPACE_RE.test(rawArtifacts.namespace)) {
      errors.push('artifacts.namespace must be 2 to 63 chars starting alphanumeric using [a-zA-Z0-9._-]');
    } else {
      const lowerWords = rawArtifacts.namespace.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      for (const w of lowerWords) {
        if (PRC_EXCLUDED_TOKENS.has(w)) {
          errors.push(`artifacts.namespace references excluded PRC token "${w}"`);
        }
      }
      resolved.namespace = rawArtifacts.namespace;
    }
  }

  return { explicit: true, config: Object.freeze(resolved) };
}

/**
 * Validates and normalizes a Character App Blueprint.
 * Guarantees open-source defaults, AI disclosure, clean naming, and zero embedded secrets.
 */
export function validateBlueprint(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['blueprint must be an object'], blueprint: null };
  }

  const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : '';
  if (!SLUG_RE.test(id)) {
    errors.push('id must match ^[a-z][a-z0-9-]{1,39}$');
  } else {
    for (const part of id.split('-')) {
      if (PRC_EXCLUDED_TOKENS.has(part)) {
        errors.push(`id must not contain excluded PRC token "${part}"`);
      }
    }
  }

  const name = checkCleanText(input.name, 'name', errors);
  const pronunciation = typeof input.pronunciation === 'string' && input.pronunciation.trim()
    ? checkCleanText(input.pronunciation, 'pronunciation', errors)
    : id;
  const tagline = checkCleanText(input.tagline, 'tagline', errors);
  const disclosure = checkCleanText(input.disclosure, 'disclosure', errors);
  if (disclosure && !/ai/i.test(disclosure)) {
    errors.push('disclosure must explicitly note AI-powered behavior');
  }

  const archetype = typeof input.archetype === 'string' && input.archetype.trim()
    ? input.archetype.trim()
    : 'custom';
  if (!VALID_ARCHETYPE_IDS.has(archetype)) {
    errors.push(`archetype must be one of: ${[...VALID_ARCHETYPE_IDS].join(', ')}`);
  }

  const repoOwner = typeof input.repoOwner === 'string' && input.repoOwner.trim()
    ? input.repoOwner.trim()
    : 'example-org';
  if (!OWNER_RE.test(repoOwner)) {
    errors.push('repoOwner must be a valid GitHub owner handle');
  }

  const kitVersion = typeof input.kitVersion === 'string' && input.kitVersion.trim()
    ? input.kitVersion.trim()
    : '1.10.2';
  if (!SEMVER_RE.test(kitVersion)) {
    errors.push('kitVersion must match X.Y.Z semver');
  }
  let kitCommitSha = null;
  if (input.kitCommitSha !== undefined && input.kitCommitSha !== null) {
    if (typeof input.kitCommitSha !== 'string') {
      errors.push('kitCommitSha must be a 40-character lowercase hex SHA or null');
    } else {
      const trimmedKitSha = input.kitCommitSha.trim();
      if (trimmedKitSha) {
        if (!SHA40_RE.test(trimmedKitSha)) {
          errors.push('kitCommitSha must be a 40-character lowercase hex SHA');
        } else {
          kitCommitSha = trimmedKitSha;
        }
      }
    }
  }
  const engineCommitSha = typeof input.engineCommitSha === 'string' && input.engineCommitSha.trim()
    ? input.engineCommitSha.trim()
    : '0'.repeat(40);
  if (!SHA40_RE.test(engineCommitSha)) {
    errors.push('engineCommitSha must be a 40-character lowercase hex SHA');
  }

  let aiClients = DEFAULT_AI_CLIENT_IDS;
  if (input.aiClients !== undefined) {
    if (!Array.isArray(input.aiClients) || input.aiClients.length === 0) {
      errors.push('aiClients must be a non-empty array of registry client ids');
    } else {
      const cleaned = [];
      for (const clientId of input.aiClients) {
        if (typeof clientId !== 'string' || !VALID_AI_CLIENT_IDS.has(clientId)) {
          errors.push(`unknown or excluded aiClient id "${String(clientId)}"`);
        } else if (!cleaned.includes(clientId)) {
          cleaned.push(clientId);
        }
      }
      aiClients = Object.freeze(cleaned);
    }
  }

  const distRaw = isPlainObject(input.distribution) ? input.distribution : {};
  const linuxFree = distRaw.linuxFree !== false;
  const storeApp = distRaw.storeApp !== undefined
    ? distRaw.storeApp !== false
    : distRaw.storePro !== false;
  const storePriceUsd = Number(distRaw.storePriceUsd ?? 99);
  if (!linuxFree) {
    errors.push('distribution.linuxFree must remain true for open-source Linux support');
  }
  if (!Number.isFinite(storePriceUsd) || storePriceUsd < 0) {
    errors.push('distribution.storePriceUsd must be a non-negative finite number');
  }

  const rawPipelines = isPlainObject(input.assetPipelines) ? input.assetPipelines : {};
  if (rawPipelines.ossFirst === false) {
    errors.push('assetPipelines.ossFirst must remain true');
  }
  const paidRaw = isPlainObject(rawPipelines.optionalPaidAdapters) ? rawPipelines.optionalPaidAdapters : {};
  let requestedModels = DEFAULT_OSS_MODEL_IDS;
  if (rawPipelines.models !== undefined && !(Array.isArray(rawPipelines.models) && rawPipelines.models.length === 0)) {
    try {
      requestedModels = Object.freeze(validateOssModelList(rawPipelines.models).map((tool) => tool.id));
    } catch (err) {
      errors.push(`assetPipelines.models: ${err instanceof Error ? err.message : String(err)}`);
      requestedModels = Object.freeze([]);
    }
  }
  const assetPipelines = Object.freeze({
    ossFirst: true,
    models: requestedModels,
    optionalPaidAdapters: Object.freeze({
      meshy3d: Boolean(paidRaw.meshy3d),
      riveEditor: Boolean(paidRaw.riveEditor),
      elevenLabs: Boolean(paidRaw.elevenLabs),
      suno: Boolean(paidRaw.suno),
      briaFibo2: Boolean(paidRaw.briaFibo2),
    }),
  });

  const workersAiResult = normalizeWorkersAi(input.workersAi, errors);
  const artifactsResult = normalizeArtifacts(input.artifacts, errors);
  if (
    workersAiResult.config.enabled
    && artifactsResult.config.enabled
    && workersAiResult.config.binding === artifactsResult.config.binding
  ) {
    errors.push(`artifacts.binding "${artifactsResult.config.binding}" collides with workersAi.binding`);
  }

  let bundleIdPrefix = 'org.example';
  if (input.bundleIdPrefix !== undefined) {
    if (typeof input.bundleIdPrefix !== 'string' || !/^[a-z][a-z0-9.]+$/.test(input.bundleIdPrefix)) {
      errors.push('bundleIdPrefix must match ^[a-z][a-z0-9.]+$');
    } else {
      bundleIdPrefix = input.bundleIdPrefix;
    }
  }

  const quests = normalizeQuests(input.quests, errors);
  const bossAudits = normalizeBossAudits(input.bossAudits, errors);
  let domainTools;
  if (input.domainTools !== undefined) {
    if (!Array.isArray(input.domainTools) || input.domainTools.length === 0) {
      errors.push('domainTools must be a non-empty array of tool names');
      domainTools = Object.freeze([]);
    } else {
      const seenTools = new Set();
      const cleanedTools = [];
      for (const rawTool of input.domainTools) {
        const toolName = typeof rawTool === 'string' ? rawTool.trim() : '';
        if (!TOOL_NAME_RE.test(toolName)) {
          errors.push(`domainTool "${String(rawTool)}" must match ^[a-z][a-z0-9_]{1,47}$`);
        } else if (RESERVED_GAME_TOOLS.has(toolName)) {
          errors.push(`domainTool "${toolName}" collides with shared /game MCP tools`);
        } else if (workersAiResult.config.enabled && RESERVED_WORKERS_AI_TOOLS.has(toolName)) {
          errors.push(`domainTool "${toolName}" collides with built-in Workers AI tool when workersAi.enabled is true`);
        } else if (seenTools.has(toolName)) {
          errors.push(`duplicate domainTool "${toolName}"`);
        } else {
          seenTools.add(toolName);
          cleanedTools.push(toolName);
        }
      }
      domainTools = Object.freeze(cleanedTools);
    }
  } else {
    domainTools = STARTER_ARCHETYPES[archetype]?.defaultTools || Object.freeze(['get_status']);
  }

  if (errors.length > 0) {
    return { ok: false, errors, blueprint: null };
  }

  const blueprint = Object.freeze({
    id,
    name,
    pronunciation,
    tagline,
    disclosure,
    archetype,
    repoOwner,
    kitVersion,
    kitCommitSha,
    engineCommitSha,
    aiClients,
    distribution: Object.freeze({ linuxFree, storeApp, storePro: storeApp, storePriceUsd }),
    assetPipelines,
    workersAi: workersAiResult.config,
    artifacts: artifactsResult.config,
    quests,
    bossAudits,
    domainTools,
    bundleIdPrefix,
  });
  if (workersAiResult.explicit) {
    EXPLICIT_WORKERS_AI_BLUEPRINTS.add(blueprint);
  }
  if (artifactsResult.explicit) {
    EXPLICIT_ARTIFACTS_BLUEPRINTS.add(blueprint);
  }

  return {
    ok: true,
    errors: [],
    blueprint,
  };
}

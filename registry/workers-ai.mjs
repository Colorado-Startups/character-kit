// SPDX-License-Identifier: Apache-2.0
// Standalone Cloudflare Workers AI free-tier catalog (imports only ./workers-ai.json).

import workersAiData from './workers-ai.json' with { type: 'json' };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MODEL_ID_RE = /^@cf\/[a-z0-9-]+\/[a-z0-9._-]+$/;
const VALID_TASKS = new Set(['text', 'multimodal', 'embedding', 'image', 'speech']);
const REQUIRED_EXCLUDED_PREFIXES = Object.freeze(['@cf/qwen/', '@cf/deepseek-ai/', '@cf/baai/']);
const PRC_TOKENS = new Set([
  'baai',
  'baidu',
  'baichuan',
  'bigmodel',
  'bytedance',
  'deepseek',
  'doubao',
  'ernie',
  'glm',
  'inclusionai',
  'kimi',
  'lingyiwanwu',
  'minimax',
  'minimaxi',
  'moonshot',
  'qwen',
  'sensetime',
  'tencent',
  'zhipu',
  'zhipuai',
]);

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

function assertCleanText(value, label) {
  if (typeof value !== 'string' || !value.trim() || hasControlOrLoneSurrogate(value)) {
    throw new TypeError(`${label} must be a non-empty string without control characters or lone surrogates`);
  }
}

function isSafeHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.slice(0, 8).toLowerCase() !== 'https://' || hasControlOrLoneSurrogate(rawUrl)) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'cn' || host.endsWith('.cn')) {
    return false;
  }
  const hostParts = host.split(/[^a-z0-9]+/).filter(Boolean);
  return !hostParts.some((part) => PRC_TOKENS.has(part));
}

function hasExcludedWorkersAiPrefixOrToken(rawValue, excludedPrefixes = REQUIRED_EXCLUDED_PREFIXES) {
  const lower = String(rawValue || '').trim().toLowerCase();
  if (!lower) return true;
  for (const prefix of REQUIRED_EXCLUDED_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return true;
    }
  }
  for (const prefix of excludedPrefixes) {
    const cleanPrefix = String(prefix || '').trim().toLowerCase();
    if (cleanPrefix && lower.startsWith(cleanPrefix)) {
      return true;
    }
  }
  const parts = lower.split(/[^a-z0-9]+/).filter(Boolean);
  return parts.some((part) => PRC_TOKENS.has(part));
}

export const WORKERS_AI_REGISTRY = deepFreeze(cloneJsonValue(workersAiData));
export const WORKERS_AI_MODELS = WORKERS_AI_REGISTRY.models;

const MODEL_BY_ID = new Map();
for (const model of WORKERS_AI_MODELS) {
  MODEL_BY_ID.set(model.id.toLowerCase(), model);
}

/** Looks up a Cloudflare Workers AI free-tier catalog entry by model ID. */
export function getWorkersAiModel(id) {
  if (typeof id !== 'string') return null;
  const clean = id.trim().toLowerCase();
  if (!clean || hasControlOrLoneSurrogate(id)) return null;
  return MODEL_BY_ID.get(clean) || null;
}

/** Validates a Cloudflare Workers AI model ID against PRC exclusions and the free-tier catalog. */
export function validateWorkersAiModelId(id) {
  if (typeof id !== 'string') {
    throw new TypeError('Workers AI model ID must be a non-empty string');
  }
  const trimmed = id.trim();
  if (!trimmed || hasControlOrLoneSurrogate(id)) {
    throw new TypeError('Workers AI model ID must be a non-empty string without control characters or lone surrogates');
  }
  if (hasExcludedWorkersAiPrefixOrToken(trimmed, WORKERS_AI_REGISTRY.excludedPrefixes)) {
    throw new TypeError(`Excluded PRC Workers AI model ID: ${trimmed}`);
  }
  const model = getWorkersAiModel(trimmed);
  if (!model) {
    throw new TypeError(`Unknown Workers AI catalog model ID: ${trimmed}`);
  }
  return model;
}

/** Validates the Workers AI catalog structure, free-tier caps, and non-PRC prefix rules. */
export function validateWorkersAiRegistry(registry = WORKERS_AI_REGISTRY) {
  if (!isPlainObject(registry)) {
    throw new TypeError('Workers AI registry must be an object');
  }
  assertCleanText(registry.schemaVersion, 'Workers AI schemaVersion');
  if (typeof registry.checkedAt !== 'string' || !DATE_RE.test(registry.checkedAt)) {
    throw new TypeError('Workers AI checkedAt must use YYYY-MM-DD');
  }
  if (registry.provider !== 'cloudflare-workers-ai') {
    throw new TypeError(`Invalid Workers AI provider: ${registry.provider}`);
  }
  if (!isPlainObject(registry.freeTier)) {
    throw new TypeError('Workers AI freeTier must be an object');
  }
  if (registry.freeTier.neuronsPerDay !== 10000) {
    throw new TypeError('Workers AI freeTier.neuronsPerDay must be 10000');
  }
  if (registry.freeTier.resetUtc !== '00:00') {
    throw new TypeError('Workers AI freeTier.resetUtc must be 00:00');
  }
  if (registry.freeTier.quotaExhaustedStatus !== 429) {
    throw new TypeError('Workers AI freeTier.quotaExhaustedStatus must be 429');
  }
  if (registry.freeTier.costUsd !== 0) {
    throw new TypeError('Workers AI freeTier.costUsd must be 0');
  }
  if (!isSafeHttpsUrl(registry.freeTier.docUrl)) {
    throw new TypeError('Workers AI freeTier.docUrl must be a safe non-PRC https:// URL');
  }
  if (!Array.isArray(registry.excludedPrefixes) || registry.excludedPrefixes.length === 0) {
    throw new TypeError('Workers AI excludedPrefixes must be a non-empty array');
  }
  for (const requiredPrefix of REQUIRED_EXCLUDED_PREFIXES) {
    if (!registry.excludedPrefixes.includes(requiredPrefix)) {
      throw new TypeError(`Workers AI excludedPrefixes missing required prefix: ${requiredPrefix}`);
    }
  }
  if (!Array.isArray(registry.models) || registry.models.length === 0) {
    throw new TypeError('Workers AI models must be a non-empty array');
  }

  const byId = new Map();
  for (const model of registry.models) {
    if (!isPlainObject(model) || typeof model.id !== 'string') {
      throw new TypeError(`Invalid Workers AI model entry: ${model?.id}`);
    }
    const cleanId = model.id.trim().toLowerCase();
    if (!MODEL_ID_RE.test(cleanId) || cleanId.includes('..')) {
      throw new TypeError(`Invalid Workers AI model ID format: ${model.id}`);
    }
    if (
      hasExcludedWorkersAiPrefixOrToken(cleanId, registry.excludedPrefixes) ||
      hasExcludedWorkersAiPrefixOrToken(model.name, registry.excludedPrefixes)
    ) {
      throw new TypeError(`Workers AI model violates non-PRC guardrail: ${model.id}`);
    }
    if (byId.has(cleanId)) {
      throw new TypeError(`Duplicate Workers AI model ID: ${model.id}`);
    }
    if (!VALID_TASKS.has(model.task)) {
      throw new TypeError(`Workers AI model ${model.id} has invalid task: ${model.task}`);
    }
    assertCleanText(model.name, `Workers AI model ${model.id} name`);
    assertCleanText(model.license, `Workers AI model ${model.id} license`);
    assertCleanText(model.summary, `Workers AI model ${model.id} summary`);
    if (model.freeTier !== true || model.costUsd !== 0 || model.commercialUse !== true) {
      throw new TypeError(`Workers AI model ${model.id} must have freeTier: true, costUsd: 0, commercialUse: true`);
    }
    if (typeof model.checkedAt !== 'string' || !DATE_RE.test(model.checkedAt)) {
      throw new TypeError(`Workers AI model ${model.id} checkedAt must use YYYY-MM-DD`);
    }
    if (!isSafeHttpsUrl(model.docUrl)) {
      throw new TypeError(`Workers AI model ${model.id} docUrl must be a safe non-PRC https:// URL`);
    }
    byId.set(cleanId, model);
  }

  if (!isPlainObject(registry.defaultModelIds)) {
    throw new TypeError('Workers AI defaultModelIds must be an object');
  }
  for (const [task, modelId] of Object.entries(registry.defaultModelIds)) {
    if (!VALID_TASKS.has(task)) {
      throw new TypeError(`Workers AI defaultModelIds has invalid task key: ${task}`);
    }
    if (typeof modelId !== 'string') {
      throw new TypeError(`Workers AI defaultModelIds.${task} must be a string`);
    }
    const resolved = byId.get(modelId.trim().toLowerCase());
    if (!resolved || resolved.task !== task) {
      throw new TypeError(`Workers AI defaultModelIds.${task} references unknown or mismatched model: ${modelId}`);
    }
  }

  return {
    modelCount: registry.models.length,
    checkedAt: registry.checkedAt,
    freeNeuronsPerDay: registry.freeTier.neuronsPerDay,
  };
}

// SPDX-License-Identifier: Apache-2.0
// Pure portable ESM facade re-exporting @colorado-startups/ai-application-connectors/registry
// alongside Hero Agent registry/oss-stack.json (Cloudflare Workers, webviews, and Node >=24).

import {
  isAllowedAiClient,
  isBlockedPrcHost,
} from '@colorado-startups/ai-application-connectors/registry';
import ossStackData from './oss-stack.json' with { type: 'json' };

export * from '@colorado-startups/ai-application-connectors/registry';

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const OSS_TOOL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UNSAFE_CLI_CHARS = new Set(['`', '$', '\\', ';', '|', '&', '<', '>', '(', ')', '{', '}', '!', '*', '?', '"', "'", '\r', '\n', '\t', ' ']);
const UNSAFE_URI_CHARS = new Set(['`', '$', '\\', ';', '|', '<', '>', '{', '}', '"', "'", ' ']);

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

function hasUnsafeCliOrControlChars(text) {
  if (hasControlOrLoneSurrogate(text)) return true;
  for (let i = 0; i < text.length; i += 1) {
    if (UNSAFE_CLI_CHARS.has(text[i])) {
      return true;
    }
  }
  return false;
}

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

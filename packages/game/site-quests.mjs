// SPDX-License-Identifier: Apache-2.0
// Declarative site quest catalog validator, SHA-256 email-bound guest localStorage
// sync helper, and ML-DSA-65 (FIPS 204) signed cross-character quest-evidence verifier.
// Pure Web Standards ESM: zero node:* imports and zero third-party dependencies.

export const SITE_QUEST_SCHEMA_ID = 'colorado-startups.site-quests/v1';
export const SITE_QUEST_VERIFICATION_MODES = Object.freeze([
  'self_report',
  'server_action',
  'signed_evidence',
]);
export const DEFAULT_GUEST_QUESTS_STORAGE_KEY = 'site_quests_v1';
export const DEFAULT_MAX_BOUND_IDENTITIES = 5;

export const QUEST_EVIDENCE_TOKEN_TYPE = 'site_quest_evidence/v1';
export const QUEST_EVIDENCE_TOKEN_VERSION = 'v2';
export const ML_DSA_65_ALGORITHM = 'ML-DSA-65';
export const ML_DSA_65_SEED_BYTES = 32;
export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
export const DEFAULT_EVIDENCE_TTL_SECONDS = 300;
export const DEFAULT_MAX_EVIDENCE_LIFETIME_SECONDS = 3600;
export const DEFAULT_EVIDENCE_CLOCK_SKEW_SECONDS = 30;
export const DEFAULT_MAX_EVIDENCE_BYTES = 16_384;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const STORAGE_KEY_RE = /^[a-z0-9_.-]{1,64}$/;
const QUEST_ID_RE = /^[a-z][a-z0-9_]{1,63}$/;
const CATEGORY_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const KEEPER_SLUG_RE = /^[a-z][a-z0-9-]{0,63}$/;
const ANCHOR_RE = /^#[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const ISSUER_PATTERN_RE = /^[a-z][a-z0-9._:-]{0,127}$/;
const KID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;
const HEX_SHA256_RE = /^[0-9a-f]{64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_OR_WS_RE = /[\s\u0000-\u001f\u007f]/;

const TOP_LEVEL_KEYS = new Set(['schema', 'version', 'storageKey', 'quests']);
const QUEST_KEYS = new Set([
  'id',
  'title',
  'description',
  'category',
  'keeper',
  'keeperSlug',
  'href',
  'anchor',
  'verification',
  'guestSyncable',
  'optional',
  'xp',
  'evidenceIssuers',
]);
const VERIFICATION_SET = new Set(SITE_QUEST_VERIFICATION_MODES);

const MAX_QUESTS = 256;
const MAX_TITLE_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_KEEPER_LENGTH = 64;
const MAX_HREF_LENGTH = 300;
const MAX_XP = 100_000;
const MAX_ISSUERS = 16;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_AUDIENCE_ITEMS = 16;
const MAX_EVIDENCE_LENGTH = 512;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasUnsafeKeyRecursive(root) {
  const visited = new WeakSet();
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    for (const key of Object.keys(current)) {
      if (UNSAFE_KEYS.has(key)) return true;
      stack.push(current[key]);
    }
  }
  return false;
}

function isSafeQuestHref(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_HREF_LENGTH) {
    return false;
  }
  if (CONTROL_OR_WS_RE.test(value)) return false;
  if (value.startsWith('/')) {
    if (value.startsWith('//') || value.startsWith('/\\')) return false;
    return true;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function isValidIdentifier(value) {
  return (
    typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_IDENTIFIER_LENGTH
    && value.trim() === value
    && !CONTROL_OR_WS_RE.test(value)
  );
}

function toOwnedBytes(bytes) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function base64UrlToBytes(input) {
  if (typeof input !== 'string' || !BASE64URL_RE.test(input) || input.length % 4 === 1) {
    return null;
  }
  const padded = input.replaceAll('-', '+').replaceAll('_', '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  try {
    const binary = atob(padded + '='.repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (bytesToBase64Url(bytes) !== input) return null;
    return bytes;
  } catch {
    return null;
  }
}

function decodeKeyInput(input) {
  if (typeof input === 'string') {
    const decoded = base64UrlToBytes(input);
    if (!decoded) {
      throw new TypeError('Invalid canonical base64url key input');
    }
    return decoded;
  }
  if (input instanceof Uint8Array) {
    return toOwnedBytes(input);
  }
  throw new TypeError('Key input must be a base64url string or Uint8Array');
}

function generateJti() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

function parseAudienceValue(value) {
  if (isValidIdentifier(value)) return value;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_AUDIENCE_ITEMS) {
    return null;
  }
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (!isValidIdentifier(item)) return null;
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function parseExpectedList(expected) {
  if (typeof expected === 'string') {
    return isValidIdentifier(expected) ? [expected] : null;
  }
  if (!Array.isArray(expected) || expected.length === 0) {
    return null;
  }
  const out = [];
  for (const item of expected) {
    if (!isValidIdentifier(item)) return null;
    out.push(item);
  }
  return out;
}

function matchesAudience(aud, expectedList) {
  if (typeof aud === 'string') return expectedList.includes(aud);
  if (Array.isArray(aud)) {
    return aud.some((entry) => typeof entry === 'string' && expectedList.includes(entry));
  }
  return false;
}

function failEvidence(code, message) {
  return { ok: false, code, message };
}

// ---------------------------------------------------------------------------
// 1. Declarative Site Quest Catalog Validator & Engine
// ---------------------------------------------------------------------------

export function validateSiteQuestCatalog(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, catalog: null, errors: ['catalog must be a plain object'] };
  }
  if (hasUnsafeKeyRecursive(input)) {
    return { ok: false, catalog: null, errors: ['catalog contains forbidden prototype key'] };
  }

  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      errors.push(`unknown top-level property: ${key}`);
    }
  }

  if (input.schema !== SITE_QUEST_SCHEMA_ID) {
    errors.push(`schema must equal "${SITE_QUEST_SCHEMA_ID}"`);
  }
  if (input.version !== 1) {
    errors.push('version must equal integer 1');
  }

  let storageKey = DEFAULT_GUEST_QUESTS_STORAGE_KEY;
  if (input.storageKey !== undefined) {
    if (typeof input.storageKey !== 'string' || !STORAGE_KEY_RE.test(input.storageKey)) {
      errors.push('storageKey must match /^[a-z0-9_.-]{1,64}$/');
    } else {
      storageKey = input.storageKey;
    }
  }

  const normalizedQuests = [];
  const seenIds = new Set();

  if (!Array.isArray(input.quests)) {
    errors.push('quests must be an array');
  } else if (input.quests.length === 0) {
    errors.push('quests must contain at least 1 entry');
  } else if (input.quests.length > MAX_QUESTS) {
    errors.push(`quests must contain at most ${MAX_QUESTS} entries`);
  } else {
    for (let i = 0; i < input.quests.length; i += 1) {
      const raw = input.quests[i];
      const prefix = `quests[${i}]`;
      if (!isPlainObject(raw)) {
        errors.push(`${prefix} must be a plain object`);
        continue;
      }

      for (const key of Object.keys(raw)) {
        if (!QUEST_KEYS.has(key)) {
          errors.push(`${prefix} has unknown property: ${key}`);
        }
      }

      const idOk = typeof raw.id === 'string' && QUEST_ID_RE.test(raw.id);
      if (!idOk) {
        errors.push(`${prefix}.id must match /^[a-z][a-z0-9_]{1,63}$/`);
      } else if (seenIds.has(raw.id)) {
        errors.push(`${prefix}.id duplicates quest "${raw.id}"`);
      } else {
        seenIds.add(raw.id);
      }

      const titleOk =
        typeof raw.title === 'string'
        && raw.title.trim().length > 0
        && raw.title.length <= MAX_TITLE_LENGTH
        && !CONTROL_RE.test(raw.title);
      if (!titleOk) {
        errors.push(`${prefix}.title must be a non-empty string up to ${MAX_TITLE_LENGTH} characters`);
      }

      const descOk =
        typeof raw.description === 'string'
        && raw.description.trim().length > 0
        && raw.description.length <= MAX_DESCRIPTION_LENGTH
        && !CONTROL_RE.test(raw.description);
      if (!descOk) {
        errors.push(`${prefix}.description must be a non-empty string up to ${MAX_DESCRIPTION_LENGTH} characters`);
      }

      const categoryOk = typeof raw.category === 'string' && CATEGORY_RE.test(raw.category);
      if (!categoryOk) {
        errors.push(`${prefix}.category must match /^[a-z][a-z0-9_-]{1,63}$/`);
      }

      const keeperOk =
        typeof raw.keeper === 'string'
        && raw.keeper.trim().length > 0
        && raw.keeper.length <= MAX_KEEPER_LENGTH
        && !CONTROL_RE.test(raw.keeper);
      if (!keeperOk) {
        errors.push(`${prefix}.keeper must be a non-empty string up to ${MAX_KEEPER_LENGTH} characters`);
      }

      if (raw.keeperSlug !== undefined && (typeof raw.keeperSlug !== 'string' || !KEEPER_SLUG_RE.test(raw.keeperSlug))) {
        errors.push(`${prefix}.keeperSlug must match /^[a-z][a-z0-9-]{0,63}$/`);
      }

      if (!isSafeQuestHref(raw.href)) {
        errors.push(`${prefix}.href must be a safe relative path or https URL`);
      }

      if (raw.anchor !== undefined && (typeof raw.anchor !== 'string' || !ANCHOR_RE.test(raw.anchor))) {
        errors.push(`${prefix}.anchor must match /^#[A-Za-z][A-Za-z0-9_-]{0,63}$/`);
      }

      if (typeof raw.verification !== 'string' || !VERIFICATION_SET.has(raw.verification)) {
        errors.push(`${prefix}.verification must be one of: ${SITE_QUEST_VERIFICATION_MODES.join(', ')}`);
      }

      if (raw.guestSyncable !== undefined && typeof raw.guestSyncable !== 'boolean') {
        errors.push(`${prefix}.guestSyncable must be a boolean`);
      }

      if (raw.optional !== undefined && typeof raw.optional !== 'boolean') {
        errors.push(`${prefix}.optional must be a boolean`);
      }

      let xp = 0;
      if (raw.xp !== undefined) {
        if (!Number.isInteger(raw.xp) || raw.xp < 0 || raw.xp > MAX_XP) {
          errors.push(`${prefix}.xp must be an integer between 0 and ${MAX_XP}`);
        } else {
          xp = raw.xp;
        }
      }

      let evidenceIssuers;
      if (raw.evidenceIssuers !== undefined) {
        if (
          !Array.isArray(raw.evidenceIssuers)
          || raw.evidenceIssuers.length === 0
          || raw.evidenceIssuers.length > MAX_ISSUERS
        ) {
          errors.push(`${prefix}.evidenceIssuers must be a non-empty array of up to ${MAX_ISSUERS} issuer strings`);
        } else {
          const seenIssuers = new Set();
          const cleanedIssuers = [];
          for (let j = 0; j < raw.evidenceIssuers.length; j += 1) {
            const issuer = raw.evidenceIssuers[j];
            if (typeof issuer !== 'string' || !ISSUER_PATTERN_RE.test(issuer)) {
              errors.push(`${prefix}.evidenceIssuers[${j}] must match /^[a-z][a-z0-9._:-]{0,127}$/`);
            } else if (seenIssuers.has(issuer)) {
              errors.push(`${prefix}.evidenceIssuers[${j}] duplicates "${issuer}"`);
            } else {
              seenIssuers.add(issuer);
              cleanedIssuers.push(issuer);
            }
          }
          evidenceIssuers = Object.freeze(cleanedIssuers);
        }
      }

      if (errors.length === 0) {
        const entry = {
          id: raw.id,
          title: raw.title,
          description: raw.description,
          category: raw.category,
          keeper: raw.keeper,
          ...(raw.keeperSlug !== undefined ? { keeperSlug: raw.keeperSlug } : {}),
          href: raw.href,
          ...(raw.anchor !== undefined ? { anchor: raw.anchor } : {}),
          verification: raw.verification,
          guestSyncable: raw.guestSyncable ?? true,
          optional: raw.optional ?? false,
          xp,
          ...(evidenceIssuers !== undefined ? { evidenceIssuers } : {}),
        };
        normalizedQuests.push(Object.freeze(entry));
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, catalog: null, errors };
  }

  const catalog = Object.freeze({
    schema: SITE_QUEST_SCHEMA_ID,
    version: 1,
    storageKey,
    quests: Object.freeze(normalizedQuests),
  });
  return { ok: true, catalog, errors: [] };
}

export function createSiteQuestCatalog(input) {
  const result = validateSiteQuestCatalog(input);
  if (!result.ok) {
    throw new TypeError(`Invalid site quest catalog: ${result.errors.join('; ')}`);
  }
  const { catalog } = result;
  const byId = new Map();
  const ids = [];
  const syncableIds = [];
  const requiredQuests = [];
  const optionalQuests = [];

  for (const quest of catalog.quests) {
    byId.set(quest.id, quest);
    ids.push(quest.id);
    if (quest.guestSyncable) syncableIds.push(quest.id);
    if (quest.optional) {
      optionalQuests.push(quest);
    } else {
      requiredQuests.push(quest);
    }
  }

  const frozenIds = Object.freeze(ids);
  const frozenSyncableIds = Object.freeze(syncableIds);
  const frozenRequired = Object.freeze(requiredQuests);
  const frozenOptional = Object.freeze(optionalQuests);
  const validSet = new Set(ids);
  const syncableSet = new Set(syncableIds);

  return Object.freeze({
    schema: catalog.schema,
    version: catalog.version,
    storageKey: catalog.storageKey,
    quests: catalog.quests,
    ids: frozenIds,
    syncableIds: frozenSyncableIds,
    requiredQuests: frozenRequired,
    optionalQuests: frozenOptional,
    isValidQuestId(value) {
      return typeof value === 'string' && validSet.has(value);
    },
    isSyncableQuestId(value) {
      return typeof value === 'string' && syncableSet.has(value);
    },
    getQuest(id) {
      return typeof id === 'string' ? byId.get(id) : undefined;
    },
    byCategory(category) {
      if (typeof category !== 'string') return Object.freeze([]);
      return Object.freeze(catalog.quests.filter((quest) => quest.category === category));
    },
    byKeeper(keeper) {
      if (typeof keeper !== 'string') return Object.freeze([]);
      return Object.freeze(
        catalog.quests.filter((quest) => quest.keeper === keeper || quest.keeperSlug === keeper),
      );
    },
  });
}

// ---------------------------------------------------------------------------
// 2. SHA-256 Email-Bound Guest localStorage Sync Helper
// ---------------------------------------------------------------------------

export async function hashEmailForGuestQuests(email) {
  if (typeof email !== 'string') return null;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const digest = await subtle.digest('SHA-256', textEncoder.encode(normalized));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

function getBrowserLocalStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors (private browsing / sandboxed iframes).
  }
  return null;
}

export function createGuestQuestStore(options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('createGuestQuestStore expects an options object');
  }

  let syncableSource;
  let storageKey = options.storageKey;
  if (options.catalog !== undefined) {
    const catalog = options.catalog;
    if (!catalog || !Array.isArray(catalog.syncableIds)) {
      throw new TypeError('options.catalog must be a site quest catalog created by createSiteQuestCatalog');
    }
    syncableSource = catalog.syncableIds;
    if (storageKey === undefined) storageKey = catalog.storageKey;
  } else if (Array.isArray(options.validQuestIds)) {
    syncableSource = options.validQuestIds;
  } else {
    throw new TypeError('createGuestQuestStore requires options.catalog or options.validQuestIds');
  }

  if (storageKey === undefined) {
    storageKey = DEFAULT_GUEST_QUESTS_STORAGE_KEY;
  }
  if (typeof storageKey !== 'string' || !STORAGE_KEY_RE.test(storageKey)) {
    throw new TypeError('storageKey must match /^[a-z0-9_.-]{1,64}$/');
  }

  const maxBoundIdentities = options.maxBoundIdentities ?? DEFAULT_MAX_BOUND_IDENTITIES;
  if (!Number.isInteger(maxBoundIdentities) || maxBoundIdentities < 1 || maxBoundIdentities > 50) {
    throw new TypeError('maxBoundIdentities must be an integer between 1 and 50');
  }

  const dedupedSyncable = [];
  const syncableSet = new Set();
  for (const id of syncableSource) {
    if (typeof id === 'string' && id.length > 0 && !syncableSet.has(id)) {
      syncableSet.add(id);
      dedupedSyncable.push(id);
    }
  }
  const syncableQuestIds = Object.freeze(dedupedSyncable);
  const resolveDefaultStorage =
    typeof options.defaultStorage === 'function'
      ? options.defaultStorage
      : () => (options.defaultStorage === undefined ? getBrowserLocalStorage() : options.defaultStorage);

  function isSyncableQuestId(id) {
    return typeof id === 'string' && syncableSet.has(id);
  }

  function normalizeQuestList(ids) {
    const out = [];
    const seen = new Set();
    for (const item of ids) {
      if (typeof item === 'string' && isSyncableQuestId(item) && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
    return out;
  }

  function sanitizeBoundMap(value) {
    if (!isPlainObject(value) || hasUnsafeKeyRecursive(value)) return {};
    const map = {};
    for (const [key, ids] of Object.entries(value)) {
      if (HEX_SHA256_RE.test(key) && Array.isArray(ids)) {
        const cleaned = normalizeQuestList(ids);
        if (cleaned.length > 0) map[key] = cleaned;
      }
    }
    const entries = Object.entries(map).slice(-maxBoundIdentities);
    const capped = {};
    for (const [key, ids] of entries) capped[key] = ids;
    return capped;
  }

  function readRecord(storage) {
    const store = storage === undefined ? resolveDefaultStorage() : storage;
    if (!store) return { unbound: [], bound: {} };
    let raw = null;
    try {
      raw = store.getItem(storageKey);
    } catch {
      return { unbound: [], bound: {} };
    }
    if (!raw) return { unbound: [], bound: {} };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { unbound: [], bound: {} };
    }
    if (Array.isArray(parsed)) {
      return { unbound: normalizeQuestList(parsed), bound: {} };
    }
    if (!isPlainObject(parsed)) {
      return { unbound: [], bound: {} };
    }
    return {
      unbound: Array.isArray(parsed.unbound) ? normalizeQuestList(parsed.unbound) : [],
      bound: sanitizeBoundMap(parsed.bound),
    };
  }

  function writeRecord(record, storage) {
    const store = storage === undefined ? resolveDefaultStorage() : storage;
    if (!store) return false;
    const unbound = normalizeQuestList(record.unbound);
    const bound = sanitizeBoundMap(record.bound);
    try {
      if (unbound.length === 0 && Object.keys(bound).length === 0) {
        store.removeItem(storageKey);
      } else {
        store.setItem(storageKey, JSON.stringify({ unbound, bound }));
      }
      return true;
    } catch {
      return false;
    }
  }

  function readGuestQuests(storage) {
    return readRecord(storage).unbound;
  }

  function persistGuestQuest(questId, storage) {
    const record = readRecord(storage);
    if (!isSyncableQuestId(questId)) return { quests: record.unbound, persisted: false };
    const nextUnbound = record.unbound.includes(questId) ? record.unbound : [...record.unbound, questId];
    const persisted = writeRecord({ unbound: nextUnbound, bound: record.bound }, storage);
    return { quests: nextUnbound, persisted };
  }

  function saveGuestQuest(questId, storage) {
    return persistGuestQuest(questId, storage).quests;
  }

  function removeGuestQuests(questIds, storage) {
    const drop = new Set(questIds);
    const record = readRecord(storage);
    const nextUnbound = record.unbound.filter((id) => !drop.has(id));
    if (nextUnbound.length === record.unbound.length) return record.unbound;
    writeRecord({ unbound: nextUnbound, bound: record.bound }, storage);
    return nextUnbound;
  }

  async function bindGuestQuestsToEmail(email, questIds, storage) {
    const validIds = normalizeQuestList(questIds);
    if (validIds.length === 0) return true;

    const hash = await hashEmailForGuestQuests(email);
    // Re-read after awaiting digest so concurrent saveGuestQuest calls are preserved.
    const record = readRecord(storage);
    const validSet = new Set(validIds);
    const nextUnbound = record.unbound.filter((id) => !validSet.has(id));

    if (hash) {
      const merged = normalizeQuestList([...(record.bound[hash] ?? []), ...validIds]);
      const nextBound = { ...record.bound };
      delete nextBound[hash];
      nextBound[hash] = merged;

      if (writeRecord({ unbound: nextUnbound, bound: nextBound }, storage)) {
        return true;
      }
      if (Object.keys(nextBound).length > 1) {
        if (writeRecord({ unbound: nextUnbound, bound: { [hash]: merged } }, storage)) {
          return true;
        }
      }
    }

    // Binding failed (missing WebCrypto or quota exhausted): best-effort drop from unbound
    // so another account signing in on this browser never replays them.
    if (nextUnbound.length !== record.unbound.length) {
      writeRecord({ unbound: nextUnbound, bound: record.bound }, storage);
    }
    return false;
  }

  function clearGuestQuests(storage) {
    writeRecord({ unbound: [], bound: {} }, storage);
  }

  async function syncGuestQuestsToAccount(deps = {}) {
    const record = readRecord(deps.storage);
    const emailHash = deps.email ? await hashEmailForGuestQuests(deps.email) : null;
    const boundForEmail = emailHash ? (record.bound[emailHash] ?? []) : [];
    const pending = normalizeQuestList([...record.unbound, ...boundForEmail]);

    if (pending.length === 0) return { synced: [], failed: [] };

    if (deps.isAuthenticated === false) {
      return { synced: [], failed: [] };
    }

    const completeFn = typeof deps.completeQuest === 'function' ? deps.completeQuest : null;
    const fetchFn = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
    const endpoint = typeof deps.endpoint === 'string' && deps.endpoint.trim()
      ? deps.endpoint.trim()
      : '/api/quests/complete';

    if (!completeFn && !fetchFn) {
      return { synced: [], failed: [...pending] };
    }

    const synced = [];
    const dropIds = [];
    const failed = [];
    let unauthorized = false;

    for (let i = 0; i < pending.length; i += 1) {
      const questId = pending[i];
      let status;
      try {
        if (completeFn) {
          const outcome = await completeFn(questId);
          status = typeof outcome === 'number' ? outcome : (outcome?.status ?? (outcome?.ok ? 200 : 500));
        } else {
          const res = await fetchFn(endpoint, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ quest_id: questId }),
          });
          status = res.status;
        }
      } catch {
        failed.push(questId);
        continue;
      }

      if (status >= 200 && status < 300) {
        synced.push(questId);
        dropIds.push(questId);
      } else if (status === 400) {
        dropIds.push(questId);
      } else if (status === 401) {
        unauthorized = true;
        failed.push(...pending.slice(i));
        break;
      } else {
        failed.push(questId);
      }
    }

    if (dropIds.length > 0) {
      const dropSet = new Set(dropIds);
      const latest = readRecord(deps.storage);
      const nextUnbound = latest.unbound.filter((id) => !dropSet.has(id));
      const nextBound = { ...latest.bound };
      if (emailHash && nextBound[emailHash]) {
        const remaining = nextBound[emailHash].filter((id) => !dropSet.has(id));
        if (remaining.length === 0) {
          delete nextBound[emailHash];
        } else {
          nextBound[emailHash] = remaining;
        }
      }
      writeRecord({ unbound: nextUnbound, bound: nextBound }, deps.storage);
    }

    return unauthorized ? { synced, failed, unauthorized: true } : { synced, failed };
  }

  return Object.freeze({
    storageKey,
    syncableQuestIds,
    isSyncableQuestId,
    readGuestQuests,
    persistGuestQuest,
    saveGuestQuest,
    removeGuestQuests,
    bindGuestQuestsToEmail,
    clearGuestQuests,
    syncGuestQuestsToAccount,
  });
}

// ---------------------------------------------------------------------------
// 3. ML-DSA-65 (FIPS 204) Signed Cross-Character Quest-Evidence Engine
// ---------------------------------------------------------------------------

export function isMlDsa65Supported() {
  const ctor = globalThis.SubtleCrypto;
  if (typeof ctor?.supports === 'function') {
    try {
      return (
        ctor.supports('sign', ML_DSA_65_ALGORITHM)
        && ctor.supports('verify', ML_DSA_65_ALGORITHM)
      );
    } catch {
      return false;
    }
  }
  return false;
}

function assertMlDsa65Supported() {
  if (!isMlDsa65Supported()) {
    throw new Error(
      `WebCrypto ${ML_DSA_65_ALGORITHM} is unavailable in this runtime. Enable webcrypto_modern_algorithms in Workers or use Node.js >= 26.`,
    );
  }
}

export async function generateQuestEvidenceKeyPair(extractable = true) {
  assertMlDsa65Supported();
  return globalThis.crypto.subtle.generateKey(ML_DSA_65_ALGORITHM, extractable, ['sign', 'verify']);
}

export async function importQuestEvidencePrivateKey(input, options = {}) {
  assertMlDsa65Supported();
  const extractable = options.extractable ?? false;
  const format =
    options.format
    ?? (typeof input === 'string' || input instanceof Uint8Array ? 'raw-seed' : 'jwk');
  if (format === 'jwk') {
    if (typeof input === 'string' || input instanceof Uint8Array || !isPlainObject(input)) {
      throw new TypeError('JWK format requires a JsonWebKey object');
    }
    return globalThis.crypto.subtle.importKey('jwk', input, ML_DSA_65_ALGORITHM, extractable, ['sign']);
  }
  const bytes = decodeKeyInput(input);
  if (format === 'raw-seed' && bytes.byteLength !== ML_DSA_65_SEED_BYTES) {
    throw new TypeError(`${ML_DSA_65_ALGORITHM} raw-seed must be ${ML_DSA_65_SEED_BYTES} bytes`);
  }
  return globalThis.crypto.subtle.importKey(format, bytes, ML_DSA_65_ALGORITHM, extractable, ['sign']);
}

export async function importQuestEvidencePublicKey(input, options = {}) {
  assertMlDsa65Supported();
  const extractable = options.extractable ?? true;
  const format =
    options.format
    ?? (typeof input === 'string' || input instanceof Uint8Array ? 'raw-public' : 'jwk');
  if (format === 'jwk') {
    if (typeof input === 'string' || input instanceof Uint8Array || !isPlainObject(input)) {
      throw new TypeError('JWK format requires a JsonWebKey object');
    }
    return globalThis.crypto.subtle.importKey('jwk', input, ML_DSA_65_ALGORITHM, extractable, ['verify']);
  }
  const bytes = decodeKeyInput(input);
  if (format === 'raw-public' && bytes.byteLength !== ML_DSA_65_PUBLIC_KEY_BYTES) {
    throw new TypeError(`${ML_DSA_65_ALGORITHM} raw-public key must be ${ML_DSA_65_PUBLIC_KEY_BYTES} bytes`);
  }
  return globalThis.crypto.subtle.importKey(format, bytes, ML_DSA_65_ALGORITHM, extractable, ['verify']);
}

export async function signQuestEvidence(claims, signingKey, options = {}) {
  assertMlDsa65Supported();
  if (!isPlainObject(claims) || hasUnsafeKeyRecursive(claims)) {
    throw new TypeError('claims must be a safe plain object');
  }
  if (!isPlainObject(signingKey) || typeof signingKey.kid !== 'string' || !KID_RE.test(signingKey.kid)) {
    throw new TypeError('signingKey.kid must match /^[A-Za-z0-9_-]{1,64}$/');
  }
  if (!signingKey.privateKey) {
    throw new TypeError('signingKey.privateKey is required');
  }

  const questId = claims.quest_id;
  if (typeof questId !== 'string' || !QUEST_ID_RE.test(questId)) {
    throw new TypeError('claims.quest_id must match /^[a-z][a-z0-9_]{1,63}$/');
  }
  if (!isValidIdentifier(claims.sub)) {
    throw new TypeError('claims.sub must be a valid identifier');
  }
  if (!isValidIdentifier(claims.iss)) {
    throw new TypeError('claims.iss must be a valid identifier');
  }
  const aud = parseAudienceValue(claims.aud);
  if (!aud) {
    throw new TypeError('claims.aud must be a valid identifier or non-empty identifier array');
  }
  if (
    typeof claims.evidence !== 'string'
    || claims.evidence.trim().length === 0
    || claims.evidence.length > MAX_EVIDENCE_LENGTH
    || CONTROL_RE.test(claims.evidence)
  ) {
    throw new TypeError(`claims.evidence must be a non-empty string up to ${MAX_EVIDENCE_LENGTH} characters`);
  }

  if (options.catalog) {
    const quest = options.catalog.getQuest(questId);
    if (!quest) {
      throw new TypeError(`Unknown quest_id "${questId}" in catalog`);
    }
    if (quest.evidenceIssuers && !quest.evidenceIssuers.includes(claims.iss)) {
      throw new TypeError(`Issuer "${claims.iss}" is not authorized for quest "${questId}"`);
    }
  }

  const ttlSeconds = options.ttlSeconds ?? DEFAULT_EVIDENCE_TTL_SECONDS;
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > DEFAULT_MAX_EVIDENCE_LIFETIME_SECONDS) {
    throw new TypeError(`ttlSeconds must be an integer between 1 and ${DEFAULT_MAX_EVIDENCE_LIFETIME_SECONDS}`);
  }
  const nowSeconds = Math.floor(options.nowSeconds ?? Date.now() / 1000);
  if (!Number.isFinite(nowSeconds)) {
    throw new TypeError('nowSeconds must be finite');
  }

  const jti = claims.jti !== undefined ? claims.jti : generateJti();
  if (!isValidIdentifier(jti)) {
    throw new TypeError('claims.jti must be a valid identifier');
  }

  const payload = {
    typ: QUEST_EVIDENCE_TOKEN_TYPE,
    quest_id: questId,
    sub: claims.sub,
    iss: claims.iss,
    aud,
    evidence: claims.evidence.trim(),
    jti,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
  };

  const payloadB64 = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const signingInput = `${QUEST_EVIDENCE_TOKEN_VERSION}.${signingKey.kid}.${payloadB64}`;
  const sig = await globalThis.crypto.subtle.sign(
    ML_DSA_65_ALGORITHM,
    signingKey.privateKey,
    textEncoder.encode(signingInput),
  );
  const token = `${signingInput}.${bytesToBase64Url(new Uint8Array(sig))}`;
  const maxBytes = options.maxTokenBytes ?? DEFAULT_MAX_EVIDENCE_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError('maxTokenBytes must be a positive integer');
  }
  if (token.length > maxBytes) {
    throw new Error(`Signed quest evidence exceeds maximum allowed size (${maxBytes} bytes)`);
  }
  return token;
}

function resolveVerifyKeys(keyring) {
  if (Array.isArray(keyring)) return keyring;
  if (isPlainObject(keyring) && Array.isArray(keyring.mlDsa65Keys)) {
    return keyring.mlDsa65Keys;
  }
  return null;
}

export async function verifyQuestEvidence(token, keyring, options = {}) {
  const maxBytes = options.maxTokenBytes ?? DEFAULT_MAX_EVIDENCE_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    return failEvidence('TOKEN_TOO_LARGE', 'maxTokenBytes must be a positive integer');
  }
  if (typeof token !== 'string' || token.length === 0) {
    return failEvidence('MALFORMED_TOKEN', 'Evidence token must be a non-empty string');
  }
  if (token.length > maxBytes || textEncoder.encode(token).byteLength > maxBytes) {
    return failEvidence('TOKEN_TOO_LARGE', 'Evidence token exceeds maximum allowed size');
  }

  const parts = token.split('.');
  if (parts.length !== 4) {
    return failEvidence('MALFORMED_TOKEN', 'Evidence token must have exactly 4 dot-separated segments');
  }
  const [version, kid, payloadB64, sigB64] = parts;
  if (version !== QUEST_EVIDENCE_TOKEN_VERSION) {
    return failEvidence('UNSUPPORTED_VERSION', `Unsupported evidence token version: ${version}`);
  }
  if (!KID_RE.test(kid) || payloadB64.length === 0 || sigB64.length === 0) {
    return failEvidence('MALFORMED_TOKEN', 'Evidence token header or segment encoding is invalid');
  }

  const sigBytes = base64UrlToBytes(sigB64);
  if (!sigBytes) {
    return failEvidence('MALFORMED_TOKEN', 'Evidence token signature encoding is invalid');
  }
  if (sigBytes.byteLength !== ML_DSA_65_SIGNATURE_BYTES) {
    return failEvidence('INVALID_SIGNATURE', 'Invalid ML-DSA-65 signature length');
  }

  const keys = resolveVerifyKeys(keyring);
  if (!keys) {
    return failEvidence('UNKNOWN_KID', 'Keyring must be an array or DualVerifyKeyring with mlDsa65Keys');
  }
  const keyEntry = keys.find((entry) => entry && entry.kid === kid && entry.publicKey);
  if (!keyEntry) {
    return failEvidence('UNKNOWN_KID', 'Unknown ML-DSA-65 key id');
  }

  assertMlDsa65Supported();
  const signingInput = textEncoder.encode(`${version}.${kid}.${payloadB64}`);
  let signatureValid = false;
  try {
    signatureValid = await globalThis.crypto.subtle.verify(
      ML_DSA_65_ALGORITHM,
      keyEntry.publicKey,
      sigBytes,
      signingInput,
    );
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    return failEvidence('INVALID_SIGNATURE', 'Invalid ML-DSA-65 signature');
  }

  // Decode and parse JSON strictly after cryptographic verification succeeds.
  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!payloadBytes) {
    return failEvidence('INVALID_PAYLOAD', 'Evidence token payload encoding is invalid');
  }
  let parsed;
  try {
    parsed = JSON.parse(textDecoder.decode(payloadBytes));
  } catch {
    return failEvidence('INVALID_PAYLOAD', 'Evidence token payload is not valid UTF-8 JSON');
  }
  if (!isPlainObject(parsed) || hasUnsafeKeyRecursive(parsed)) {
    return failEvidence('INVALID_PAYLOAD', 'Evidence token payload must be a safe plain object');
  }

  if (parsed.typ !== QUEST_EVIDENCE_TOKEN_TYPE) {
    return failEvidence('INVALID_TOKEN_TYPE', `Expected typ "${QUEST_EVIDENCE_TOKEN_TYPE}"`);
  }

  const aud = parseAudienceValue(parsed.aud);
  const { quest_id: questId, sub, iss, evidence, jti, iat, exp } = parsed;
  if (
    typeof questId !== 'string'
    || !QUEST_ID_RE.test(questId)
    || !isValidIdentifier(sub)
    || !isValidIdentifier(iss)
    || !aud
    || typeof evidence !== 'string'
    || evidence.trim().length === 0
    || evidence.length > MAX_EVIDENCE_LENGTH
    || CONTROL_RE.test(evidence)
    || (jti !== undefined && !isValidIdentifier(jti))
    || typeof iat !== 'number'
    || !Number.isFinite(iat)
    || typeof exp !== 'number'
    || !Number.isFinite(exp)
    || exp < iat
  ) {
    return failEvidence('INVALID_CLAIMS', 'Evidence token claims are missing or malformed');
  }

  const maxLifetime = options.maxLifetimeSeconds ?? DEFAULT_MAX_EVIDENCE_LIFETIME_SECONDS;
  if (!Number.isInteger(maxLifetime) || maxLifetime < 1) {
    return failEvidence('LIFETIME_EXCEEDED', 'maxLifetimeSeconds must be a positive integer');
  }
  if (exp - iat > maxLifetime) {
    return failEvidence('LIFETIME_EXCEEDED', 'Evidence token lifetime exceeds maximum allowed duration');
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const skew = options.clockSkewSeconds ?? DEFAULT_EVIDENCE_CLOCK_SKEW_SECONDS;
  if (!Number.isFinite(now)) {
    return failEvidence('TOKEN_EXPIRED', 'nowSeconds must be finite');
  }
  if (!Number.isFinite(skew) || skew < 0) {
    return failEvidence('TOKEN_EXPIRED', 'clockSkewSeconds must be a non-negative finite number');
  }
  if (exp <= now - skew) {
    return failEvidence('TOKEN_EXPIRED', 'Evidence token has expired');
  }
  if (iat > now + skew) {
    return failEvidence('TOKEN_FROM_FUTURE', 'Evidence token iat is in the future');
  }

  if (options.expectedAud !== undefined) {
    const allowedAud = parseExpectedList(options.expectedAud);
    if (!allowedAud || !matchesAudience(aud, allowedAud)) {
      return failEvidence('AUDIENCE_MISMATCH', 'Evidence token audience does not match');
    }
  }

  if (options.expectedIss !== undefined) {
    const allowedIss = parseExpectedList(options.expectedIss);
    if (!allowedIss || !allowedIss.includes(iss)) {
      return failEvidence('ISSUER_MISMATCH', 'Evidence token issuer does not match');
    }
  }

  if (keyEntry.issuers !== undefined && (!Array.isArray(keyEntry.issuers) || !keyEntry.issuers.includes(iss))) {
    return failEvidence('ISSUER_MISMATCH', 'Signing key is not authorized for evidence issuer');
  }

  if (options.expectedSub !== undefined && sub !== options.expectedSub) {
    return failEvidence('SUBJECT_MISMATCH', 'Evidence token subject does not match');
  }

  if (options.expectedQuestId !== undefined && questId !== options.expectedQuestId) {
    return failEvidence('QUEST_MISMATCH', 'Evidence token quest_id does not match');
  }

  if (options.catalog) {
    const quest = options.catalog.getQuest(questId);
    if (!quest) {
      return failEvidence('UNKNOWN_QUEST', `Quest "${questId}" is not defined in catalog`);
    }
    if (quest.evidenceIssuers && !quest.evidenceIssuers.includes(iss)) {
      return failEvidence('UNAUTHORIZED_ISSUER', `Issuer "${iss}" is not authorized for quest "${questId}"`);
    }
  }

  return {
    ok: true,
    version: QUEST_EVIDENCE_TOKEN_VERSION,
    algorithm: ML_DSA_65_ALGORITHM,
    kid,
    claims: {
      typ: QUEST_EVIDENCE_TOKEN_TYPE,
      quest_id: questId,
      sub,
      iss,
      aud,
      evidence: evidence.trim(),
      ...(jti !== undefined ? { jti } : {}),
      iat,
      exp,
    },
  };
}

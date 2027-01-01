// SPDX-License-Identifier: Apache-2.0
// Shared 3D NPC metadata and quest contract validator (modeled on website#418 CharacterNpcStage.astro).
// Pure Web Standards ESM: zero node:* imports, zero third-party dependencies, zero Three.js runtime code.

export const CHARACTER_NPC_SCHEMA_ID = 'colorado-startups.character-npc/v1';
export const CHARACTER_NPC_SCHEMA_VERSION = 1;

export const CORE_NPC_PROP_IDS = Object.freeze([
  'ocarina',
  'ledger',
  'astrolabe',
  'staff',
  'spyglass',
  'scroll',
  'trident',
  'prism',
  'scales',
  'coin',
]);

export const CREATIVE_NPC_PROP_IDS = Object.freeze([
  'prism_lens',
  'zoetrope',
  'tuning_fork',
  'cittern',
  'speaking_horn',
]);

export const NPC_PROP_IDS = Object.freeze([
  ...CORE_NPC_PROP_IDS,
  ...CREATIVE_NPC_PROP_IDS,
]);

export const NPC_MOVEMENT_MODES = Object.freeze([
  'greeting',
  'dance',
  'battle',
]);

export const DEFAULT_NPC_MOVEMENT = 'greeting';

export const CHARACTER_NPC_DEFAULTS = Object.freeze({
  baseYaw: 0,
  cameraY: 1.02,
  cameraZ: 3.85,
});

export const CHARACTER_NPC_BOUNDS = Object.freeze({
  baseYaw: Object.freeze({ min: -6.2832, max: 6.2832 }),
  cameraY: Object.freeze({ min: 0.1, max: 5 }),
  cameraZ: Object.freeze({ min: 0.5, max: 15 }),
});

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PROP_SET = new Set(NPC_PROP_IDS);
const MOVEMENT_MODE_SET = new Set(NPC_MOVEMENT_MODES);
const CLIP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const MAX_CLIP_LIST_LENGTH = 16;
const SLUG_RE = /^[a-z][a-z0-9-]{0,63}$/;
const MODEL_URL_RE = /^(?:\.?|https:\/\/[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+(?::[0-9]{1,5})?)\/(?:[A-Za-z0-9_~-]+(?:\.[A-Za-z0-9_~-]+)*\/)*[A-Za-z0-9_~-]+(?:\.[A-Za-z0-9_~-]+)*\.glb(?:\?[A-Za-z0-9._~=&%-]{1,128})?$/;
const POSTER_SRC_RE = /^(?:\.?|https:\/\/[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+(?::[0-9]{1,5})?)\/(?:[A-Za-z0-9_~-]+(?:\.[A-Za-z0-9_~-]+)*\/)*[A-Za-z0-9_~-]+(?:\.[A-Za-z0-9_~-]+)*\.(?:webp|png|avif|jpe?g)(?:\?[A-Za-z0-9._~=&%-]{1,128})?$/;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const ALLOWED_KEYS = new Set([
  'schema',
  'version',
  'slug',
  'modelUrl',
  'posterSrc',
  'prop',
  'baseYaw',
  'cameraY',
  'cameraZ',
  'defaultMovement',
  'movements',
  'questTitle',
  'questTask',
  'questWhy',
  'questReward',
  'disclosure',
]);

const TEXT_FIELD_LIMITS = Object.freeze({
  questTitle: 160,
  questTask: 500,
  questWhy: 500,
  questReward: 160,
  disclosure: 300,
});

const MAX_ASSET_URL_LENGTH = 300;
const MIN_ASSET_URL_LENGTH = 6;
const MAX_NPC_LIST_LENGTH = 64;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isDisallowedHostname(hostname) {
  const norm = hostname.trim().replace(/\.+$/, '').toLowerCase();
  if (!norm || norm.includes(':') || IPV4_LITERAL_RE.test(norm)) return true;
  return (
    norm === 'localhost'
    || norm.endsWith('.localhost')
    || norm.endsWith('.local')
    || norm.endsWith('.internal')
    || norm.endsWith('.home.arpa')
  );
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

function isSafeAssetUrl(value, pattern) {
  if (
    typeof value !== 'string'
    || value.length < MIN_ASSET_URL_LENGTH
    || value.length > MAX_ASSET_URL_LENGTH
    || !pattern.test(value)
  ) {
    return false;
  }
  if (value.startsWith('https://')) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || isDisallowedHostname(parsed.hostname)) {
        return false;
      }
      if (parsed.pathname.split('/').includes('..')) {
        return false;
      }
      if (parsed.port !== '') {
        const portNum = Number(parsed.port);
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65_535) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

function validateBoundedNumber(raw, field, errors, prefix) {
  const fallback = CHARACTER_NPC_DEFAULTS[field];
  if (raw === undefined) return fallback;
  const { min, max } = CHARACTER_NPC_BOUNDS[field];
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    errors.push(`${prefix}${field} must be a finite number between ${min} and ${max}`);
    return fallback;
  }
  return Object.is(raw, -0) ? 0 : raw;
}

function validateClipRef(raw, fieldLabel, errors) {
  if (typeof raw === 'string') {
    if (!CLIP_NAME_RE.test(raw)) {
      errors.push(`${fieldLabel} must match ${CLIP_NAME_RE}`);
      return undefined;
    }
    return raw;
  }
  if (!Array.isArray(raw)) {
    errors.push(`${fieldLabel} must be a non-empty clip name string or array of 1 to ${MAX_CLIP_LIST_LENGTH} unique clip names`);
    return undefined;
  }
  if (raw.length < 1 || raw.length > MAX_CLIP_LIST_LENGTH) {
    errors.push(`${fieldLabel} must contain between 1 and ${MAX_CLIP_LIST_LENGTH} clip names`);
    return undefined;
  }
  const seen = new Set();
  const normalized = [];
  for (let i = 0; i < raw.length; i += 1) {
    const clip = raw[i];
    if (typeof clip !== 'string' || !CLIP_NAME_RE.test(clip)) {
      errors.push(`${fieldLabel}[${i}] must match ${CLIP_NAME_RE}`);
      continue;
    }
    if (seen.has(clip)) {
      errors.push(`${fieldLabel}[${i}] duplicates "${clip}"`);
      continue;
    }
    seen.add(clip);
    normalized.push(clip);
  }
  return Object.freeze(normalized);
}

function validateMovementsMap(raw, fieldPrefix, errors) {
  if (!isPlainObject(raw)) {
    errors.push(`${fieldPrefix}movements must be a plain object`);
    return undefined;
  }
  const keys = Object.keys(raw);
  if (keys.length === 0) {
    errors.push(`${fieldPrefix}movements must define at least 1 movement mode`);
    return undefined;
  }
  const normalized = {};
  for (const key of keys) {
    if (!MOVEMENT_MODE_SET.has(key)) {
      errors.push(`${fieldPrefix}movements has unknown mode: ${key}`);
      continue;
    }
    const clipRef = validateClipRef(raw[key], `${fieldPrefix}movements.${key}`, errors);
    if (clipRef !== undefined) {
      normalized[key] = clipRef;
    }
  }
  return Object.freeze(normalized);
}

function validateNpcInternal(input, prefix) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, npc: null, errors: [`${prefix || 'npc'} must be a plain object`] };
  }
  if (hasUnsafeKeyRecursive(input)) {
    return { ok: false, npc: null, errors: [`${prefix || 'npc'} contains forbidden prototype key`] };
  }

  const fieldPrefix = prefix ? `${prefix}.` : '';
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) {
      errors.push(`${fieldPrefix}unknown property: ${key}`);
    }
  }

  if (input.schema !== undefined && input.schema !== CHARACTER_NPC_SCHEMA_ID) {
    errors.push(`${fieldPrefix}schema must equal "${CHARACTER_NPC_SCHEMA_ID}"`);
  }
  if (input.version !== undefined && input.version !== CHARACTER_NPC_SCHEMA_VERSION) {
    errors.push(`${fieldPrefix}version must equal integer ${CHARACTER_NPC_SCHEMA_VERSION}`);
  }

  if (typeof input.slug !== 'string' || !SLUG_RE.test(input.slug)) {
    errors.push(`${fieldPrefix}slug must match /^[a-z][a-z0-9-]{0,63}$/`);
  }

  if (!isSafeAssetUrl(input.modelUrl, MODEL_URL_RE)) {
    errors.push(`${fieldPrefix}modelUrl must be a safe root-relative, dot-relative, or https:// .glb URL`);
  }

  if (!isSafeAssetUrl(input.posterSrc, POSTER_SRC_RE)) {
    errors.push(
      `${fieldPrefix}posterSrc must be a safe root-relative, dot-relative, or https:// raster image URL (.webp, .png, .avif, .jpg, .jpeg)`,
    );
  }

  if (input.prop !== undefined && !isNpcPropId(input.prop)) {
    errors.push(`${fieldPrefix}prop must be one of: ${NPC_PROP_IDS.join(', ')}`);
  }

  const baseYaw = validateBoundedNumber(input.baseYaw, 'baseYaw', errors, fieldPrefix);
  const cameraY = validateBoundedNumber(input.cameraY, 'cameraY', errors, fieldPrefix);
  const cameraZ = validateBoundedNumber(input.cameraZ, 'cameraZ', errors, fieldPrefix);

  let defaultMovement;
  if (input.defaultMovement !== undefined) {
    if (!isNpcMovementMode(input.defaultMovement)) {
      errors.push(`${fieldPrefix}defaultMovement must be one of: ${NPC_MOVEMENT_MODES.join(', ')}`);
    } else {
      defaultMovement = input.defaultMovement;
    }
  }

  let movements;
  if (input.movements !== undefined) {
    movements = validateMovementsMap(input.movements, fieldPrefix, errors);
  }

  for (const [field, maxLen] of Object.entries(TEXT_FIELD_LIMITS)) {
    const val = input[field];
    if (typeof val !== 'string' || val.trim().length === 0 || CONTROL_RE.test(val)) {
      errors.push(`${fieldPrefix}${field} must be a non-empty single-line string up to ${maxLen} characters`);
      continue;
    }
    const codePointLen = [...val].length;
    if (codePointLen === 0 || codePointLen > maxLen) {
      errors.push(`${fieldPrefix}${field} must be a non-empty single-line string up to ${maxLen} characters`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, npc: null, errors };
  }

  const normalized = {
    schema: CHARACTER_NPC_SCHEMA_ID,
    version: CHARACTER_NPC_SCHEMA_VERSION,
    slug: input.slug,
    modelUrl: input.modelUrl,
    posterSrc: input.posterSrc,
    ...(input.prop !== undefined ? { prop: input.prop } : {}),
    baseYaw,
    cameraY,
    cameraZ,
    ...(defaultMovement !== undefined ? { defaultMovement } : {}),
    ...(movements !== undefined ? { movements } : {}),
    questTitle: input.questTitle,
    questTask: input.questTask,
    questWhy: input.questWhy,
    questReward: input.questReward,
    disclosure: input.disclosure,
  };

  return { ok: true, npc: Object.freeze(normalized), errors: [] };
}

export function isNpcPropId(value) {
  return typeof value === 'string' && PROP_SET.has(value);
}

export function isNpcMovementMode(value) {
  return typeof value === 'string' && MOVEMENT_MODE_SET.has(value);
}

export function validateCharacterNpc(input) {
  return validateNpcInternal(input, '');
}

export function createCharacterNpc(input) {
  const result = validateCharacterNpc(input);
  if (!result.ok) {
    throw new TypeError(`Invalid character NPC contract: ${result.errors.join('; ')}`);
  }
  return result.npc;
}

export function validateCharacterNpcList(inputs) {
  if (!Array.isArray(inputs)) {
    return { ok: false, npcs: null, errors: ['npcs must be an array'] };
  }
  if (inputs.length === 0) {
    return { ok: false, npcs: null, errors: ['npcs must contain at least 1 entry'] };
  }
  if (inputs.length > MAX_NPC_LIST_LENGTH) {
    return { ok: false, npcs: null, errors: [`npcs must contain at most ${MAX_NPC_LIST_LENGTH} entries`] };
  }

  const errors = [];
  const normalized = [];
  const seenSlugs = new Set();

  for (let i = 0; i < inputs.length; i += 1) {
    const result = validateNpcInternal(inputs[i], `npcs[${i}]`);
    if (!result.ok) {
      errors.push(...result.errors);
      continue;
    }
    if (seenSlugs.has(result.npc.slug)) {
      errors.push(`npcs[${i}].slug duplicates "${result.npc.slug}"`);
      continue;
    }
    seenSlugs.add(result.npc.slug);
    normalized.push(result.npc);
  }

  if (errors.length > 0) {
    return { ok: false, npcs: null, errors };
  }
  return { ok: true, npcs: Object.freeze(normalized), errors: [] };
}

export function createCharacterNpcCatalog(inputs) {
  const result = validateCharacterNpcList(inputs);
  if (!result.ok) {
    throw new TypeError(`Invalid character NPC catalog: ${result.errors.join('; ')}`);
  }
  const bySlug = new Map();
  const slugs = [];
  for (const npc of result.npcs) {
    bySlug.set(npc.slug, npc);
    slugs.push(npc.slug);
  }
  const frozenSlugs = Object.freeze(slugs);

  return Object.freeze({
    schema: CHARACTER_NPC_SCHEMA_ID,
    version: CHARACTER_NPC_SCHEMA_VERSION,
    npcs: result.npcs,
    slugs: frozenSlugs,
    hasNpc(slug) {
      return typeof slug === 'string' && bySlug.has(slug);
    },
    getNpc(slug) {
      return typeof slug === 'string' ? bySlug.get(slug) : undefined;
    },
  });
}

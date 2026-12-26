// SPDX-License-Identifier: Apache-2.0
// Shared Pragmatic Open-Source licence policy (ESM parity with policy/licence_policy.py).

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CLASSES_PATH = join(MODULE_DIR, 'licence_classes.json');

export const LICENCE_DECISIONS = Object.freeze(['default', 'opt-in', 'refuse']);

/**
 * The 15 model-weight file extensions blocked from Git repositories
 * (migrated from the upstream creative package repository tools/check_rules.json under Decision 37).
 */
export const MODEL_WEIGHT_EXTENSIONS = Object.freeze([
  '.safetensors',
  '.ckpt',
  '.pt',
  '.pth',
  '.bin',
  '.gguf',
  '.onnx',
  '.engine',
  '.trt',
  '.sft',
  '.pkl',
  '.h5',
  '.tflite',
  '.mlmodel',
  '.mlpackage',
]);

function isNonNegFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Loads the classes map from policy/licence_classes.json (or a supplied path).
 */
export function loadLicenceClasses(path = DEFAULT_CLASSES_PATH) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  return parsed.classes;
}

function hasTerritoryExcluded(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

/**
 * Returns "default", "opt-in", or "refuse" for a licences.json entry.
 * Mirrors policy/licence_policy.py decide() identically.
 */
export function decideLicence(entry, classes = null) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return 'refuse';
  }
  const map = classes ?? loadLicenceClasses();
  const cls = entry.class;
  if (!cls || typeof cls !== 'string' || !Object.hasOwn(map, cls)) {
    return 'refuse';
  }
  if (entry.commercial_model_use === false || entry.commercial_outputs === false) {
    return 'refuse';
  }
  if (cls === 'revenue-capped' && !isNonNegFiniteNumber(entry.revenue_cap_usd)) {
    return 'refuse';
  }
  if (cls === 'territory-limited' && !hasTerritoryExcluded(entry.territory_excluded)) {
    return 'refuse';
  }
  if (cls !== 'revenue-capped' && entry.revenue_cap_usd !== undefined && entry.revenue_cap_usd !== null) {
    return 'refuse';
  }
  if (cls !== 'territory-limited' && hasTerritoryExcluded(entry.territory_excluded)) {
    return 'refuse';
  }

  const classSpec = map[cls];
  if (cls === 'use-restricted') {
    const approved = classSpec.approved_defaults;
    const record = approved && typeof approved === 'object' && typeof entry.id === 'string' && Object.hasOwn(approved, entry.id)
      ? approved[entry.id]
      : null;
    if (record && typeof record === 'object' && record.version && record.version === entry.version) {
      return 'default';
    }
  } else if (cls === 'revenue-capped') {
    const floor = classSpec.pragmatic_oss_floor_usd;
    const approved = classSpec.approved_defaults;
    const record = approved && typeof approved === 'object' && typeof entry.id === 'string' && Object.hasOwn(approved, entry.id)
      ? approved[entry.id]
      : null;
    if (
      record
      && typeof record === 'object'
      && isNonNegFiniteNumber(floor)
      && floor > 0
      && isNonNegFiniteNumber(record.revenue_cap_usd)
      && record.revenue_cap_usd >= floor
      && Boolean(record.version)
      && record.version === entry.version
      && entry.revenue_cap_usd === record.revenue_cap_usd
      && (!record.ai_label_required || entry.ai_label_required === true)
      && (!record.attribution_required || entry.attribution_required === true)
    ) {
      return 'default';
    }
  }

  return classSpec.fallback;
}

/**
 * Returns true if a filename or path ends with one of the 15 blocked model-weight extensions.
 */
export function isModelWeightFile(filename) {
  const clean = String(filename || '').trim().toLowerCase();
  if (!clean) return false;
  return MODEL_WEIGHT_EXTENSIONS.some((ext) => clean.endsWith(ext));
}

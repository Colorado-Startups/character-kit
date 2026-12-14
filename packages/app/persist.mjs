// SPDX-License-Identifier: Apache-2.0
// Schema-versioned persistence helper over IPC state_load / state_save.

export const PROTOTYPE_FORBIDDEN_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
export const SENSITIVE_FIELD_KEYS = Object.freeze([
  'token',
  'access_token',
  'accessToken',
  'refresh_token',
  'refreshToken',
  'client_secret',
  'clientSecret',
  'cf_api_token',
  'cfApiToken',
  'api_token',
  'apiToken',
  'secret_key',
  'secretKey',
  'device_code',
  'deviceCode',
]);

const FORBIDDEN_KEY_SET = new Set([...PROTOTYPE_FORBIDDEN_KEYS, ...SENSITIVE_FIELD_KEYS]);
const SENSITIVE_KEY_SET = new Set(SENSITIVE_FIELD_KEYS);

export function isSensitiveFieldKey(key) {
  return SENSITIVE_KEY_SET.has(key);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function sanitizePlainData(value) {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePlainData(item));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    if (!FORBIDDEN_KEY_SET.has(k)) {
      clean[k] = sanitizePlainData(v);
    }
  }
  return clean;
}

export function createStatePersistence(ipc, opts = {}) {
  if (!ipc || typeof ipc.stateLoad !== 'function' || typeof ipc.stateSave !== 'function') {
    throw new TypeError('createStatePersistence requires ipc with stateLoad and stateSave');
  }
  const schemaVersion = Number.isInteger(opts.schemaVersion) && opts.schemaVersion >= 1 ? opts.schemaVersion : 1;
  const defaults = isPlainObject(opts.defaults) ? opts.defaults : {};
  const migrate = typeof opts.migrate === 'function' ? opts.migrate : null;

  return {
    async load() {
      const raw = await ipc.stateLoad();
      if (typeof raw !== 'string' || !raw.trim()) {
        return sanitizePlainData({ schemaVersion, ...defaults });
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return sanitizePlainData({ schemaVersion, ...defaults });
      }
      if (!isPlainObject(parsed)) {
        return sanitizePlainData({ schemaVersion, ...defaults });
      }
      let clean = sanitizePlainData(parsed);
      if (migrate && clean.schemaVersion !== schemaVersion) {
        const migrated = migrate(clean, schemaVersion);
        clean = isPlainObject(migrated) ? sanitizePlainData(migrated) : clean;
      }
      return sanitizePlainData({ ...defaults, ...clean, schemaVersion });
    },
    async save(state) {
      if (!isPlainObject(state)) {
        throw new TypeError('save requires a plain state object');
      }
      const snapshot = sanitizePlainData({ ...state, schemaVersion });
      await ipc.stateSave(JSON.stringify(snapshot));
      return snapshot;
    },
  };
}

// SPDX-License-Identifier: Apache-2.0
// Pure Web Standards typed IPC client over the 44 tauri-plugin-character-kit commands.

export const PLUGIN_PREFIX = 'plugin:character-kit|';

export const COMMAND_NAMES = Object.freeze([
  'secret_has',
  'secret_set',
  'secret_delete',
  'secret_clear_all',
  'secret_get',
  'approve_ready',
  'approve_answer',
  'cf_connect',
  'cf_disconnect',
  'cf_accounts',
  'cf_deploy',
  'cf_deploy_room',
  'cf_set_secrets',
  'cf_remove',
  'gh_device_start',
  'gh_device_poll',
  'gh_disconnect',
  'gh_orgs',
  'gh_create_repo',
  'hf_connect',
  'hf_disconnect',
  'hf_whoami',
  'hf_check_gated_models',
  'hf_create_space',
  'hf_upload_space',
  'oauth_loopback_start',
  'oauth_loopback_wait',
  'http_request',
  'fetch_public_https',
  'save_download',
  'state_load',
  'state_save',
  'iap_catalog',
  'iap_entitlements',
  'iap_purchase',
  'iap_restore',
  'character_desk_chat',
  'pq_auth_start_login',
  'pq_auth_session_status',
  'pq_auth_logout',
  'pq_auth_fetch_authenticated',
  'pq_passkey_available',
  'pq_passkey_register',
  'pq_passkey_authenticate',
]);

function requireNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value.trim();
}

export function createCharacterKitIpc(opts = {}) {
  const resolveInvoke = () => {
    if (typeof opts.invoke === 'function') {
      return opts.invoke;
    }
    const tauriInvoke = globalThis?.__TAURI__?.core?.invoke;
    if (typeof tauriInvoke === 'function') {
      return tauriInvoke;
    }
    throw new Error('Tauri invoke bridge (__TAURI__.core.invoke) is unavailable');
  };

  const prefix = typeof opts.prefix === 'string' ? opts.prefix : PLUGIN_PREFIX;

  async function call(command, args = {}) {
    if (!COMMAND_NAMES.includes(command)) {
      throw new TypeError(`Unknown character-kit command: ${command}`);
    }
    const invoke = resolveInvoke();
    return invoke(`${prefix}${command}`, args);
  }

  return Object.freeze({
    call,
    secretHas(key) {
      return call('secret_has', { key: requireNonEmptyString(key, 'key') });
    },
    secretSet(key, value) {
      if (typeof value !== 'string') {
        throw new TypeError('value must be a string');
      }
      return call('secret_set', { key: requireNonEmptyString(key, 'key'), value });
    },
    secretDelete(key) {
      return call('secret_delete', { key: requireNonEmptyString(key, 'key') });
    },
    secretClearAll() {
      return call('secret_clear_all', {});
    },
    secretGet(key) {
      return call('secret_get', { key: requireNonEmptyString(key, 'key') });
    },
    approveReady() {
      return call('approve_ready', {});
    },
    approveAnswer(approved, digest) {
      const cleanDigest = approved ? requireNonEmptyString(digest, 'digest') : String(digest ?? '');
      return call('approve_answer', { approved: Boolean(approved), digest: cleanDigest });
    },
    cfConnect() {
      return call('cf_connect', {});
    },
    cfDisconnect() {
      return call('cf_disconnect', {});
    },
    cfAccounts() {
      return call('cf_accounts', {});
    },
    cfDeploy(req) {
      if (!req || typeof req !== 'object' || Array.isArray(req)) {
        throw new TypeError('cfDeploy requires a request object');
      }
      return call('cf_deploy', { req });
    },
    cfDeployRoom(req) {
      if (!req || typeof req !== 'object' || Array.isArray(req)) {
        throw new TypeError('cfDeployRoom requires a request object');
      }
      return call('cf_deploy_room', { req });
    },
    cfSetSecrets(params) {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        throw new TypeError('cfSetSecrets requires { accountId, scriptName, secretKeys }');
      }
      const accountId = requireNonEmptyString(params.accountId, 'accountId');
      const scriptName = requireNonEmptyString(params.scriptName, 'scriptName');
      if (!Array.isArray(params.secretKeys)) {
        throw new TypeError('secretKeys must be an array of secret names');
      }
      return call('cf_set_secrets', { accountId, scriptName, secretKeys: params.secretKeys });
    },
    cfRemove(params) {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        throw new TypeError('cfRemove requires { accountId, scriptName }');
      }
      return call('cf_remove', {
        accountId: requireNonEmptyString(params.accountId, 'accountId'),
        scriptName: requireNonEmptyString(params.scriptName, 'scriptName'),
      });
    },
    ghDeviceStart() {
      return call('gh_device_start', {});
    },
    ghDevicePoll() {
      return call('gh_device_poll', {});
    },
    ghDisconnect() {
      return call('gh_disconnect', {});
    },
    ghOrgs() {
      return call('gh_orgs', {});
    },
    ghCreateRepo(req) {
      if (!req || typeof req !== 'object' || Array.isArray(req)) {
        throw new TypeError('ghCreateRepo requires a request object');
      }
      return call('gh_create_repo', { req });
    },
    hfConnect() {
      return call('hf_connect', {});
    },
    hfDisconnect() {
      return call('hf_disconnect', {});
    },
    hfWhoami() {
      return call('hf_whoami', {});
    },
    hfCheckGatedModels(modelIds) {
      if (!Array.isArray(modelIds) || modelIds.length === 0) {
        throw new TypeError('hfCheckGatedModels requires a non-empty array of model IDs');
      }
      return call('hf_check_gated_models', { modelIds });
    },
    hfCreateSpace(req) {
      if (!req || typeof req !== 'object' || Array.isArray(req)) {
        throw new TypeError('hfCreateSpace requires a request object');
      }
      return call('hf_create_space', { req });
    },
    hfUploadSpace(req) {
      if (!req || typeof req !== 'object' || Array.isArray(req)) {
        throw new TypeError('hfUploadSpace requires a request object');
      }
      return call('hf_upload_space', { req });
    },
    oauthLoopbackStart(providerId) {
      return call('oauth_loopback_start', { providerId: requireNonEmptyString(providerId, 'providerId') });
    },
    oauthLoopbackWait(providerId) {
      return call('oauth_loopback_wait', { providerId: requireNonEmptyString(providerId, 'providerId') });
    },
    httpRequest(req) {
      if (!req || typeof req !== 'object' || Array.isArray(req)) {
        throw new TypeError('httpRequest requires a request object');
      }
      let headers = req.headers;
      if (headers !== undefined && headers !== null && !Array.isArray(headers)) {
        if (typeof headers !== 'object') {
          throw new TypeError('httpRequest.headers must be an array of [name, value] pairs or a plain object');
        }
        headers = Object.entries(headers).map(([k, v]) => [String(k), String(v)]);
      }
      const normalized = headers !== undefined && headers !== req.headers ? { ...req, headers } : req;
      return call('http_request', { req: normalized });
    },
    fetchPublicHttps(url, maxBytes = null) {
      return call('fetch_public_https', {
        url: requireNonEmptyString(url, 'url'),
        maxBytes: maxBytes ?? null,
      });
    },
    saveDownload(name, bytes) {
      const cleanName = requireNonEmptyString(name, 'name');
      if (!(bytes instanceof Uint8Array) && !Array.isArray(bytes)) {
        throw new TypeError('bytes must be a Uint8Array or byte array');
      }
      return call('save_download', { name: cleanName, bytes: Array.from(bytes) });
    },
    stateLoad() {
      return call('state_load', {});
    },
    stateSave(stateJson) {
      if (typeof stateJson !== 'string') {
        throw new TypeError('stateJson must be a JSON string');
      }
      return call('state_save', { stateJson });
    },
    iapCatalog() {
      return call('iap_catalog', {});
    },
    iapEntitlements() {
      return call('iap_entitlements', {});
    },
    iapPurchase(skuId) {
      return call('iap_purchase', { skuId: requireNonEmptyString(skuId, 'skuId') });
    },
    iapRestore() {
      return call('iap_restore', {});
    },
    characterDeskChat(req) {
      if (!req || typeof req !== 'object' || Array.isArray(req)) {
        throw new TypeError('characterDeskChat requires a request object');
      }
      return call('character_desk_chat', { req });
    },
    pqAuthStartLogin() {
      return call('pq_auth_start_login', {});
    },
    pqAuthSessionStatus() {
      return call('pq_auth_session_status', {});
    },
    pqAuthLogout() {
      return call('pq_auth_logout', {});
    },
    pqAuthFetchAuthenticated(request) {
      if (!request || typeof request !== 'object' || Array.isArray(request)) {
        throw new TypeError('pqAuthFetchAuthenticated requires a request object');
      }
      return call('pq_auth_fetch_authenticated', { request });
    },
    pqPasskeyAvailable() {
      return call('pq_passkey_available', {});
    },
    pqPasskeyRegister(options) {
      if (!options || typeof options !== 'object' || Array.isArray(options)) {
        throw new TypeError('pqPasskeyRegister requires WebAuthn creation options');
      }
      return call('pq_passkey_register', { options });
    },
    pqPasskeyAuthenticate(options) {
      if (!options || typeof options !== 'object' || Array.isArray(options)) {
        throw new TypeError('pqPasskeyAuthenticate requires WebAuthn request options');
      }
      return call('pq_passkey_authenticate', { options });
    },
  });
}

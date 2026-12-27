// SPDX-License-Identifier: Apache-2.0
// Cross-character PQ-6 federation verifier, embeddable section contract, and quest-hook metadata.
// Pure Web Standards ESM: zero node:* imports and zero duplicate crypto.

import {
  applySecurityHeaders,
  assertSafeHttpsUrl,
  isBlockedPrcHost,
  requireSafeText,
  stripTrailingSlashes,
} from '@colorado-startups/cloudflare-free-tier-guard/edge';
import {
  attachVerifiedSessionHeader,
  buildFederationJwks,
  createFederationSigningKeyring,
  createMlDsa65KeyEntryFromSeed,
  createRemoteJwksVerifier,
  DEFAULT_ASSERTION_TTL_SECONDS,
  DEFAULT_FEDERATION_CLOCK_SKEW_SECONDS,
  DEFAULT_JWKS_CACHE_TTL_MS,
  DEFAULT_JWKS_FETCH_TIMEOUT_MS,
  DEFAULT_JWKS_MIN_REFRESH_INTERVAL_MS,
  DEFAULT_MAX_VERIFY_LIFETIME_SECONDS,
  exportEs256PublicJwk,
  exportMlDsa65PublicJwk,
  extractVerifiedSessionToken,
  fetchFederationJwks,
  importKeyringFromJwks,
  issueVerifiedMemberAssertionV1Legacy,
  issueVerifiedMemberAssertionV2,
  MAX_FEDERATION_JWKS_BYTES,
  MAX_FEDERATION_JWKS_KEYS,
  requireVerifiedMember,
  signFederationIdToken,
  toDualVerifyKeyring,
  VERIFIED_SESSION_HEADER,
  verifyFederationIdToken,
  verifyVerifiedMemberAssertion,
  verifyVerifiedSessionRequest,
} from '@colorado-startups/post-quantum-encrypted-logins/federation';

export {
  attachVerifiedSessionHeader,
  buildFederationJwks,
  createFederationSigningKeyring,
  createMlDsa65KeyEntryFromSeed,
  createRemoteJwksVerifier,
  DEFAULT_ASSERTION_TTL_SECONDS,
  DEFAULT_FEDERATION_CLOCK_SKEW_SECONDS,
  DEFAULT_JWKS_CACHE_TTL_MS,
  DEFAULT_JWKS_FETCH_TIMEOUT_MS,
  DEFAULT_JWKS_MIN_REFRESH_INTERVAL_MS,
  DEFAULT_MAX_VERIFY_LIFETIME_SECONDS,
  exportEs256PublicJwk,
  exportMlDsa65PublicJwk,
  extractVerifiedSessionToken,
  fetchFederationJwks,
  importKeyringFromJwks,
  issueVerifiedMemberAssertionV1Legacy,
  issueVerifiedMemberAssertionV2,
  MAX_FEDERATION_JWKS_BYTES,
  MAX_FEDERATION_JWKS_KEYS,
  requireVerifiedMember,
  signFederationIdToken,
  toDualVerifyKeyring,
  VERIFIED_SESSION_HEADER,
  verifyFederationIdToken,
  verifyVerifiedMemberAssertion,
  verifyVerifiedSessionRequest,
};

export const FEDERATION_CONTRACT_VERSION = 'character-kit.federation/v1';
export const EMBED_CONTRACT_VERSION = 'character-kit.embed/v1';
export const QUEST_HOOK_CONTRACT_VERSION = 'character-kit.quest-hooks/v1';

export const EMBED_SURFACE_MODES = Object.freeze(['iframe', 'web-component', 'fragment', 'mcp-app']);
export const EMBED_AUTH_MODES = Object.freeze(['none', 'verified-session', 'oauth2-pkce']);
export const EMBED_ALLOWED_SANDBOX_TOKENS = Object.freeze([
  'allow-scripts',
  'allow-forms',
  'allow-popups',
  'allow-popups-to-escape-sandbox',
  'allow-same-origin',
  'allow-downloads',
  'allow-top-navigation-by-user-activation',
]);
export const QUEST_HOOK_VERIFICATION_MODES = Object.freeze([
  'self_report',
  'server_action',
  'signed_evidence',
]);
export const NON_DUPLICATING_DOMAIN_API_BOUNDARIES = Object.freeze([
  'directories',
  'leaderboards',
  'perks',
  'calendars',
  'forums',
]);

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EMBED_MODE_SET = new Set(EMBED_SURFACE_MODES);
const EMBED_AUTH_SET = new Set(EMBED_AUTH_MODES);
const SANDBOX_TOKEN_SET = new Set(EMBED_ALLOWED_SANDBOX_TOKENS);
const QUEST_MODE_SET = new Set(QUEST_HOOK_VERIFICATION_MODES);
const SIGNING_ALG_SET = new Set(['ML-DSA-65', 'ES256']);

const SLUG_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HEADER_TOKEN_RE = /^[A-Za-z0-9-]{1,64}$/;
const ASPECT_RATIO_RE = /^[1-9]\d{0,2}\/[1-9]\d{0,2}$/;
const EVIDENCE_ISSUER_RE = /^[a-z][a-z0-9._:-]{0,127}$/;
const QUEST_ID_RE = /^[a-z][a-z0-9_]{1,63}$/;

const MAX_EMBED_SECTIONS = 16;
const MAX_ALLOWED_PARENTS = 32;
const MAX_QUEST_HOOK_IDS = 64;
const MIN_EMBED_HEIGHT_PX = 64;
const MAX_EMBED_HEIGHT_PX = 4096;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasDangerousKeys(root) {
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
      if (DANGEROUS_KEYS.has(key)) return true;
      stack.push(current[key]);
    }
  }
  return false;
}

function assertSafeObject(input, label) {
  if (!isPlainObject(input)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (hasDangerousKeys(input)) {
    throw new TypeError(`${label} contains forbidden prototype key`);
  }
}

function normalizeHeaderToken(value, label) {
  const clean = requireSafeText(value, label);
  if (!HEADER_TOKEN_RE.test(clean)) {
    throw new TypeError(`${label} must match /^[A-Za-z0-9-]{1,64}$/`);
  }
  return clean;
}

function errorStatusForCode(code) {
  if (
    code === 'EMAIL_NOT_VERIFIED'
    || code === 'AUDIENCE_MISMATCH'
    || code === 'INSUFFICIENT_SCOPE'
    || code === 'SUBJECT_MISMATCH'
  ) {
    return 403;
  }
  return 401;
}

/**
 * Validates that a federation, embed, or quest-hook URL uses HTTPS only,
 * contains no credentials or unsafe characters, and targets no PRC-blocked host.
 */
export function assertSafeFederationUrl(rawUrl, label = 'federation.url', opts = {}) {
  const normalized = assertSafeHttpsUrl(rawUrl, label);
  const parsed = new URL(normalized);
  if (isBlockedPrcHost(parsed.hostname)) {
    throw new TypeError(`${label} cannot target blocked PRC hosts: ${parsed.hostname}`);
  }
  if (opts.forbidQueryAndHash && (parsed.search || parsed.hash || String(rawUrl).includes('?') || String(rawUrl).includes('#'))) {
    throw new TypeError(`${label} must not include query or fragment components`);
  }
  if (opts.originOnly) {
    if (
      parsed.pathname !== '/'
      || parsed.search
      || parsed.hash
      || String(rawUrl).includes('?')
      || String(rawUrl).includes('#')
    ) {
      throw new TypeError(`${label} must be an HTTPS origin without path, query, or fragment`);
    }
    return parsed.origin;
  }
  return normalized;
}

/**
 * Validates and freezes an embeddable section contract for Webseidon composition.
 */
export function normalizeEmbedContract(input, label = 'embed') {
  assertSafeObject(input, label);
  if (input.contractVersion !== undefined && input.contractVersion !== EMBED_CONTRACT_VERSION) {
    throw new TypeError(`${label}.contractVersion must equal "${EMBED_CONTRACT_VERSION}"`);
  }
  if (!Array.isArray(input.sections) || input.sections.length === 0 || input.sections.length > MAX_EMBED_SECTIONS) {
    throw new TypeError(`${label}.sections must contain between 1 and ${MAX_EMBED_SECTIONS} entries`);
  }

  const seenIds = new Set();
  let needsSessionHeader = false;
  const sections = input.sections.map((raw, idx) => {
    const sLabel = `${label}.sections[${idx}]`;
    assertSafeObject(raw, sLabel);
    const id = requireSafeText(raw.id, `${sLabel}.id`).toLowerCase();
    if (!SLUG_ID_RE.test(id)) {
      throw new TypeError(`${sLabel}.id must match /^[a-z0-9][a-z0-9_-]{0,63}$/`);
    }
    if (seenIds.has(id)) {
      throw new TypeError(`${sLabel}.id duplicates section "${id}"`);
    }
    seenIds.add(id);

    const title = requireSafeText(raw.title, `${sLabel}.title`);
    const slot = requireSafeText(raw.slot, `${sLabel}.slot`).toLowerCase();
    if (!SLUG_ID_RE.test(slot)) {
      throw new TypeError(`${sLabel}.slot must match /^[a-z0-9][a-z0-9_-]{0,63}$/`);
    }
    const url = assertSafeFederationUrl(raw.url, `${sLabel}.url`);

    const mode = raw.mode === undefined ? 'iframe' : requireSafeText(raw.mode, `${sLabel}.mode`);
    if (!EMBED_MODE_SET.has(mode)) {
      throw new TypeError(`${sLabel}.mode must be one of: ${EMBED_SURFACE_MODES.join(', ')}`);
    }

    const auth = raw.auth === undefined ? 'none' : requireSafeText(raw.auth, `${sLabel}.auth`);
    if (!EMBED_AUTH_SET.has(auth)) {
      throw new TypeError(`${sLabel}.auth must be one of: ${EMBED_AUTH_MODES.join(', ')}`);
    }
    if (auth === 'verified-session') {
      needsSessionHeader = true;
    }

    let sandbox;
    if (raw.sandbox !== undefined) {
      if (!Array.isArray(raw.sandbox)) {
        throw new TypeError(`${sLabel}.sandbox must be an array`);
      }
      const seenTokens = new Set();
      const cleaned = [];
      for (let tIdx = 0; tIdx < raw.sandbox.length; tIdx += 1) {
        const token = requireSafeText(raw.sandbox[tIdx], `${sLabel}.sandbox[${tIdx}]`);
        if (!SANDBOX_TOKEN_SET.has(token)) {
          throw new TypeError(`${sLabel}.sandbox[${tIdx}] is not an allowed sandbox token: ${token}`);
        }
        if (seenTokens.has(token)) {
          throw new TypeError(`${sLabel}.sandbox[${tIdx}] duplicates token: ${token}`);
        }
        seenTokens.add(token);
        cleaned.push(token);
      }
      if (seenTokens.has('allow-scripts') && seenTokens.has('allow-same-origin')) {
        throw new TypeError(`${sLabel}.sandbox must not combine allow-scripts and allow-same-origin`);
      }
      sandbox = Object.freeze(cleaned);
    }

    let aspectRatio;
    if (raw.aspectRatio !== undefined) {
      const ratio = requireSafeText(raw.aspectRatio, `${sLabel}.aspectRatio`);
      if (!ASPECT_RATIO_RE.test(ratio)) {
        throw new TypeError(`${sLabel}.aspectRatio must match /^[1-9]\\d{0,2}\\/[1-9]\\d{0,2}$/`);
      }
      aspectRatio = ratio;
    }

    let minHeightPx;
    if (raw.minHeightPx !== undefined) {
      if (
        !Number.isInteger(raw.minHeightPx)
        || raw.minHeightPx < MIN_EMBED_HEIGHT_PX
        || raw.minHeightPx > MAX_EMBED_HEIGHT_PX
      ) {
        throw new TypeError(`${sLabel}.minHeightPx must be an integer between ${MIN_EMBED_HEIGHT_PX} and ${MAX_EMBED_HEIGHT_PX}`);
      }
      minHeightPx = raw.minHeightPx;
    }

    return Object.freeze({
      id,
      title,
      slot,
      url,
      mode,
      auth,
      ...(sandbox !== undefined ? { sandbox } : {}),
      ...(aspectRatio !== undefined ? { aspectRatio } : {}),
      ...(minHeightPx !== undefined ? { minHeightPx } : {}),
    });
  });

  let allowedParents;
  if (input.allowedParents !== undefined) {
    if (!Array.isArray(input.allowedParents) || input.allowedParents.length > MAX_ALLOWED_PARENTS) {
      throw new TypeError(`${label}.allowedParents must be an array of at most ${MAX_ALLOWED_PARENTS} HTTPS origins`);
    }
    const seenOrigins = new Set();
    const cleaned = [];
    for (let i = 0; i < input.allowedParents.length; i += 1) {
      const origin = assertSafeFederationUrl(input.allowedParents[i], `${label}.allowedParents[${i}]`, { originOnly: true });
      if (!seenOrigins.has(origin)) {
        seenOrigins.add(origin);
        cleaned.push(origin);
      }
    }
    allowedParents = Object.freeze(cleaned);
  }

  let verifiedSessionHeader;
  if (input.verifiedSessionHeader !== undefined) {
    verifiedSessionHeader = normalizeHeaderToken(input.verifiedSessionHeader, `${label}.verifiedSessionHeader`);
  } else if (needsSessionHeader) {
    verifiedSessionHeader = VERIFIED_SESSION_HEADER;
  }

  return Object.freeze({
    contractVersion: EMBED_CONTRACT_VERSION,
    sections: Object.freeze(sections),
    ...(allowedParents !== undefined ? { allowedParents } : {}),
    ...(verifiedSessionHeader !== undefined ? { verifiedSessionHeader } : {}),
  });
}

/**
 * Validates and freezes cross-character quest-hook capability metadata.
 */
export function normalizeQuestHooks(input, label = 'questHooks') {
  assertSafeObject(input, label);
  if (input.contractVersion !== undefined && input.contractVersion !== QUEST_HOOK_CONTRACT_VERSION) {
    throw new TypeError(`${label}.contractVersion must equal "${QUEST_HOOK_CONTRACT_VERSION}"`);
  }

  const catalogUrl = input.catalogUrl !== undefined
    ? assertSafeFederationUrl(input.catalogUrl, `${label}.catalogUrl`)
    : undefined;
  const jwksUrl = input.jwksUrl !== undefined
    ? assertSafeFederationUrl(input.jwksUrl, `${label}.jwksUrl`)
    : undefined;

  let evidenceIssuer;
  if (input.evidenceIssuer !== undefined) {
    const cleanIssuer = requireSafeText(input.evidenceIssuer, `${label}.evidenceIssuer`);
    if (!EVIDENCE_ISSUER_RE.test(cleanIssuer)) {
      throw new TypeError(`${label}.evidenceIssuer must match /^[a-z][a-z0-9._:-]{0,127}$/`);
    }
    evidenceIssuer = cleanIssuer;
  }

  let questIds;
  if (input.questIds !== undefined) {
    if (!Array.isArray(input.questIds) || input.questIds.length === 0 || input.questIds.length > MAX_QUEST_HOOK_IDS) {
      throw new TypeError(`${label}.questIds must contain between 1 and ${MAX_QUEST_HOOK_IDS} entries`);
    }
    const seen = new Set();
    const cleaned = [];
    for (let i = 0; i < input.questIds.length; i += 1) {
      const qid = requireSafeText(input.questIds[i], `${label}.questIds[${i}]`);
      if (!QUEST_ID_RE.test(qid)) {
        throw new TypeError(`${label}.questIds[${i}] must match /^[a-z][a-z0-9_]{1,63}$/`);
      }
      if (seen.has(qid)) {
        throw new TypeError(`${label}.questIds[${i}] duplicates quest "${qid}"`);
      }
      seen.add(qid);
      cleaned.push(qid);
    }
    questIds = Object.freeze(cleaned);
  }

  if (catalogUrl === undefined && jwksUrl === undefined && evidenceIssuer === undefined && questIds === undefined) {
    throw new TypeError(`${label} must specify at least one of catalogUrl, jwksUrl, evidenceIssuer, or questIds`);
  }

  let verificationModes;
  if (input.verificationModes === undefined) {
    verificationModes = Object.freeze(['signed_evidence']);
  } else {
    if (!Array.isArray(input.verificationModes) || input.verificationModes.length === 0) {
      throw new TypeError(`${label}.verificationModes must be a non-empty array`);
    }
    const seenModes = new Set();
    const cleaned = [];
    for (let i = 0; i < input.verificationModes.length; i += 1) {
      const mode = requireSafeText(input.verificationModes[i], `${label}.verificationModes[${i}]`);
      if (!QUEST_MODE_SET.has(mode)) {
        throw new TypeError(`${label}.verificationModes[${i}] must be one of: ${QUEST_HOOK_VERIFICATION_MODES.join(', ')}`);
      }
      if (!seenModes.has(mode)) {
        seenModes.add(mode);
        cleaned.push(mode);
      }
    }
    verificationModes = Object.freeze(cleaned);
  }

  let signedEvidenceAlg;
  if (input.signedEvidenceAlg !== undefined) {
    const alg = requireSafeText(input.signedEvidenceAlg, `${label}.signedEvidenceAlg`);
    if (alg !== 'ML-DSA-65') {
      throw new TypeError(`${label}.signedEvidenceAlg must be "ML-DSA-65"`);
    }
    signedEvidenceAlg = 'ML-DSA-65';
  } else if (verificationModes.includes('signed_evidence')) {
    signedEvidenceAlg = 'ML-DSA-65';
  }

  return Object.freeze({
    contractVersion: QUEST_HOOK_CONTRACT_VERSION,
    verificationModes,
    ...(signedEvidenceAlg !== undefined ? { signedEvidenceAlg } : {}),
    ...(catalogUrl !== undefined ? { catalogUrl } : {}),
    ...(jwksUrl !== undefined ? { jwksUrl } : {}),
    ...(evidenceIssuer !== undefined ? { evidenceIssuer } : {}),
    ...(questIds !== undefined ? { questIds } : {}),
  });
}

function normalizeIssuerIdentifier(rawIssuer, label) {
  assertSafeFederationUrl(rawIssuer, label, { forbidQueryAndHash: true });
  return requireSafeText(rawIssuer, label);
}

/**
 * Validates and freezes federation discovery metadata attached to Agent Cards and Server Cards.
 */
export function normalizeCardFederation(input, label = 'federation') {
  assertSafeObject(input, label);
  const issuer = normalizeIssuerIdentifier(input.issuer, `${label}.issuer`);
  const jwksUrl = assertSafeFederationUrl(input.jwksUrl, `${label}.jwksUrl`);
  const audience = requireSafeText(input.audience, `${label}.audience`);
  const verifiedSessionHeader = input.verifiedSessionHeader === undefined
    ? VERIFIED_SESSION_HEADER
    : normalizeHeaderToken(input.verifiedSessionHeader, `${label}.verifiedSessionHeader`);

  let signingAlgorithms;
  if (input.signingAlgorithms === undefined) {
    signingAlgorithms = Object.freeze(['ML-DSA-65']);
  } else {
    if (!Array.isArray(input.signingAlgorithms) || input.signingAlgorithms.length === 0) {
      throw new TypeError(`${label}.signingAlgorithms must be a non-empty array`);
    }
    const seen = new Set();
    const cleaned = [];
    for (let i = 0; i < input.signingAlgorithms.length; i += 1) {
      const alg = requireSafeText(input.signingAlgorithms[i], `${label}.signingAlgorithms[${i}]`);
      if (!SIGNING_ALG_SET.has(alg)) {
        throw new TypeError(`${label}.signingAlgorithms[${i}] must be ML-DSA-65 or ES256`);
      }
      if (!seen.has(alg)) {
        seen.add(alg);
        cleaned.push(alg);
      }
    }
    if (!seen.has('ML-DSA-65')) {
      throw new TypeError(`${label}.signingAlgorithms must include "ML-DSA-65"`);
    }
    signingAlgorithms = Object.freeze(cleaned);
  }

  return Object.freeze({
    contractVersion: FEDERATION_CONTRACT_VERSION,
    issuer,
    jwksUrl,
    audience,
    verifiedSessionHeader,
    signingAlgorithms,
  });
}

function normalizeAudienceOption(value, label) {
  if (typeof value === 'string') {
    return requireSafeText(value, label);
  }
  if (Array.isArray(value) && value.length > 0) {
    return Object.freeze(value.map((entry, idx) => requireSafeText(entry, `${label}[${idx}]`)));
  }
  throw new TypeError(`${label} must be a non-empty string or non-empty string array`);
}

function toStaticDualKeyring(keyring, hmacV1Keys) {
  const base = Array.isArray(keyring.verifyKeys)
    ? toDualVerifyKeyring(keyring)
    : keyring;
  const resolvedHmac = hmacV1Keys ?? base.hmacV1Keys;
  return {
    mlDsa65Keys: base.mlDsa65Keys ?? [],
    ...(resolvedHmac ? { hmacV1Keys: resolvedHmac } : {}),
  };
}

function toStaticCombinedKeyring(keyring) {
  if (Array.isArray(keyring.verifyKeys)) {
    return {
      mlDsa65Keys: [...keyring.verifyKeys],
      es256Keys: [],
    };
  }
  return {
    mlDsa65Keys: keyring.mlDsa65Keys ? [...keyring.mlDsa65Keys] : [],
    es256Keys: keyring.es256Keys ? [...keyring.es256Keys] : [],
  };
}

/**
 * Wraps PQ-6 (`@colorado-startups/post-quantum-encrypted-logins/federation`)
 * verification for companion Workers with strict HTTPS-only and PRC-blocked URL guards.
 */
export function createFederationVerifier(config = {}) {
  assertSafeObject(config, 'federation');
  const issuer = normalizeIssuerIdentifier(config.issuer, 'federation.issuer');
  const audience = normalizeAudienceOption(config.audience, 'federation.audience');

  const keySourceCount =
    Number(config.keyring !== undefined)
    + Number(config.jwks !== undefined)
    + Number(config.jwksUrl !== undefined);
  if (keySourceCount > 1) {
    throw new TypeError('federation accepts only one of keyring, jwks, or jwksUrl');
  }

  const allowV1 = config.allowV1 === true;
  const requireEmailVerified = config.requireEmailVerified !== false;
  const headerName = config.headerName === undefined
    ? VERIFIED_SESSION_HEADER
    : normalizeHeaderToken(config.headerName, 'federation.headerName');
  const acceptAuthorizationBearer = config.acceptAuthorizationBearer !== false;
  const defaultScopes = Array.isArray(config.requiredScopes)
    ? Object.freeze([...config.requiredScopes])
    : undefined;
  const defaultClockSkewSeconds = config.clockSkewSeconds;
  const defaultMaxLifetimeSeconds = config.maxLifetimeSeconds;
  const defaultMaxTokenBytes = config.maxTokenBytes;
  const defaultNowSeconds = config.nowSeconds;

  let jwksUrl = null;
  let remoteVerifier = null;
  let staticKeyring = null;
  let staticJwksPromise = null;

  if (config.keyring !== undefined) {
    if (!config.keyring || typeof config.keyring !== 'object' || Array.isArray(config.keyring)) {
      throw new TypeError('federation.keyring must be an object');
    }
    staticKeyring = config.keyring;
  } else if (config.jwks !== undefined) {
    staticJwksPromise = null;
  } else {
    jwksUrl = assertSafeFederationUrl(
      config.jwksUrl ?? `${stripTrailingSlashes(issuer)}/.well-known/jwks.json`,
      'federation.jwksUrl',
    );
    remoteVerifier = createRemoteJwksVerifier({
      jwksUrl,
      fetchImpl: config.fetchImpl,
      timeoutMs: config.timeoutMs,
      maxBytes: config.maxBytes,
      cacheTtlMs: config.cacheTtlMs,
      minRefreshIntervalMs: config.minRefreshIntervalMs,
      hmacV1Keys: config.hmacV1Keys,
      nowMs: config.nowMs,
      allowHttpLoopback: false,
    });
  }

  async function resolveStaticJwks() {
    if (!staticJwksPromise) {
      staticJwksPromise = importKeyringFromJwks(config.jwks).catch((err) => {
        staticJwksPromise = null;
        throw err;
      });
    }
    return staticJwksPromise;
  }

  function resolveNowSeconds(override) {
    if (override !== undefined) return override;
    return typeof defaultNowSeconds === 'function' ? defaultNowSeconds() : defaultNowSeconds;
  }

  function buildAssertionOptions(overrides = {}) {
    const nowSeconds = resolveNowSeconds(overrides.nowSeconds);
    const expectedScopes = overrides.expectedScopes ?? defaultScopes;
    const clockSkewSeconds = overrides.clockSkewSeconds ?? defaultClockSkewSeconds;
    const maxLifetimeSeconds = overrides.maxLifetimeSeconds ?? defaultMaxLifetimeSeconds;
    const maxTokenBytes = overrides.maxTokenBytes ?? defaultMaxTokenBytes;
    return {
      expectedIss: issuer,
      expectedAud: overrides.expectedAud ?? audience,
      ...(overrides.expectedSub !== undefined ? { expectedSub: overrides.expectedSub } : {}),
      ...(expectedScopes !== undefined ? { expectedScopes } : {}),
      requireEmailVerified: overrides.requireEmailVerified ?? requireEmailVerified,
      allowV1: overrides.allowV1 ?? allowV1,
      ...(nowSeconds !== undefined ? { nowSeconds } : {}),
      ...(clockSkewSeconds !== undefined ? { clockSkewSeconds } : {}),
      ...(maxLifetimeSeconds !== undefined ? { maxLifetimeSeconds } : {}),
      ...(maxTokenBytes !== undefined ? { maxTokenBytes } : {}),
    };
  }

  function buildRequestOptions(overrides = {}) {
    return {
      ...buildAssertionOptions(overrides),
      headerName: overrides.headerName ?? headerName,
      acceptAuthorizationBearer: overrides.acceptAuthorizationBearer ?? acceptAuthorizationBearer,
    };
  }

  async function getKeyring(forceRefresh = false) {
    if (remoteVerifier) {
      return remoteVerifier.getKeyring(forceRefresh);
    }
    if (staticKeyring) {
      return toStaticCombinedKeyring(staticKeyring);
    }
    return resolveStaticJwks();
  }

  async function verifyAssertion(token, overrides) {
    const opts = buildAssertionOptions(overrides);
    if (remoteVerifier) {
      return remoteVerifier.verifyAssertion(token, opts);
    }
    if (staticKeyring) {
      return verifyVerifiedMemberAssertion(token, toStaticDualKeyring(staticKeyring, config.hmacV1Keys), opts);
    }
    const imported = await resolveStaticJwks();
    return verifyVerifiedMemberAssertion(token, toStaticDualKeyring(imported, config.hmacV1Keys), opts);
  }

  async function verifyRequest(request, overrides) {
    const opts = buildRequestOptions(overrides);
    if (remoteVerifier) {
      return remoteVerifier.verifyRequest(request, opts);
    }
    if (staticKeyring) {
      return verifyVerifiedSessionRequest(request, toStaticDualKeyring(staticKeyring, config.hmacV1Keys), opts);
    }
    const imported = await resolveStaticJwks();
    return verifyVerifiedSessionRequest(request, toStaticDualKeyring(imported, config.hmacV1Keys), opts);
  }

  async function requireMember(request, overrides) {
    const result = await verifyRequest(request, overrides);
    if (result.ok) {
      return result;
    }
    const status = errorStatusForCode(result.code);
    const headers = new Headers({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    if (status === 401) {
      headers.set('www-authenticate', 'Bearer error="invalid_token"');
    }
    const response = applySecurityHeaders(
      new Response(JSON.stringify({ error: result.code.toLowerCase() }), { status, headers }),
      { cacheControl: 'no-store' },
    );
    return {
      ok: false,
      code: result.code,
      message: result.message,
      response,
    };
  }

  async function verifyIdToken(idToken, overrides = {}) {
    const nowSeconds = resolveNowSeconds(overrides.nowSeconds);
    const candidateAudiences = overrides.expectedAud !== undefined
      ? [overrides.expectedAud]
      : (Array.isArray(audience) ? audience : [audience]);
    const baseOpts = {
      expectedIss: issuer,
      allowedAlgs: overrides.allowedAlgs ?? ['ML-DSA-65'],
      requireEmailVerified: overrides.requireEmailVerified ?? requireEmailVerified,
      ...(overrides.expectedNonce !== undefined ? { expectedNonce: overrides.expectedNonce } : {}),
      ...(nowSeconds !== undefined ? { nowSeconds } : {}),
      ...(overrides.clockSkewSeconds !== undefined
        ? { clockSkewSeconds: overrides.clockSkewSeconds }
        : defaultClockSkewSeconds !== undefined
          ? { clockSkewSeconds: defaultClockSkewSeconds }
          : {}),
      ...(overrides.maxLifetimeSeconds !== undefined
        ? { maxLifetimeSeconds: overrides.maxLifetimeSeconds }
        : defaultMaxLifetimeSeconds !== undefined
          ? { maxLifetimeSeconds: defaultMaxLifetimeSeconds }
          : {}),
      ...(overrides.maxTokenBytes !== undefined
        ? { maxTokenBytes: overrides.maxTokenBytes }
        : defaultMaxTokenBytes !== undefined
          ? { maxTokenBytes: defaultMaxTokenBytes }
          : {}),
    };
    const combined = remoteVerifier
      ? null
      : staticKeyring
        ? toStaticCombinedKeyring(staticKeyring)
        : await resolveStaticJwks();

    let lastResult;
    for (const candidateAud of candidateAudiences) {
      const opts = { ...baseOpts, expectedAud: candidateAud };
      lastResult = remoteVerifier
        ? await remoteVerifier.verifyIdToken(idToken, opts)
        : await verifyFederationIdToken(idToken, combined, opts);
      if (lastResult.ok || lastResult.code !== 'AUDIENCE_MISMATCH') {
        return lastResult;
      }
    }
    return lastResult;
  }

  function toAuthGateVerifyToken(overrides) {
    return async (token, _request) => {
      const res = await verifyAssertion(token, overrides);
      if (!res.ok) return null;
      return {
        ...res.claims,
        kid: res.kid,
        algorithm: res.algorithm,
        version: res.version,
        migratedFromV1: res.migratedFromV1,
      };
    };
  }

  return Object.freeze({
    issuer,
    audience,
    jwksUrl,
    headerName,
    getKeyring,
    verifyAssertion,
    verifyRequest,
    requireMember,
    verifyIdToken,
    toAuthGateVerifyToken,
  });
}

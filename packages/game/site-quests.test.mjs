// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  createGuestQuestStore,
  createSiteQuestCatalog,
  DEFAULT_GUEST_QUESTS_STORAGE_KEY,
  generateQuestEvidenceKeyPair,
  hashEmailForGuestQuests,
  importQuestEvidencePrivateKey,
  importQuestEvidencePublicKey,
  isMlDsa65Supported,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SEED_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
  QUEST_EVIDENCE_TOKEN_TYPE,
  QUEST_EVIDENCE_TOKEN_VERSION,
  signQuestEvidence,
  SITE_QUEST_SCHEMA_ID,
  SITE_QUEST_VERIFICATION_MODES,
  validateSiteQuestCatalog,
  verifyQuestEvidence,
} from './index.mjs';

function makeMemoryStorage() {
  const data = new Map();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key) {
      return data.get(key) ?? null;
    },
    key(index) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key) {
      data.delete(key);
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
  };
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function makeSampleCatalog() {
  return {
    schema: SITE_QUEST_SCHEMA_ID,
    version: 1,
    storageKey: 'demo_guest_quests_v1',
    quests: [
      {
        id: 'explore_hub',
        title: 'Explore Hub',
        description: 'Visit the starter hub page.',
        category: 'general',
        keeper: 'GuideAlpha',
        keeperSlug: 'guide-alpha',
        href: '/hub/',
        anchor: '#hub-quest',
        verification: 'self_report',
      },
      {
        id: 'verify_badge',
        title: 'Verify Badge',
        description: 'Complete a cross-character verified action.',
        category: 'general',
        keeper: 'GuideBeta',
        keeperSlug: 'guide-beta',
        href: 'https://example.org/badge',
        verification: 'signed_evidence',
        guestSyncable: false,
        xp: 120,
        evidenceIssuers: ['character-alpha', 'character-beta'],
      },
      {
        id: 'bonus_challenge',
        title: 'Bonus Challenge',
        description: 'Optional extra task.',
        category: 'bonus',
        keeper: 'GuideAlpha',
        href: '/bonus/',
        verification: 'server_action',
        optional: true,
        xp: 50,
      },
    ],
  };
}

test('site-quests.schema.json aligns with exported constants', () => {
  const schemaText = readFileSync(new URL('./site-quests.schema.json', import.meta.url), 'utf8');
  const schema = JSON.parse(schemaText);

  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.schema.const, SITE_QUEST_SCHEMA_ID);
  assert.equal(schema.properties.version.const, 1);
  assert.deepEqual(
    schema.properties.quests.items.properties.verification.enum,
    [...SITE_QUEST_VERIFICATION_MODES],
  );
  assert.match(schema.properties.quests.description, /validateSiteQuestCatalog/);

  const props = schema.properties.quests.items.properties;
  const nonBlankRe = new RegExp(props.title.pattern);
  const hrefRe = new RegExp(props.href.pattern);
  const base = makeSampleCatalog();
  const baseQuest = base.quests[0];

  assert.equal(props.description.pattern, props.title.pattern);
  assert.equal(props.keeper.pattern, props.title.pattern);

  for (const goodText of ['Explore Hub', 'A', 'Rate an Econ Dev / SBDC Org']) {
    assert.equal(nonBlankRe.test(goodText), true, `schema should accept text: ${goodText}`);
    assert.equal(
      validateSiteQuestCatalog({ ...base, quests: [{ ...baseQuest, title: goodText, description: goodText, keeper: goodText }] }).ok,
      true,
    );
  }
  for (const badText of ['', '   ', 'bad\nline', 'tab\tchar']) {
    assert.equal(nonBlankRe.test(badText), false, `schema should reject text: ${JSON.stringify(badText)}`);
    assert.equal(
      validateSiteQuestCatalog({ ...base, quests: [{ ...baseQuest, title: badText }] }).ok,
      false,
    );
  }

  for (const goodHref of ['/', '/regions/', '/perks/?view=perks', 'https://example.org/badge']) {
    assert.equal(hrefRe.test(goodHref), true, `schema should accept href: ${goodHref}`);
    assert.equal(validateSiteQuestCatalog({ ...base, quests: [{ ...baseQuest, href: goodHref }] }).ok, true);
  }
  for (const badHref of [
    'http://example.org/',
    'javascript:alert(1)',
    '//evil.example/x',
    '/\\evil.example/x',
    'https://user:pass@example.org/',
    'https://example.org/has space',
  ]) {
    assert.equal(hrefRe.test(badHref), false, `schema should reject href: ${badHref}`);
    assert.equal(validateSiteQuestCatalog({ ...base, quests: [{ ...baseQuest, href: badHref }] }).ok, false);
  }
});

test('validateSiteQuestCatalog and createSiteQuestCatalog normalize valid catalogs and expose lookups', () => {
  const raw = makeSampleCatalog();
  const validated = validateSiteQuestCatalog(raw);
  assert.equal(validated.ok, true);
  assert.deepEqual(validated.errors, []);
  assert.equal(validated.catalog.storageKey, 'demo_guest_quests_v1');
  assert.equal(validated.catalog.quests[0].guestSyncable, true);
  assert.equal(validated.catalog.quests[0].optional, false);
  assert.equal(validated.catalog.quests[0].xp, 0);
  assert.equal(Object.isFrozen(validated.catalog), true);
  assert.equal(Object.isFrozen(validated.catalog.quests[0]), true);

  const catalog = createSiteQuestCatalog(raw);
  assert.deepEqual(catalog.ids, ['explore_hub', 'verify_badge', 'bonus_challenge']);
  assert.deepEqual(catalog.syncableIds, ['explore_hub', 'bonus_challenge']);
  assert.equal(catalog.isValidQuestId('explore_hub'), true);
  assert.equal(catalog.isValidQuestId('missing_quest'), false);
  assert.equal(catalog.isSyncableQuestId('explore_hub'), true);
  assert.equal(catalog.isSyncableQuestId('verify_badge'), false);
  assert.equal(catalog.getQuest('verify_badge')?.xp, 120);
  assert.equal(catalog.byCategory('general').length, 2);
  assert.equal(catalog.byCategory('bonus').length, 1);
  assert.equal(catalog.byKeeper('GuideAlpha').length, 2);
  assert.equal(catalog.byKeeper('guide-beta').length, 1);
  assert.equal(catalog.requiredQuests.length, 2);
  assert.equal(catalog.optionalQuests.length, 1);

  const defaultKeyCatalog = createSiteQuestCatalog({
    schema: SITE_QUEST_SCHEMA_ID,
    version: 1,
    quests: [raw.quests[0]],
  });
  assert.equal(defaultKeyCatalog.storageKey, DEFAULT_GUEST_QUESTS_STORAGE_KEY);
});

test('validateSiteQuestCatalog rejects malformed, duplicate, unsafe, and prototype-polluting records', () => {
  const base = makeSampleCatalog();
  const baseQuest = base.quests[0];

  const badCases = [
    ['non-object', null, /plain object/],
    ['prototype pollution', JSON.parse('{"__proto__":{"polluted":true}}'), /prototype/],
    ['unknown top-level key', { ...base, extra: true }, /unknown top-level/],
    ['wrong schema', { ...base, schema: 'other/v1' }, /schema must equal/],
    ['wrong version', { ...base, version: 2 }, /version must equal/],
    ['bad storageKey', { ...base, storageKey: 'BAD KEY!' }, /storageKey/],
    ['empty quests', { ...base, quests: [] }, /at least 1/],
    ['duplicate id', { ...base, quests: [baseQuest, { ...baseQuest }] }, /duplicates quest/],
    ['unknown quest key', { ...base, quests: [{ ...baseQuest, extra: 1 }] }, /unknown property/],
    ['bad id', { ...base, quests: [{ ...baseQuest, id: 'Bad-ID' }] }, /\.id/],
    ['empty title', { ...base, quests: [{ ...baseQuest, title: '   ' }] }, /\.title/],
    ['empty description', { ...base, quests: [{ ...baseQuest, description: '' }] }, /\.description/],
    ['bad category', { ...base, quests: [{ ...baseQuest, category: 'General!' }] }, /\.category/],
    ['empty keeper', { ...base, quests: [{ ...baseQuest, keeper: ' ' }] }, /\.keeper/],
    ['bad keeperSlug', { ...base, quests: [{ ...baseQuest, keeperSlug: 'Bad_Slug' }] }, /\.keeperSlug/],
    ['javascript href', { ...base, quests: [{ ...baseQuest, href: 'javascript:alert(1)' }] }, /\.href/],
    ['userinfo https href', { ...base, quests: [{ ...baseQuest, href: 'https://user:pass@example.org/' }] }, /\.href/],
    ['http href', { ...base, quests: [{ ...baseQuest, href: 'http://example.org/' }] }, /\.href/],
    ['protocol-relative href', { ...base, quests: [{ ...baseQuest, href: '//evil.example/x' }] }, /\.href/],
    ['backslash href', { ...base, quests: [{ ...baseQuest, href: '/\\evil.example/x' }] }, /\.href/],
    ['bad anchor', { ...base, quests: [{ ...baseQuest, anchor: 'missing-hash' }] }, /\.anchor/],
    ['bad verification', { ...base, quests: [{ ...baseQuest, verification: 'magic' }] }, /\.verification/],
    ['non-boolean guestSyncable', { ...base, quests: [{ ...baseQuest, guestSyncable: 'yes' }] }, /\.guestSyncable/],
    ['non-boolean optional', { ...base, quests: [{ ...baseQuest, optional: 1 }] }, /\.optional/],
    ['negative xp', { ...base, quests: [{ ...baseQuest, xp: -5 }] }, /\.xp/],
    ['float xp', { ...base, quests: [{ ...baseQuest, xp: 1.5 }] }, /\.xp/],
    ['empty evidenceIssuers', { ...base, quests: [{ ...baseQuest, evidenceIssuers: [] }] }, /\.evidenceIssuers/],
    ['duplicate evidenceIssuers', { ...base, quests: [{ ...baseQuest, evidenceIssuers: ['a', 'a'] }] }, /duplicates "a"/],
    ['bad evidenceIssuers entry', { ...base, quests: [{ ...baseQuest, evidenceIssuers: ['BAD ISSUER'] }] }, /\.evidenceIssuers\[0\]/],
  ];

  for (const [label, candidate, pattern] of badCases) {
    const res = validateSiteQuestCatalog(candidate);
    assert.equal(res.ok, false, `expected failure for ${label}`);
    assert.equal(res.catalog, null);
    assert.match(res.errors.join('; '), pattern, `unexpected error for ${label}: ${res.errors.join('; ')}`);
  }

  assert.throws(() => createSiteQuestCatalog({ ...base, quests: [] }), TypeError);

  // Cyclic objects terminate safely instead of looping forever.
  const cyclic = makeSampleCatalog();
  cyclic.quests[0].self = cyclic;
  assert.equal(validateSiteQuestCatalog(cyclic).ok, false);
});

test('createGuestQuestStore enforces dedupe, legacy migration, and SHA-256 email-bound isolation', async () => {
  const catalog = createSiteQuestCatalog(makeSampleCatalog());
  const store = createGuestQuestStore({ catalog });
  const storage = makeMemoryStorage();

  // Legacy array migration filters invalid and non-syncable IDs.
  storage.setItem(
    catalog.storageKey,
    JSON.stringify(['explore_hub', 'verify_badge', 'invalid_id', 42, 'explore_hub', 'bonus_challenge']),
  );
  assert.deepEqual(store.readGuestQuests(storage), ['explore_hub', 'bonus_challenge']);
  assert.equal(store.persistGuestQuest('verify_badge', storage).persisted, false);
  assert.equal(store.persistGuestQuest('bogus', storage).persisted, false);

  store.clearGuestQuests(storage);
  assert.equal(storage.getItem(catalog.storageKey), null);

  // Atomic single-key bind with SHA-256 hash; raw email never written.
  let setItemCalls = 0;
  const origSetItem = storage.setItem.bind(storage);
  storage.setItem = (k, v) => {
    setItemCalls += 1;
    origSetItem(k, v);
  };
  store.saveGuestQuest('explore_hub', storage);
  store.saveGuestQuest('bonus_challenge', storage);
  setItemCalls = 0;

  const bound = await store.bindGuestQuestsToEmail('Sam@Example.org', ['explore_hub', 'bonus_challenge'], storage);
  assert.equal(bound, true);
  assert.equal(setItemCalls, 1);
  assert.deepEqual(store.readGuestQuests(storage), []);
  const raw = storage.getItem(catalog.storageKey) ?? '';
  assert.equal(raw.toLowerCase().includes('sam@example.org'), false);

  // Different email or omitted email makes zero calls and leaves Sam's quests intact.
  const calls = [];
  const fetchImpl = async (_url, init) => {
    calls.push(JSON.parse(String(init.body)).quest_id);
    return new Response('{}', { status: 200 });
  };
  assert.deepEqual(
    await store.syncGuestQuestsToAccount({ storage, email: 'alex@example.org', fetchImpl }),
    { synced: [], failed: [] },
  );
  assert.deepEqual(
    await store.syncGuestQuestsToAccount({ storage, fetchImpl }),
    { synced: [], failed: [] },
  );
  assert.equal(calls.length, 0);

  // Unauthenticated caller makes zero network calls.
  store.saveGuestQuest('explore_hub', storage);
  assert.deepEqual(
    await store.syncGuestQuestsToAccount({ storage, isAuthenticated: false, fetchImpl }),
    { synced: [], failed: [] },
  );
  assert.equal(calls.length, 0);

  // Matching email syncs both unbound and bound quests and removes empty storage key.
  const samSync = await store.syncGuestQuestsToAccount({ storage, email: 'sam@example.org', fetchImpl });
  assert.deepEqual(samSync, { synced: ['explore_hub', 'bonus_challenge'], failed: [] });
  assert.equal(storage.getItem(catalog.storageKey), null);
});

test('createGuestQuestStore handles quota retries, total failure, concurrent writes, and HTTP statuses', async () => {
  const catalog = createSiteQuestCatalog(makeSampleCatalog());
  const store = createGuestQuestStore({ catalog });

  // Tight quota retry prunes other bound identities.
  const tightStore = makeMemoryStorage();
  const otherHash = await hashEmailForGuestQuests('other@example.org');
  const samHash = await hashEmailForGuestQuests('sam@example.org');
  tightStore.setItem(
    catalog.storageKey,
    JSON.stringify({
      unbound: ['explore_hub'],
      bound: { [otherHash]: ['bonus_challenge'] },
    }),
  );
  const origTightSet = tightStore.setItem.bind(tightStore);
  let attempts = 0;
  tightStore.setItem = (k, v) => {
    attempts += 1;
    const parsed = JSON.parse(v);
    if (Object.keys(parsed.bound ?? {}).length > 1) {
      throw new Error('QuotaExceededError');
    }
    origTightSet(k, v);
  };
  assert.equal(await store.bindGuestQuestsToEmail('sam@example.org', ['explore_hub'], tightStore), true);
  assert.equal(attempts, 2);
  const saved = JSON.parse(tightStore.getItem(catalog.storageKey));
  assert.deepEqual(Object.keys(saved.bound), [samHash]);

  // Total failure drops submitted ID from unbound so another account cannot replay it.
  const failStore = makeMemoryStorage();
  store.saveGuestQuest('explore_hub', failStore);
  const origFailSet = failStore.setItem.bind(failStore);
  let failCalls = 0;
  failStore.setItem = (k, v) => {
    failCalls += 1;
    if (failCalls === 1) throw new Error('QuotaExceededError');
    origFailSet(k, v);
  };
  assert.equal(await store.bindGuestQuestsToEmail('sam@example.org', ['explore_hub'], failStore), false);
  assert.deepEqual(store.readGuestQuests(failStore), []);

  // Concurrent saveGuestQuest during async SHA-256 digest is preserved.
  const concStore = makeMemoryStorage();
  store.saveGuestQuest('explore_hub', concStore);
  const origDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  globalThis.crypto.subtle.digest = async (alg, data) => {
    await gate;
    return origDigest(alg, data);
  };
  try {
    const bindPromise = store.bindGuestQuestsToEmail('sam@example.org', ['explore_hub'], concStore);
    store.saveGuestQuest('bonus_challenge', concStore);
    release();
    assert.equal(await bindPromise, true);
  } finally {
    globalThis.crypto.subtle.digest = origDigest;
  }
  assert.deepEqual(store.readGuestQuests(concStore), ['bonus_challenge']);

  // 400 drops, 401 halts immediately, 500 retains for retry.
  const statusStore = makeMemoryStorage();
  store.saveGuestQuest('explore_hub', statusStore);
  store.saveGuestQuest('bonus_challenge', statusStore);
  const res401 = await store.syncGuestQuestsToAccount({
    storage: statusStore,
    fetchImpl: async () => new Response('{}', { status: 401 }),
  });
  assert.deepEqual(res401, {
    synced: [],
    failed: ['explore_hub', 'bonus_challenge'],
    unauthorized: true,
  });
  assert.deepEqual(store.readGuestQuests(statusStore), ['explore_hub', 'bonus_challenge']);

  const resMixed = await store.syncGuestQuestsToAccount({
    storage: statusStore,
    fetchImpl: async (_u, init) => {
      const id = JSON.parse(String(init.body)).quest_id;
      return new Response('{}', { status: id === 'explore_hub' ? 400 : 500 });
    },
  });
  assert.deepEqual(resMixed, { synced: [], failed: ['bonus_challenge'] });
  assert.deepEqual(store.readGuestQuests(statusStore), ['bonus_challenge']);
});

test('ML-DSA-65 signed quest evidence verifies roundtrips, key imports, and DualVerifyKeyring shape', async () => {
  assert.equal(isMlDsa65Supported(), true, 'Node >= 26 must support WebCrypto ML-DSA-65');
  const catalog = createSiteQuestCatalog(makeSampleCatalog());
  const now = 1_800_000_000;

  const pair = await generateQuestEvidenceKeyPair(true);
  const rawSeed = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw-seed', pair.privateKey));
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw-public', pair.publicKey));
  const jwkPub = await globalThis.crypto.subtle.exportKey('jwk', pair.publicKey);
  assert.equal(rawSeed.byteLength, ML_DSA_65_SEED_BYTES);
  assert.equal(rawPub.byteLength, ML_DSA_65_PUBLIC_KEY_BYTES);

  const importedPriv = await importQuestEvidencePrivateKey(bytesToBase64Url(rawSeed), { format: 'raw-seed' });
  const importedPub = await importQuestEvidencePublicKey(bytesToBase64Url(rawPub), { format: 'raw-public' });
  const importedJwkPub = await importQuestEvidencePublicKey(jwkPub, { format: 'jwk' });

  const token = await signQuestEvidence(
    {
      quest_id: 'verify_badge',
      sub: 'member-123',
      iss: 'character-alpha',
      aud: ['site-main', 'character-gamma'],
      evidence: 'badge_check:ok',
    },
    { kid: 'char-alpha-v1', privateKey: importedPriv },
    { nowSeconds: now, ttlSeconds: 300, catalog },
  );

  const parts = token.split('.');
  assert.equal(parts.length, 4);
  assert.equal(parts[0], QUEST_EVIDENCE_TOKEN_VERSION);
  assert.equal(parts[1], 'char-alpha-v1');
  const sigBytes = Uint8Array.from(atob(parts[3].replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  assert.equal(sigBytes.byteLength, ML_DSA_65_SIGNATURE_BYTES);

  // Verify with array keyring and with DualVerifyKeyring ({ mlDsa65Keys }) shape.
  const okArray = await verifyQuestEvidence(
    token,
    [{ kid: 'char-alpha-v1', publicKey: importedPub, issuers: ['character-alpha'] }],
    {
      nowSeconds: now + 10,
      expectedAud: 'site-main',
      expectedIss: 'character-alpha',
      expectedSub: 'member-123',
      expectedQuestId: 'verify_badge',
      catalog,
    },
  );
  assert.equal(okArray.ok, true);
  assert.equal(okArray.algorithm, 'ML-DSA-65');
  assert.equal(okArray.claims.typ, QUEST_EVIDENCE_TOKEN_TYPE);
  assert.equal(okArray.claims.evidence, 'badge_check:ok');

  const okDualShape = await verifyQuestEvidence(
    token,
    { mlDsa65Keys: [{ kid: 'char-alpha-v1', publicKey: importedJwkPub }] },
    { nowSeconds: now + 10, expectedAud: 'character-gamma', catalog },
  );
  assert.equal(okDualShape.ok, true);
});

test('verifyQuestEvidence rejects tampered, expired, oversized, unauthorized, and malformed tokens', async () => {
  const catalog = createSiteQuestCatalog(makeSampleCatalog());
  const now = 1_800_000_000;
  const pair = await generateQuestEvidenceKeyPair(true);
  const otherPair = await generateQuestEvidenceKeyPair(true);
  const keyring = [{ kid: 'k1', publicKey: pair.publicKey }];

  const validToken = await signQuestEvidence(
    {
      quest_id: 'verify_badge',
      sub: 'member-1',
      iss: 'character-alpha',
      aud: 'site-main',
      evidence: 'ok',
    },
    { kid: 'k1', privateKey: pair.privateKey },
    { nowSeconds: now, ttlSeconds: 300, catalog },
  );

  // TOKEN_TOO_LARGE
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { maxTokenBytes: 64 })).code,
    'TOKEN_TOO_LARGE',
  );
  // MALFORMED_TOKEN
  assert.equal((await verifyQuestEvidence('not-a-token', keyring)).code, 'MALFORMED_TOKEN');
  // UNSUPPORTED_VERSION
  assert.equal(
    (await verifyQuestEvidence(validToken.replace(/^v2\./, 'v1.'), keyring)).code,
    'UNSUPPORTED_VERSION',
  );
  // UNKNOWN_KID
  assert.equal(
    (await verifyQuestEvidence(validToken, [{ kid: 'other', publicKey: pair.publicKey }])).code,
    'UNKNOWN_KID',
  );
  // INVALID_SIGNATURE (wrong key)
  assert.equal(
    (await verifyQuestEvidence(validToken, [{ kid: 'k1', publicKey: otherPair.publicKey }])).code,
    'INVALID_SIGNATURE',
  );
  // INVALID_SIGNATURE (tampered payload)
  const parts = validToken.split('.');
  const tamperedPayload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ typ: QUEST_EVIDENCE_TOKEN_TYPE, quest_id: 'hacked' })));
  assert.equal(
    (await verifyQuestEvidence(`${parts[0]}.${parts[1]}.${tamperedPayload}.${parts[3]}`, keyring)).code,
    'INVALID_SIGNATURE',
  );
  // TOKEN_EXPIRED
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now + 400 })).code,
    'TOKEN_EXPIRED',
  );
  // TOKEN_FROM_FUTURE
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now - 100 })).code,
    'TOKEN_FROM_FUTURE',
  );
  // AUDIENCE_MISMATCH
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now, expectedAud: 'other-site' })).code,
    'AUDIENCE_MISMATCH',
  );
  // ISSUER_MISMATCH (expectedIss and per-key issuers)
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now, expectedIss: 'character-beta' })).code,
    'ISSUER_MISMATCH',
  );
  assert.equal(
    (await verifyQuestEvidence(validToken, [{ kid: 'k1', publicKey: pair.publicKey, issuers: ['character-beta'] }], { nowSeconds: now })).code,
    'ISSUER_MISMATCH',
  );
  // SUBJECT_MISMATCH
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now, expectedSub: 'member-2' })).code,
    'SUBJECT_MISMATCH',
  );
  // QUEST_MISMATCH
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now, expectedQuestId: 'explore_hub' })).code,
    'QUEST_MISMATCH',
  );
  // LIFETIME_EXCEEDED
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now, maxLifetimeSeconds: 60 })).code,
    'LIFETIME_EXCEEDED',
  );
  // Invalid caller bounds fail closed instead of bypassing checks.
  for (const badBytes of [Number.NaN, Infinity, 0, -1]) {
    assert.equal(
      (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now, maxTokenBytes: badBytes })).code,
      'TOKEN_TOO_LARGE',
    );
  }
  for (const badLifetime of [Number.NaN, Infinity, 0, -5]) {
    assert.equal(
      (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now, maxLifetimeSeconds: badLifetime })).code,
      'LIFETIME_EXCEEDED',
    );
  }
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { nowSeconds: Number.NaN })).code,
    'TOKEN_EXPIRED',
  );
  assert.equal(
    (await verifyQuestEvidence(validToken, keyring, { nowSeconds: now, clockSkewSeconds: -1 })).code,
    'TOKEN_EXPIRED',
  );
  // Non-array keyEntry.issuers fails closed.
  assert.equal(
    (await verifyQuestEvidence(validToken, [{ kid: 'k1', publicKey: pair.publicKey, issuers: 'character-alpha' }], { nowSeconds: now })).code,
    'ISSUER_MISMATCH',
  );

  // Helper to sign arbitrary payload for claim/type/issuer negative checks.
  async function signRaw(payloadObj) {
    const pB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payloadObj)));
    const signingInput = `v2.k1.${pB64}`;
    const sig = new Uint8Array(
      await globalThis.crypto.subtle.sign('ML-DSA-65', pair.privateKey, new TextEncoder().encode(signingInput)),
    );
    return `${signingInput}.${bytesToBase64Url(sig)}`;
  }

  // INVALID_PAYLOAD (dangerous key)
  assert.equal(
    (await verifyQuestEvidence(await signRaw(JSON.parse('{"__proto__":{"x":1}}')), keyring, { nowSeconds: now })).code,
    'INVALID_PAYLOAD',
  );
  // INVALID_TOKEN_TYPE
  assert.equal(
    (await verifyQuestEvidence(await signRaw({ typ: 'wrong/v1' }), keyring, { nowSeconds: now })).code,
    'INVALID_TOKEN_TYPE',
  );
  // INVALID_CLAIMS
  assert.equal(
    (await verifyQuestEvidence(await signRaw({ typ: QUEST_EVIDENCE_TOKEN_TYPE, quest_id: 'BAD!' }), keyring, { nowSeconds: now })).code,
    'INVALID_CLAIMS',
  );
  // UNKNOWN_QUEST
  const unknownQuestTok = await signRaw({
    typ: QUEST_EVIDENCE_TOKEN_TYPE,
    quest_id: 'unknown_quest',
    sub: 'm1',
    iss: 'character-alpha',
    aud: 'site-main',
    evidence: 'ok',
    iat: now,
    exp: now + 60,
  });
  assert.equal(
    (await verifyQuestEvidence(unknownQuestTok, keyring, { nowSeconds: now, catalog })).code,
    'UNKNOWN_QUEST',
  );
  // UNAUTHORIZED_ISSUER
  const unauthIssuerTok = await signRaw({
    typ: QUEST_EVIDENCE_TOKEN_TYPE,
    quest_id: 'verify_badge',
    sub: 'm1',
    iss: 'rogue-character',
    aud: 'site-main',
    evidence: 'ok',
    iat: now,
    exp: now + 60,
  });
  assert.equal(
    (await verifyQuestEvidence(unauthIssuerTok, keyring, { nowSeconds: now, catalog })).code,
    'UNAUTHORIZED_ISSUER',
  );

  // signQuestEvidence rejects unauthorized issuer when catalog is provided.
  await assert.rejects(
    () =>
      signQuestEvidence(
        {
          quest_id: 'verify_badge',
          sub: 'm1',
          iss: 'rogue-character',
          aud: 'site-main',
          evidence: 'ok',
        },
        { kid: 'k1', privateKey: pair.privateKey },
        { nowSeconds: now, catalog },
      ),
    /not authorized/,
  );
});

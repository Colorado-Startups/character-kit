// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { CHARACTER_AVATARS } from '../../avatars/index.mjs';
import {
  CHARACTER_NPC_BOUNDS,
  CHARACTER_NPC_DEFAULTS,
  CHARACTER_NPC_SCHEMA_ID,
  CHARACTER_NPC_SCHEMA_VERSION,
  CORE_NPC_PROP_IDS,
  createCharacterNpc,
  createCharacterNpcCatalog,
  CREATIVE_NPC_PROP_IDS,
  DEFAULT_NPC_MOVEMENT,
  isNpcMovementMode,
  isNpcPropId,
  NPC_MOVEMENT_MODES,
  NPC_PROP_IDS,
  validateCharacterNpc,
  validateCharacterNpcList,
} from './index.mjs';

const TEN_CHARACTER_FIXTURES = Object.freeze([
  {
    slug: 'assistwen',
    modelUrl: '/art/quests/assistwen.glb',
    posterSrc: '/art/avatars/assistwen-256.webp',
    prop: 'ledger',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Assistwen and join the Colorado Startups Founders Guild.',
    questWhy: 'Triage your inbox, schedule calm calendar slots, and organize Drive files with explicit Seal & Release approval before anything sends.',
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Assistwen is a Hero Agent in Colympus.',
  },
  {
    slug: 'calendriel',
    modelUrl: '/art/quests/calendriel.glb',
    posterSrc: '/art/avatars/calendriel-256.webp',
    prop: 'astrolabe',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Calendriel and join the Colorado Startups Founders Guild.',
    questWhy: 'Launch topic-and-region community event calendars with Noise Shield filtering and ICS, RSS, and /mcp feeds on your own Cloudflare account.',
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Calendriel is a Hero Agent in Colympus.',
  },
  {
    slug: 'gameia',
    modelUrl: '/art/quests/gameia.glb',
    posterSrc: '/art/avatars/gameia-256.webp',
    prop: 'prism',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Gameia and join the Colorado Startups Founders Guild.',
    questWhy: 'Forge AI-connected 3D WebGL worlds on your own Cloudflare Workers account with live GLB inspection and a SHA-256 Wax Seal before launch.',
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Gameia is a Hero Agent in Colympus.',
  },
  {
    slug: 'guildalf',
    modelUrl: '/art/quests/guildalf.glb',
    posterSrc: '/art/avatars/guildalf-256.webp',
    prop: 'staff',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Guildalf and join the Colorado Startups Founders Guild.',
    questWhy: 'Launch open-source founder forums, peer halls, and resetting Sparks karma on your own Cloudflare and GitHub accounts.',
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Guildalf is a Hero Agent in Colympus.',
  },
  {
    slug: 'knowstor',
    modelUrl: '/art/quests/knowstor.glb',
    posterSrc: '/art/avatars/knowstor-256.webp',
    prop: 'scroll',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Knowstor and join the Colorado Startups Founders Guild.',
    questWhy: 'Build and sync AI-searchable guides and verified community resource hubs with 16 automated safety checks and read-only /mcp discovery on your own Cloudflare account.',
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Knowstor is a Hero Agent in Colympus.',
  },
  {
    slug: 'leaderbeard',
    modelUrl: '/art/quests/leaderbeard.glb',
    posterSrc: '/art/avatars/leaderbeard-256.webp',
    prop: 'spyglass',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Leaderbeard and join the Colorado Startups Founders Guild.',
    questWhy: 'Publish verified Proof ($) and Bayesian Community Karma leaderboards on your own Cloudflare and GitHub accounts without storing private financials in git.',
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Leaderbeard is a Hero Agent in Colympus.',
  },
  {
    slug: 'legallas',
    modelUrl: '/art/quests/legallas.glb',
    posterSrc: '/art/avatars/legallas-256.webp',
    prop: 'scales',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Legallas and join the Colorado Startups Founders Guild.',
    questWhy: 'Organize private startup formation, fundraising, and diligence data rooms in your own Cloudflare account with explicit Approve review before anything deploys.',
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Legallas is a Hero Agent in Colympus.',
  },
  {
    slug: 'linken',
    modelUrl: '/art/characters/linken-ocarina.glb',
    posterSrc: '/art/characters/linken-preview.webp',
    prop: 'ocarina',
    baseYaw: 0.08,
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Linken and join the Colorado Startups Founders Guild.',
    questWhy: "Become a LinkedIn Hero, fight comment trolls, and be a Top Voice using your own open-weight model on Cloudflare guided by Linken's documentation, or connect the AI apps you already use.",
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Linken is a Hero Agent in Colympus.',
  },
  {
    slug: 'perkules',
    modelUrl: '/art/quests/perkules.glb',
    posterSrc: '/art/avatars/perkules-256.webp',
    prop: 'coin',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Perkules and join the Colorado Startups Founders Guild.',
    questWhy: 'Launch a topic-first, trap-checked Perks Hub on $0 cardless Cloudflare Workers and D1 while keeping exclusive sponsor codes private.',
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Perkules is a Hero Agent in Colympus.',
  },
  {
    slug: 'webseidon',
    modelUrl: '/art/quests/webseidon.glb',
    posterSrc: '/art/avatars/webseidon-256.webp',
    prop: 'trident',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app to unlock Webseidon and join the Colorado Startups Founders Guild.',
    questWhy: 'Build and deploy fast Astro sites on your own Cloudflare Workers account with Harbor quality checks and explicit approval before launch.',
    questReward: 'Colympus App + Founders Guild',
    disclosure: 'Webseidon is a Hero Agent in Colympus.',
  },
]);

function makeBaseNpc(overrides = {}) {
  return { ...TEN_CHARACTER_FIXTURES[6], ...overrides };
}

test('character-npc.schema.json aligns with exported constants and patterns', () => {
  const schemaText = readFileSync(new URL('./character-npc.schema.json', import.meta.url), 'utf8');
  const schema = JSON.parse(schemaText);

  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(
    schema.$id,
    'https://github.com/Colorado-Startups/character-kit/blob/main/packages/game/character-npc.schema.json',
  );
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, [
    'slug',
    'modelUrl',
    'posterSrc',
    'questTitle',
    'questTask',
    'questWhy',
    'questReward',
    'disclosure',
  ]);
  assert.equal(schema.properties.schema.const, CHARACTER_NPC_SCHEMA_ID);
  assert.equal(schema.properties.version.const, CHARACTER_NPC_SCHEMA_VERSION);
  assert.deepEqual(schema.properties.prop.enum, [...NPC_PROP_IDS]);
  assert.deepEqual(schema.properties.defaultMovement.enum, [...NPC_MOVEMENT_MODES]);
  assert.equal(schema.properties.defaultMovement.default, DEFAULT_NPC_MOVEMENT);
  assert.equal(schema.properties.movements.additionalProperties, false);
  assert.equal(schema.properties.movements.minProperties, 1);
  assert.equal(CORE_NPC_PROP_IDS.length, 10);
  assert.equal(CREATIVE_NPC_PROP_IDS.length, 5);
  assert.equal(NPC_PROP_IDS.length, 15);

  for (const field of ['baseYaw', 'cameraY', 'cameraZ']) {
    assert.equal(schema.properties[field].minimum, CHARACTER_NPC_BOUNDS[field].min);
    assert.equal(schema.properties[field].maximum, CHARACTER_NPC_BOUNDS[field].max);
    assert.equal(schema.properties[field].default, CHARACTER_NPC_DEFAULTS[field]);
  }

  const slugRe = new RegExp(schema.properties.slug.pattern);
  const modelRe = new RegExp(schema.properties.modelUrl.pattern);
  const posterRe = new RegExp(schema.properties.posterSrc.pattern);
  const textRe = new RegExp(schema.properties.questTitle.pattern);

  for (const field of ['questTask', 'questWhy', 'questReward', 'disclosure']) {
    assert.equal(schema.properties[field].pattern, schema.properties.questTitle.pattern);
  }

  for (const goodSlug of ['linken', 'assistwen', 'hero-2']) {
    assert.equal(slugRe.test(goodSlug), true);
    assert.equal(validateCharacterNpc(makeBaseNpc({ slug: goodSlug })).ok, true);
  }
  for (const badSlug of ['Linken', 'bad_slug', '../evil', '', '9hero']) {
    assert.equal(slugRe.test(badSlug), false);
    assert.equal(validateCharacterNpc(makeBaseNpc({ slug: badSlug })).ok, false);
  }

  for (const goodModel of [
    '/art/characters/linken-ocarina.glb',
    './models/assistwen.glb',
    'https://coloradostartups.org/art/characters/linken-ocarina.glb?v=1',
  ]) {
    assert.equal(modelRe.test(goodModel), true, `schema should accept modelUrl: ${goodModel}`);
    assert.equal(validateCharacterNpc(makeBaseNpc({ modelUrl: goodModel })).ok, true);
  }
  for (const badModel of [
    'http://example.org/a.glb',
    'javascript:alert(1).glb',
    'data:model/gltf-binary;base64,AA.glb',
    '//evil.example/a.glb',
    '/art/../secret.glb',
    './../secret.glb',
    'https://user:pass@example.org/a.glb',
    'https://-bad.example.org/a.glb',
    'https://bad-.example.org/a.glb',
    '/art/characters/linken.png',
    'models/linken.glb',
  ]) {
    assert.equal(modelRe.test(badModel), false, `schema should reject modelUrl: ${badModel}`);
    assert.equal(validateCharacterNpc(makeBaseNpc({ modelUrl: badModel })).ok, false);
  }

  for (const goodPoster of [
    '/art/characters/linken-preview.webp',
    './avatars/assistwen-512.png',
    'https://coloradostartups.org/art/avatars/linken.png',
    '/art/avatars/gameia.avif',
    '/art/avatars/gameia.jpg',
    '/art/avatars/gameia.jpeg',
  ]) {
    assert.equal(posterRe.test(goodPoster), true, `schema should accept posterSrc: ${goodPoster}`);
    assert.equal(validateCharacterNpc(makeBaseNpc({ posterSrc: goodPoster })).ok, true);
  }
  for (const badPoster of [
    'http://example.org/a.png',
    'javascript:alert(1)',
    'data:image/png;base64,AA',
    '//evil.example/a.png',
    '/art/../secret.png',
    '/art/a"onload=.png',
    '/art/a.svg',
    '/art/a.glb',
  ]) {
    assert.equal(posterRe.test(badPoster), false, `schema should reject posterSrc: ${badPoster}`);
    assert.equal(validateCharacterNpc(makeBaseNpc({ posterSrc: badPoster })).ok, false);
  }

  for (const goodText of ['Download Colympus', 'A', 'Colympus App + Founders Guild']) {
    assert.equal(textRe.test(goodText), true);
    assert.equal(validateCharacterNpc(makeBaseNpc({ questTitle: goodText })).ok, true);
  }
  for (const badText of ['', '   ', 'line\nbreak', 'tab\tchar', 'A\u0000B', '\u0000']) {
    assert.equal(textRe.test(badText), false);
    assert.equal(validateCharacterNpc(makeBaseNpc({ questTitle: badText })).ok, false);
  }
});

test('all 10 character fixtures pass validation and align 1:1 with canonical avatars manifest', () => {
  const canonicalIds = CHARACTER_AVATARS.map((entry) => entry.id);
  const fixtureSlugs = TEN_CHARACTER_FIXTURES.map((entry) => entry.slug);
  assert.deepEqual(fixtureSlugs, canonicalIds);

  const listResult = validateCharacterNpcList(TEN_CHARACTER_FIXTURES);
  assert.equal(listResult.ok, true);
  assert.deepEqual(listResult.errors, []);
  assert.equal(listResult.npcs.length, 10);
  assert.equal(Object.isFrozen(listResult.npcs), true);

  for (const npc of listResult.npcs) {
    assert.equal(npc.schema, CHARACTER_NPC_SCHEMA_ID);
    assert.equal(npc.version, CHARACTER_NPC_SCHEMA_VERSION);
    assert.equal(isNpcPropId(npc.prop), true);
    assert.equal(Object.isFrozen(npc), true);
    assert.equal(npc.cameraY, CHARACTER_NPC_DEFAULTS.cameraY);
    assert.equal(npc.cameraZ, CHARACTER_NPC_DEFAULTS.cameraZ);
  }

  const linken = listResult.npcs.find((n) => n.slug === 'linken');
  assert.equal(linken.baseYaw, 0.08);
  assert.equal(linken.modelUrl, '/art/characters/linken-ocarina.glb');
  assert.equal(linken.posterSrc, '/art/characters/linken-preview.webp');

  const catalog = createCharacterNpcCatalog(TEN_CHARACTER_FIXTURES);
  assert.deepEqual(catalog.slugs, canonicalIds);
  assert.equal(catalog.hasNpc('linken'), true);
  assert.equal(catalog.getNpc('linken')?.prop, 'ocarina');
  assert.equal(catalog.hasNpc('__proto__'), false);
  assert.equal(catalog.getNpc('constructor'), undefined);
  assert.equal(catalog.getNpc('toString'), undefined);
  assert.equal(catalog.getNpc('unknown'), undefined);

  // Colympus-style dot-relative paths and explicit camera fields.
  const colympusNpc = createCharacterNpc({
    schema: CHARACTER_NPC_SCHEMA_ID,
    version: CHARACTER_NPC_SCHEMA_VERSION,
    slug: 'assistwen',
    modelUrl: './models/assistwen.glb',
    posterSrc: './avatars/assistwen-512.png',
    prop: 'ledger',
    baseYaw: -0,
    cameraY: 1.02,
    cameraZ: 3.85,
    questTitle: 'Triage 12 unread investor threads',
    questTask: 'Review and prioritize 12 unread threads in Sample Mode.',
    questWhy: 'Keep founder communications calm with explicit approval gates.',
    questReward: '120 XP',
    disclosure: 'Assistwen is a Hero Agent in Colympus.',
  });
  assert.equal(Object.is(colympusNpc.baseYaw, 0), true);

  // Supplementary Unicode code points count as 1 character to match JSON Schema Draft 2020-12.
  const exactEmojiTitle = `${'\u{1F9ED} '} ${'a'.repeat(157)}`;
  assert.equal([...exactEmojiTitle].length, 160);
  assert.equal(exactEmojiTitle.length, 161);
  assert.equal(validateCharacterNpc(makeBaseNpc({ questTitle: exactEmojiTitle })).ok, true);
  assert.equal(validateCharacterNpc(makeBaseNpc({ questTitle: `${exactEmojiTitle}x` })).ok, false);

  // Minimal required fields apply defaults and omit prop cleanly.
  const minimal = createCharacterNpc({
    slug: 'linken',
    modelUrl: 'https://coloradostartups.org/art/characters/linken-ocarina.glb?v=1',
    posterSrc: 'https://coloradostartups.org/art/avatars/linken.png',
    questTitle: 'Download the Colympus App',
    questTask: 'Download the Colympus desktop app.',
    questWhy: 'Unlock Linken inside Colympus.',
    questReward: 'Colympus App',
    disclosure: 'Linken is a Hero Agent in Colympus.',
  });
  assert.equal('prop' in minimal, false);
  assert.equal(minimal.baseYaw, 0);
  assert.equal(minimal.cameraY, 1.02);
  assert.equal(minimal.cameraZ, 3.85);
});

test('validateCharacterNpc rejects malformed, unsafe, out-of-range, and missing-field records', () => {
  const requiredFields = [
    'slug',
    'modelUrl',
    'posterSrc',
    'questTitle',
    'questTask',
    'questWhy',
    'questReward',
    'disclosure',
  ];

  for (const field of requiredFields) {
    const missing = makeBaseNpc();
    delete missing[field];
    const res = validateCharacterNpc(missing);
    assert.equal(res.ok, false, `expected failure when missing ${field}`);
    assert.equal(res.npc, null);
    assert.match(res.errors.join('; '), new RegExp(field));
  }

  const badCases = [
    ['null', null, /plain object/],
    ['array', [], /plain object/],
    ['string', 'npc', /plain object/],
    ['prototype pollution', JSON.parse('{"__proto__":{"polluted":true}}'), /prototype/],
    ['inherited prototype object', Object.assign(Object.create(makeBaseNpc()), {}), /plain object/],
    ['unknown key', makeBaseNpc({ extra: true }), /unknown property: extra/],
    ['unknown cameraX', makeBaseNpc({ cameraX: 1 }), /unknown property: cameraX/],
    ['wrong schema', makeBaseNpc({ schema: 'other/v1' }), /schema must equal/],
    ['wrong version int', makeBaseNpc({ version: 2 }), /version must equal/],
    ['wrong version float', makeBaseNpc({ version: 1.5 }), /version must equal/],
    ['wrong version string', makeBaseNpc({ version: '1' }), /version must equal/],
    ['invalid port', makeBaseNpc({ modelUrl: 'https://example.org:99999/a.glb' }), /modelUrl/],
    ['loopback ipv4 host', makeBaseNpc({ modelUrl: 'https://127.0.0.1/a.glb' }), /modelUrl/],
    ['metadata ipv4 host', makeBaseNpc({ modelUrl: 'https://169.254.169.254/a.glb' }), /modelUrl/],
    ['local domain host', makeBaseNpc({ posterSrc: 'https://host.local/a.png' }), /posterSrc/],
    ['internal domain host', makeBaseNpc({ posterSrc: 'https://host.internal/a.png' }), /posterSrc/],
    ['localhost subdomain host', makeBaseNpc({ posterSrc: 'https://sub.localhost/a.png' }), /posterSrc/],
    ['bad prop', makeBaseNpc({ prop: 'sword' }), /prop must be one of/],
    ['empty prop', makeBaseNpc({ prop: '' }), /prop must be one of/],
    ['numeric prop', makeBaseNpc({ prop: 123 }), /prop must be one of/],
    ['baseYaw NaN', makeBaseNpc({ baseYaw: Number.NaN }), /baseYaw/],
    ['baseYaw Infinity', makeBaseNpc({ baseYaw: Number.POSITIVE_INFINITY }), /baseYaw/],
    ['baseYaw -Infinity', makeBaseNpc({ baseYaw: Number.NEGATIVE_INFINITY }), /baseYaw/],
    ['baseYaw string', makeBaseNpc({ baseYaw: '0' }), /baseYaw/],
    ['baseYaw low', makeBaseNpc({ baseYaw: -7 }), /baseYaw/],
    ['baseYaw high', makeBaseNpc({ baseYaw: 7 }), /baseYaw/],
    ['cameraY zero', makeBaseNpc({ cameraY: 0 }), /cameraY/],
    ['cameraY neg', makeBaseNpc({ cameraY: -0.5 }), /cameraY/],
    ['cameraY high', makeBaseNpc({ cameraY: 6 }), /cameraY/],
    ['cameraY string', makeBaseNpc({ cameraY: '1.02' }), /cameraY/],
    ['cameraZ low', makeBaseNpc({ cameraZ: 0.2 }), /cameraZ/],
    ['cameraZ high', makeBaseNpc({ cameraZ: 20 }), /cameraZ/],
    ['cameraZ NaN', makeBaseNpc({ cameraZ: Number.NaN }), /cameraZ/],
    ['questTitle too long', makeBaseNpc({ questTitle: 'a'.repeat(161) }), /questTitle/],
    ['questTask too long', makeBaseNpc({ questTask: 'a'.repeat(501) }), /questTask/],
    ['questWhy too long', makeBaseNpc({ questWhy: 'a'.repeat(501) }), /questWhy/],
    ['questReward too long', makeBaseNpc({ questReward: 'a'.repeat(161) }), /questReward/],
    ['disclosure too long', makeBaseNpc({ disclosure: 'a'.repeat(301) }), /disclosure/],
  ];

  for (const [label, candidate, pattern] of badCases) {
    const res = validateCharacterNpc(candidate);
    assert.equal(res.ok, false, `expected failure for ${label}`);
    assert.equal(res.npc, null);
    assert.match(res.errors.join('; '), pattern, `unexpected error for ${label}: ${res.errors.join('; ')}`);
  }

  assert.throws(() => createCharacterNpc(makeBaseNpc({ slug: 'INVALID' })), TypeError);

  const cyclic = makeBaseNpc();
  cyclic.self = cyclic;
  assert.equal(validateCharacterNpc(cyclic).ok, false);

  assert.equal(validateCharacterNpcList('not-an-array').ok, false);
  assert.equal(validateCharacterNpcList([]).ok, false);
  assert.equal(validateCharacterNpcList([makeBaseNpc(), makeBaseNpc()]).ok, false);
  assert.equal(validateCharacterNpcList([makeBaseNpc(), makeBaseNpc({ slug: 'INVALID' })]).ok, false);
  assert.throws(() => createCharacterNpcCatalog([makeBaseNpc(), makeBaseNpc()]), TypeError);
});

test('contract files and fixtures contain zero unescaped franchise terms and zero Three.js or node: imports', () => {
  const escapedPatterns = [
    '\\b\\x69\\x72\\x6f\\x6e\\x66\\x6f\\x72\\x67\\x65\\b',
    '\\b\\x65\\x72\\x65\\x62\\x6f\\x72\\b',
    '\\b\\x6d\\x6f\\x72\\x69\\x61\\b',
    '\\b\\x6d\\x69\\x64\\x64\\x6c\\x65-\\x65\\x61\\x72\\x74\\x68\\b',
    '\\b\\x74\\x6f\\x6c\\x6b\\x69\\x65\\x6e\\w*',
    '\\b\\x77\\x61\\x72\\x63\\x72\\x61\\x66\\x74\\b',
    '\\b\\x61\\x7a\\x65\\x72\\x6f\\x74\\x68\\b',
    '\\b\\x73\\x74\\x6f\\x72\\x6d\\x77\\x69\\x6e\\x64\\b',
    '\\b\\x6e\\x69\\x6e\\x74\\x65\\x6e\\x64\\x6f\\b',
    '\\b\\x68\\x79\\x72\\x75\\x6c\\x65\\b',
    '\\b\\x74\\x72\\x69\\x66\\x6f\\x72\\x63\\x65\\b',
    '\\b\\x6f\\x63\\x61\\x72\\x69\\x6e\\x61\\s+\\x6f\\x66\\s+\\x74\\x69\\x6d\\x65\\b',
    '\\b\\x6c\\x65\\x67\\x65\\x6e\\x64\\s+\\x6f\\x66\\s+\\x7a\\x65\\x6c\\x64\\x61\\b',
    '\\b\\x67\\x61\\x6e\\x64\\x61\\x6c\\x66\\b',
    '\\b\\x66\\x72\\x6f\\x64\\x6f\\b',
    '\\b\\x6c\\x65\\x67\\x6f\\x6c\\x61\\x73\\b',
    '\\b\\x67\\x61\\x6c\\x61\\x64\\x72\\x69\\x65\\x6c\\b',
    '\\b\\x70\\x6f\\x6b[\\x65\\u00e9]\\x6d\\x6f\\x6e\\b',
    '\\b\\x68\\x61\\x72\\x72\\x79\\s+\\x70\\x6f\\x74\\x74\\x65\\x72\\b',
    '\\b\\x77\\x6f\\x77-\\x73\\x74\\x79\\x6c\\x65\\b',
  ];
  const franchiseRe = new RegExp(escapedPatterns.join('|'), 'i');

  const files = [
    'character-npc.schema.json',
    'character-npc.mjs',
    'character-npc.d.ts',
  ];
  for (const file of files) {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    const match = text.match(franchiseRe);
    assert.equal(match, null, `${file} must not contain franchise term: ${match?.[0]}`);
  }

  const fixturesJson = JSON.stringify(TEN_CHARACTER_FIXTURES);
  const fixtureMatch = fixturesJson.match(franchiseRe);
  assert.equal(fixtureMatch, null, `fixtures must not contain franchise term: ${fixtureMatch?.[0]}`);

  const moduleSource = readFileSync(new URL('./character-npc.mjs', import.meta.url), 'utf8');
  assert.equal(/\bfrom\s+['"]three(?:\/|['"])|\bimport\s*\(\s*['"]three/.test(moduleSource), false);
  assert.equal(/\bfrom\s+['"]node:/.test(moduleSource), false);
  assert.equal(/\bimport\s*\(\s*['"]node:/.test(moduleSource), false);
});

test('defaultMovement and movements validate single-clip and multi-clip configs cleanly', () => {
  assert.deepEqual(NPC_MOVEMENT_MODES, ['greeting', 'dance', 'battle']);
  assert.equal(DEFAULT_NPC_MOVEMENT, 'greeting');
  assert.equal(isNpcMovementMode('greeting'), true);
  assert.equal(isNpcMovementMode('dance'), true);
  assert.equal(isNpcMovementMode('battle'), true);
  assert.equal(isNpcMovementMode('idle'), false);
  assert.equal(isNpcMovementMode('__proto__'), false);

  const legacy = createCharacterNpc(makeBaseNpc());
  assert.equal('defaultMovement' in legacy, false);
  assert.equal('movements' in legacy, false);

  const single = createCharacterNpc(
    makeBaseNpc({
      defaultMovement: 'greeting',
      movements: {
        greeting: 'Greeting_Warm_Welcome',
        dance: 'Dance_Hip_Hop_Dance_2',
        battle: 'Battle_Sword_Judgment',
      },
    }),
  );
  assert.equal(single.defaultMovement, 'greeting');
  assert.equal(Object.isFrozen(single.movements), true);
  assert.equal(single.movements.greeting, 'Greeting_Warm_Welcome');
  assert.equal(single.movements.dance, 'Dance_Hip_Hop_Dance_2');
  assert.equal(single.movements.battle, 'Battle_Sword_Judgment');

  const multi = createCharacterNpc(
    makeBaseNpc({
      slug: 'linken',
      modelUrl: '/art/characters/linken-ocarina.glb',
      posterSrc: '/art/characters/linken-preview.webp',
      defaultMovement: 'greeting',
      movements: {
        greeting: ['Greeting_Energetic_Wave', 'Greeting_Energetic_Talk'],
        dance: [
          'Dance_Step_Hip_Hop_Dance',
          'Dance_One_Arm_Handstand',
          'Dance_Hip_Hop_Dance_2',
          'Dance_Handstand_Flip',
          'Dance_Breakdance_1990',
        ],
        battle: 'Battle_Double_Blade_Spin',
      },
    }),
  );
  assert.equal(Object.isFrozen(multi.movements.dance), true);
  assert.equal(multi.movements.dance.length, 5);

  const badMovementCases = [
    ['invalid defaultMovement', makeBaseNpc({ defaultMovement: 'idle' }), /defaultMovement/],
    ['numeric defaultMovement', makeBaseNpc({ defaultMovement: 1 }), /defaultMovement/],
    ['non-object movements', makeBaseNpc({ movements: 'greeting' }), /movements must be a plain object/],
    ['empty movements object', makeBaseNpc({ movements: {} }), /at least 1 movement mode/],
    ['unknown movement key', makeBaseNpc({ movements: { idle: 'Idle' } }), /unknown mode: idle/],
    ['proto pollution in movements', makeBaseNpc({ movements: JSON.parse('{"__proto__":{"polluted":true},"greeting":"Greet"}') }), /prototype/],
    ['empty clip string', makeBaseNpc({ movements: { greeting: '' } }), /movements\.greeting/],
    ['unsafe clip path traversal', makeBaseNpc({ movements: { greeting: '../evil' } }), /movements\.greeting/],
    ['clip with spaces', makeBaseNpc({ movements: { dance: 'Hip Hop' } }), /movements\.dance/],
    ['clip with control char', makeBaseNpc({ movements: { battle: 'Hit\nNow' } }), /movements\.battle/],
    ['clip too long', makeBaseNpc({ movements: { greeting: 'a'.repeat(121) } }), /movements\.greeting/],
    ['empty clip array', makeBaseNpc({ movements: { dance: [] } }), /between 1 and 16/],
    ['duplicate clip in array', makeBaseNpc({ movements: { dance: ['Dance_A', 'Dance_A'] } }), /duplicates/],
    ['too many clips in array', makeBaseNpc({ movements: { dance: Array.from({ length: 17 }, (_, i) => `Dance_${i}`) } }), /between 1 and 16/],
  ];

  for (const [label, candidate, pattern] of badMovementCases) {
    const res = validateCharacterNpc(candidate);
    assert.equal(res.ok, false, `expected failure for ${label}`);
    assert.match(res.errors.join('; '), pattern, `unexpected error for ${label}: ${res.errors.join('; ')}`);
  }
});

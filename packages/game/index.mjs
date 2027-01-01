// SPDX-License-Identifier: Apache-2.0
// Barrel export for @colorado-startups/character-kit/game (pure Web Standards ESM).

export { createQuestEngine, levelFromXp } from '../app/quests.mjs';
export { createApprovalSeal, createTriageDeck } from './arena.mjs';
export { createGameAudioBus, createProceduralSfx } from './audio.mjs';
export { createBossAuditEngine, DEFAULT_SHIELD_CATEGORIES } from './bosses.mjs';
export { createGameMcpTools } from './mcp-tools.mjs';
export { createGameSession } from './session.mjs';
export {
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
} from './character-npc.mjs';
export {
  createGuestQuestStore,
  createSiteQuestCatalog,
  DEFAULT_EVIDENCE_CLOCK_SKEW_SECONDS,
  DEFAULT_EVIDENCE_TTL_SECONDS,
  DEFAULT_GUEST_QUESTS_STORAGE_KEY,
  DEFAULT_MAX_BOUND_IDENTITIES,
  DEFAULT_MAX_EVIDENCE_BYTES,
  DEFAULT_MAX_EVIDENCE_LIFETIME_SECONDS,
  generateQuestEvidenceKeyPair,
  hashEmailForGuestQuests,
  importQuestEvidencePrivateKey,
  importQuestEvidencePublicKey,
  isMlDsa65Supported,
  ML_DSA_65_ALGORITHM,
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
} from './site-quests.mjs';
export {
  assertStrictCspHtml,
  buildMinimalGlb,
  createStageController,
  DEFAULT_GLB_LIMITS,
  DEFAULT_STAGE_CSP,
  inspectGlbSummary,
  validateGlbBuffer,
} from './stage.mjs';
export { createStageViewerAdapter, RECOMMENDED_GLB_MAX_BYTES } from './stage-viewer.mjs';

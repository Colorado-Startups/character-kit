// SPDX-License-Identifier: Apache-2.0
// Barrel export for @colorado-startups/character-kit/game (pure Web Standards ESM).

export { createQuestEngine, levelFromXp } from '../app/quests.mjs';
export { createApprovalSeal, createTriageDeck } from './arena.mjs';
export { createGameAudioBus, createProceduralSfx } from './audio.mjs';
export { createBossAuditEngine, DEFAULT_SHIELD_CATEGORIES } from './bosses.mjs';
export { createGameMcpTools } from './mcp-tools.mjs';
export { createGameSession } from './session.mjs';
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

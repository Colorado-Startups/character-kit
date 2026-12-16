// SPDX-License-Identifier: Apache-2.0
// Barrel export for @colorado-startups/character-kit/game (pure Web Standards ESM).

export { createQuestEngine, levelFromXp } from '../app/quests.mjs';
export { createBossAuditEngine, DEFAULT_SHIELD_CATEGORIES } from './bosses.mjs';
export {
  assertStrictCspHtml,
  buildMinimalGlb,
  createStageController,
  DEFAULT_GLB_LIMITS,
  DEFAULT_STAGE_CSP,
  validateGlbBuffer,
} from './stage.mjs';
export { createGameMcpTools } from './mcp-tools.mjs';

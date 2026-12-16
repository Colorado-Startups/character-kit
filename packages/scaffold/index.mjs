// SPDX-License-Identifier: Apache-2.0
// Barrel export for @colorado-startups/character-kit/scaffold.

import { STARTER_ARCHETYPES, validateBlueprint } from './schema.mjs';
import {
  generateBlueprintYaml,
  generateEngineFiles,
  generateStoreProFiles,
} from './templates.mjs';

export { STARTER_ARCHETYPES, validateBlueprint } from './schema.mjs';
export {
  generateBlueprintYaml,
  generateEngineFiles,
  generateStoreProFiles,
} from './templates.mjs';

/**
 * Validates a Character App Blueprint and emits deterministic file maps for
 * the public OSS engine and optional private `-pro` Store wrapper.
 */
export function scaffoldCharacterApp(input) {
  const checked = validateBlueprint(input);
  if (!checked.ok || !checked.blueprint) {
    throw new TypeError(`Invalid Character App Blueprint: ${checked.errors.join('; ')}`);
  }
  const bp = checked.blueprint;
  const engineFiles = generateEngineFiles(bp);
  const storeProFiles = bp.distribution.storePro ? generateStoreProFiles(bp) : {};
  return {
    ok: true,
    blueprint: bp,
    engineFiles,
    storeProFiles,
  };
}

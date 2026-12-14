// SPDX-License-Identifier: Apache-2.0
// AI client UI card builder powered directly by registry/ai-clients.json.

import { filterClientsForApp, renderClientRecipe } from '../../registry/index.mjs';

export const DISTRIBUTIONS = new Set(['store', 'linux']);

export function buildClientCards(opts) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError('buildClientCards requires an options object');
  }
  const distribution = opts.distribution || 'store';
  if (!DISTRIBUTIONS.has(distribution)) {
    throw new TypeError(`Invalid distribution: ${distribution}`);
  }
  const clients = filterClientsForApp(opts.clientIds);
  const cards = [];

  for (const client of clients) {
    if (distribution === 'store' && client.storeSafe === false) {
      continue;
    }
    const recipe = renderClientRecipe(client, opts.appConfig);
    const supportsLocalConfigWrite = distribution === 'linux'
      && recipe.configFormat !== 'portal'
      && typeof recipe.configPath === 'string'
      && recipe.configPath.length > 0;

    cards.push({
      ...recipe,
      distribution,
      canCopyUrl: true,
      canCopyCli: Boolean(recipe.remoteCli || recipe.stdioCli),
      canCopyConfig: Boolean(recipe.remoteConfig || recipe.stdioConfig),
      canOpenDeeplink: Boolean(recipe.deeplink),
      canSavePanel: true,
      canWriteConfigFile: supportsLocalConfigWrite,
    });
  }

  return cards;
}

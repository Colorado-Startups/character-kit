// SPDX-License-Identifier: Apache-2.0
// Barrel export for @colorado-startups/character-kit/connect.

export {
  detectInstalledClients,
  parseConnectCli,
  removeClientConfig,
  resolveClientConfigPath,
  runConnectCli,
  writeClientConfig,
} from '@colorado-startups/ai-application-connectors/connect';
export { removeLocalClientConfig, renderLocalClientConfig, writeLocalClientConfig } from './local.mjs';

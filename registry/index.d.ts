// SPDX-License-Identifier: Apache-2.0

export type ClientConfigFormat = 'json' | 'toml' | 'yaml' | 'portal';
export type ClientTransport = 'streamable-http' | 'stdio';
export type RemoteConfigKind =
  | 'mcpServers'
  | 'zedContextServers'
  | 'opencodeMcp'
  | 'gooseYaml'
  | 'tomlMcpServers'
  | 'vscodeServers'
  | 'windsurfServerUrl';

export interface AiClientEntry {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly name: string;
  readonly configPath: string;
  readonly configFormat: ClientConfigFormat;
  readonly transports: readonly ClientTransport[];
  readonly storeSafe: boolean;
  readonly docUrl: string;
  readonly checkedAt: string;
  readonly remoteCliTemplate: string | null;
  readonly stdioCliTemplate: string | null;
  readonly deeplinkTemplate: string | null;
  readonly remoteConfigKind: RemoteConfigKind;
  readonly stepsTemplate: readonly string[];
}

export interface AiClientsRegistry {
  readonly schemaVersion: string;
  readonly checkedAt: string;
  readonly clients: readonly AiClientEntry[];
}

export interface AppRecipeConfig {
  slug: string;
  name: string;
  mcpUrl: string;
  stdioPackage?: string | null;
}

export interface RenderedClientRecipe {
  id: string;
  name: string;
  configPath: string;
  configFormat: ClientConfigFormat;
  docUrl: string;
  checkedAt: string;
  deeplink: string | null;
  remoteCli: string | null;
  stdioCli: string | null;
  remoteConfig: string;
  stdioConfig: string | null;
  steps: string[];
}

export const REGISTRY_VERSION: string;
export const CHECKED_AT: string;
export const AI_CLIENTS: readonly AiClientEntry[];
export const PRC_EXCLUDED_TOKENS: ReadonlySet<string>;
export const PRC_BLOCKED_DOMAINS: readonly string[];

export function isBlockedPrcHost(hostname: string): boolean;
export function isAllowedAiClient(nameOrId: string): boolean;
export function resolveClientId(idOrAlias: string): string | null;
export function getClient(idOrAlias: string): AiClientEntry | null;
export function filterClientsForApp(ids: readonly string[]): AiClientEntry[];
export function renderClientRecipe(clientOrId: string | AiClientEntry, appConfig: AppRecipeConfig): RenderedClientRecipe;
export function validateRegistry(registry?: AiClientsRegistry): { count: number; checkedAt: string };

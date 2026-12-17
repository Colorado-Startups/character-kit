// SPDX-License-Identifier: Apache-2.0

export interface ZipEntry {
  path: string;
  content: string | Uint8Array;
}

export interface PackToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    title: string;
    [key: string]: unknown;
  };
}

export interface ServerJsonConfig {
  name: string;
  title: string;
  description: string;
  version: string;
  websiteUrl: string;
  repository: {
    url: string;
    source?: string;
  };
  remotes: Array<{
    type?: string;
    url: string;
    variables?: Record<string, unknown>;
  }>;
  tools?: PackToolDefinition[];
}

export interface McpbPlatformOverride {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface McpbServerConfig {
  type: 'node' | 'python' | 'binary';
  entry_point: string;
  mcp_config: {
    command: string;
    args?: string[];
    env?: Record<string, string>;
    platform_overrides?: Record<string, McpbPlatformOverride>;
  };
}

export interface McpbConfig {
  id: string;
  displayName?: string;
  title?: string;
  version: string;
  description: string;
  license?: string;
  homepage?: string;
  documentation?: string;
  author?: {
    name?: string;
    url?: string;
  };
  server: McpbServerConfig;
  tools?: PackToolDefinition[];
  files?: ZipEntry[];
}

export interface OpenAiOAuthConfig {
  client: {
    mode: 'dcr' | 'provided' | 'cimd';
    clientId?: string;
    tokenEndpointAuthMethod?: string;
  };
  authorizationUrl: string;
  tokenUrl: string;
  registrationUrl?: string;
  authorizationServerBase?: string;
  resource?: string;
  baseScopes?: string[];
  defaultScopes?: string[];
}

export interface OpenAiPluginConfig {
  id: string;
  displayName?: string;
  title?: string;
  shortDescription: string;
  longDescription?: string;
  description?: string;
  version: string;
  developerName?: string;
  category?: string;
  capabilities?: string[];
  license?: string;
  websiteURL?: string;
  websiteUrl?: string;
  supportURL: string;
  privacyPolicyURL: string;
  termsOfServiceURL?: string;
  termsUrl?: string;
  mcpUrl: string;
  authType?: 'none' | 'oauth';
  oauth?: OpenAiOAuthConfig;
  defaultPrompt?: string[];
  composerIconPath?: string;
  logoPath?: string;
  brandColor?: string;
  pluginSchema?: string;
  mcpSchema?: string;
  skillMarkdown?: string;
  tools?: PackToolDefinition[];
  assets?: ZipEntry[];
}

export interface M365Config {
  id: string;
  appId: string;
  name?: string;
  title?: string;
  shortDescription: string;
  longDescription?: string;
  instructions?: string;
  version: string;
  developerName?: string;
  websiteUrl: string;
  privacyUrl: string;
  termsOfUseUrl?: string;
  termsUrl?: string;
  mcpUrl: string;
  colorIcon?: string;
  outlineIcon?: string;
  accentColor?: string;
  auth?: {
    type: 'none' | 'oauth';
    referenceId?: string;
  };
  tools: PackToolDefinition[];
  assets?: ZipEntry[];
}

export const SERVER_SCHEMA_URL: string;
export const PRC_BLOCKED_DOMAINS: readonly string[];

export function crc32(bytes: Uint8Array): number;
export function normalizeZipPath(rawPath: string): string;
export function buildZip(entries: ZipEntry[]): Uint8Array;
export function isBlockedPrcHost(hostname: string): boolean;
export function assertSafePublicUrl(rawUrl: string, label?: string, opts?: { allowLocalhostHttp?: boolean }): URL;
export function validateToolAnnotations(tools: PackToolDefinition[]): PackToolDefinition[];
export function buildServerJson(config: ServerJsonConfig): Record<string, unknown>;
export function buildMcpbBundle(config: McpbConfig): {
  manifest: Record<string, unknown>;
  entries: ZipEntry[];
  zip: Uint8Array;
};
export function buildOpenAiPluginBundle(config: OpenAiPluginConfig): {
  pluginJson: Record<string, unknown>;
  mcpJson: Record<string, unknown>;
  entries: ZipEntry[];
  zip: Uint8Array;
};
export function buildM365Bundle(config: M365Config): {
  manifestJson: Record<string, unknown>;
  declarativeAgentJson: Record<string, unknown>;
  aiPluginJson: Record<string, unknown>;
  entries: ZipEntry[];
  zip: Uint8Array;
};
export function parsePackCli(argv: string[]): {
  configPath: string;
  outDir: string;
  termsUrl: string;
  serverJson: boolean;
  mcpb: boolean;
  openaiZip: boolean;
  m365: boolean;
  quiet: boolean;
};
export function runPackCli(argv: string[], cwd?: string): {
  outDir: string;
  written: string[];
};

export interface TeammatePackConfig {
  slug: string;
  name: string;
  role: string;
  description: string;
  mcpUrl: string;
  version?: string;
  a2aUrl?: string;
  avatarUrl?: string;
  mcpApps?: boolean;
  authSchemes?: readonly string[];
  skills?: ReadonlyArray<{ id: string; name: string; description: string; tags?: readonly string[] }>;
  stdioPackage?: string | null;
  clientIds?: readonly string[];
  handoffTargets?: readonly string[];
}

export function buildTeammatePack(config: TeammatePackConfig): {
  agentJson: Record<string, unknown>;
  recipes: unknown[];
  entries: ZipEntry[];
  zip: Uint8Array;
};

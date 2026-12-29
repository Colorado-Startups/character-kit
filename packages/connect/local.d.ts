// SPDX-License-Identifier: Apache-2.0

import type { RemoveClientConfigOptions, RemoveClientConfigResult } from '@colorado-startups/ai-application-connectors/connect';

export interface LocalClientConfigOptions {
  clientId?: string;
  format?: 'json' | 'toml' | 'yaml';
  remoteConfigKind?: string;
  slug: string;
  name?: string;
  localUrl?: string;
  command?: string;
  args?: readonly string[];
  env?: Record<string, string>;
}

export interface WriteLocalClientConfigOptions extends LocalClientConfigOptions {
  filePath: string;
  backup?: boolean;
}

export interface WriteLocalClientConfigResult {
  changed: boolean;
  filePath: string;
  backupPath: string | null;
  format: 'json' | 'toml' | 'yaml';
  remoteConfigKind: string;
  transport: 'loopback' | 'stdio';
  mode: 0o600;
}

export function renderLocalClientConfig(opts: LocalClientConfigOptions): string;
export function writeLocalClientConfig(opts: WriteLocalClientConfigOptions): WriteLocalClientConfigResult;
export function removeLocalClientConfig(opts: RemoveClientConfigOptions): RemoveClientConfigResult;

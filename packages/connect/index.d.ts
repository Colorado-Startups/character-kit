// SPDX-License-Identifier: Apache-2.0

import type { RemoteConfigKind } from '../../registry/index.d.ts';

export type WritableConfigFormat = 'json' | 'toml' | 'yaml';

export interface WriteClientConfigOptions {
  filePath: string;
  slug: string;
  name: string;
  mcpUrl: string;
  clientId?: string;
  format?: WritableConfigFormat;
  remoteConfigKind?: RemoteConfigKind;
  backup?: boolean;
  stdioPackage?: string | null;
}

export interface RemoveClientConfigOptions {
  filePath: string;
  slug: string;
  clientId?: string;
  format?: WritableConfigFormat;
  remoteConfigKind?: RemoteConfigKind;
  backup?: boolean;
}

export function writeClientConfig(opts: WriteClientConfigOptions): {
  changed: boolean;
  filePath: string;
  backupPath: string | null;
  format: WritableConfigFormat;
  remoteConfigKind: RemoteConfigKind;
  mode: number;
};

export function removeClientConfig(opts: RemoveClientConfigOptions): {
  changed: boolean;
  filePath: string;
  backupPath: string | null;
};

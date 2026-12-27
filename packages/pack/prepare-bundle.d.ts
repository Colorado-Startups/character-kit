// SPDX-License-Identifier: Apache-2.0

export const BUNDLE_MANIFEST_SCHEMA: 'colorado-startups.bundle-manifest/v1';
export const DEFAULT_WORKER_ENV_VAR: 'CHARACTER_KIT_WORKER_BUNDLE';
export const DEFAULT_LOCK_FILE: 'product.lock';
export const DEFAULT_WORKER_SOURCE: 'app/vendor/worker.mjs';
export const DEFAULT_WORKER_DEST: 'app/src-tauri/resources/worker.mjs';
export const DEFAULT_MIGRATIONS_DIR: 'app/vendor/migrations';

export interface StagedBundleFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface BundleManifest {
  schema: string;
  repo?: string;
  ref?: string;
  commit?: string;
  workerSha256?: string;
  files: StagedBundleFile[];
  bundleSha256: string;
}

export interface StaticAssetCopy {
  from: string;
  to: string;
}

export interface KitAppStageOptions {
  outDir: string;
  modules?: readonly string[];
  sourceDir?: string;
  rewriteRelative?: boolean;
  registryImportPath?: string;
  sanitizeDashes?: boolean;
  emitIndex?: boolean;
}

export interface TsEntryStage {
  from: string;
  to: string;
  kitAppImportPath?: string;
  sanitizeDashes?: boolean;
}

export interface ForbiddenBundlePattern {
  name?: string;
  pattern: RegExp;
}

export interface VerifyBundleOptions {
  requiredFiles?: readonly string[];
  checkProseDashes?: boolean;
  checkStrictCsp?: boolean;
  forbidStructuredClone?: boolean;
  forbiddenPatterns?: readonly ForbiddenBundlePattern[];
  throwOnError?: boolean;
}

export interface VerifyBundleResult {
  ok: boolean;
  failures: string[];
  checkedFiles: number;
}

export interface PrepareAppBundleOptions {
  rootDir?: string;
  env?: Record<string, string | undefined>;
  lockPath?: string;
  skipLock?: boolean;
  expectedRepo?: string;
  updateLock?: boolean;
  updatedAt?: string;
  stageWorker?: boolean;
  workerSource?: string;
  sourceEnvVar?: string;
  workerDest?: string;
  migrationsDir?: string;
  maxWorkerBytes?: number;
  staticAssets?: readonly StaticAssetCopy[];
  kitAppStage?: KitAppStageOptions;
  tsEntries?: readonly TsEntryStage[];
  verify?: VerifyBundleOptions & { distDir: string };
  manifestOut?: string;
}

export interface PrepareAppBundleResult {
  rootDir: string;
  lock: Record<string, unknown> | null;
  lockUpdated: boolean;
  worker: {
    source: string;
    dest: string;
    bytes: number;
    sha256: string;
  } | null;
  migrations: Record<string, string> | null;
  stagedFiles: StagedBundleFile[];
  manifest: BundleManifest;
  manifestPath: string | null;
}

export function sha256Hex(data: Uint8Array | string): string;
export function computeBundleDigest(files: readonly StagedBundleFile[]): string;
export function readValidatedProductLock(
  lockPath: string,
  options?: { expectedRepo?: string },
): Record<string, unknown>;
export function verifyStagedBundle(distDir: string, options?: VerifyBundleOptions): VerifyBundleResult;
export function prepareAppBundle(options?: PrepareAppBundleOptions): PrepareAppBundleResult;
export function parsePrepareBundleCli(argv: readonly string[]): Record<string, unknown>;
export function runPrepareBundleCli(
  argv: readonly string[],
  io?: {
    stdout?: { write: (chunk: string) => unknown };
    stderr?: { write: (chunk: string) => unknown };
    env?: Record<string, string | undefined>;
    cwd?: string;
  },
): PrepareAppBundleResult | { help: true };

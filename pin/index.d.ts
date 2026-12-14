export declare const PRODUCT_LOCK_SCHEMA = 'colorado-startups.product-lock/v1';

export interface ProductLock {
  schema: typeof PRODUCT_LOCK_SCHEMA;
  repo: string;
  ref: string;
  commit: string;
  updated_at: string;
  worker_sha256?: string;
  migrations?: Record<string, string>;
}

export interface ProductLockCheckResult {
  ok: boolean;
  errors: string[];
  lock: ProductLock | null;
}

export function validateProductLock(
  value: unknown,
  options?: { expectedRepo?: string },
): ProductLockCheckResult;

export function formatProductLock(input: {
  repo: string;
  ref?: string;
  commit: string;
  updatedAt?: string;
  workerSha256?: string;
  migrations?: Record<string, string>;
}): string;

export function normalizeLegacyLock(raw: Record<string, unknown>): Record<string, unknown>;

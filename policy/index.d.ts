// SPDX-License-Identifier: Apache-2.0

export type LicenceDecision = 'default' | 'opt-in' | 'refuse';

export interface ApprovedDefaultRecord {
  readonly version: string;
  readonly by: string;
  readonly date: string;
  readonly revenue_cap_usd?: number;
  readonly ai_label_required?: boolean;
  readonly attribution_required?: boolean;
}

export interface LicenceClassSpec {
  readonly meaning: string;
  readonly examples: readonly string[];
  readonly fallback: LicenceDecision;
  readonly pragmatic_oss_floor_usd?: number;
  readonly approved_defaults?: Readonly<Record<string, ApprovedDefaultRecord>>;
}

export interface LicenceEntry {
  readonly id?: string;
  readonly class?: string;
  readonly version?: string;
  readonly revenue_cap_usd?: number | null;
  readonly territory_excluded?: readonly string[];
  readonly commercial_model_use?: boolean;
  readonly commercial_outputs?: boolean;
  readonly ai_label_required?: boolean;
  readonly attribution_required?: boolean;
}

export declare const LICENCE_DECISIONS: readonly LicenceDecision[];
export declare const MODEL_WEIGHT_EXTENSIONS: readonly string[];
export declare function loadLicenceClasses(path?: string): Record<string, LicenceClassSpec>;
export declare function decideLicence(
  entry: LicenceEntry,
  classes?: Record<string, LicenceClassSpec> | null,
): LicenceDecision;
export declare function isModelWeightFile(filename: string): boolean;

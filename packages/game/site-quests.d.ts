// SPDX-License-Identifier: Apache-2.0

export const SITE_QUEST_SCHEMA_ID = 'colorado-startups.site-quests/v1';
export type SiteQuestVerificationMode = 'self_report' | 'server_action' | 'signed_evidence';
export const SITE_QUEST_VERIFICATION_MODES: readonly SiteQuestVerificationMode[];
export const DEFAULT_GUEST_QUESTS_STORAGE_KEY: string;
export const DEFAULT_MAX_BOUND_IDENTITIES: number;

export const QUEST_EVIDENCE_TOKEN_TYPE = 'site_quest_evidence/v1';
export const QUEST_EVIDENCE_TOKEN_VERSION = 'v2';
export const ML_DSA_65_ALGORITHM = 'ML-DSA-65';
export const ML_DSA_65_SEED_BYTES: number;
export const ML_DSA_65_PUBLIC_KEY_BYTES: number;
export const ML_DSA_65_SIGNATURE_BYTES: number;
export const DEFAULT_EVIDENCE_TTL_SECONDS: number;
export const DEFAULT_MAX_EVIDENCE_LIFETIME_SECONDS: number;
export const DEFAULT_EVIDENCE_CLOCK_SKEW_SECONDS: number;
export const DEFAULT_MAX_EVIDENCE_BYTES: number;

export interface SiteQuestDefinitionInput {
  id: string;
  title: string;
  description: string;
  category: string;
  keeper: string;
  keeperSlug?: string;
  href: string;
  anchor?: string;
  verification: SiteQuestVerificationMode;
  guestSyncable?: boolean;
  optional?: boolean;
  xp?: number;
  evidenceIssuers?: readonly string[];
}

export interface SiteQuestDefinition {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly keeper: string;
  readonly keeperSlug?: string;
  readonly href: string;
  readonly anchor?: string;
  readonly verification: SiteQuestVerificationMode;
  readonly guestSyncable: boolean;
  readonly optional: boolean;
  readonly xp: number;
  readonly evidenceIssuers?: readonly string[];
}

export interface SiteQuestCatalogInput {
  schema: typeof SITE_QUEST_SCHEMA_ID;
  version: 1;
  storageKey?: string;
  quests: readonly SiteQuestDefinitionInput[];
}

export interface ValidatedSiteQuestCatalog {
  readonly schema: typeof SITE_QUEST_SCHEMA_ID;
  readonly version: 1;
  readonly storageKey: string;
  readonly quests: readonly SiteQuestDefinition[];
}

export type SiteQuestValidationResult =
  | { ok: true; catalog: ValidatedSiteQuestCatalog; errors: [] }
  | { ok: false; catalog: null; errors: string[] };

export interface SiteQuestCatalog {
  readonly schema: typeof SITE_QUEST_SCHEMA_ID;
  readonly version: 1;
  readonly storageKey: string;
  readonly quests: readonly SiteQuestDefinition[];
  readonly ids: readonly string[];
  readonly syncableIds: readonly string[];
  readonly requiredQuests: readonly SiteQuestDefinition[];
  readonly optionalQuests: readonly SiteQuestDefinition[];
  isValidQuestId(value: string): boolean;
  isSyncableQuestId(value: string): boolean;
  getQuest(id: string): SiteQuestDefinition | undefined;
  byCategory(category: string): readonly SiteQuestDefinition[];
  byKeeper(keeper: string): readonly SiteQuestDefinition[];
}

export function validateSiteQuestCatalog(input: unknown): SiteQuestValidationResult;
export function createSiteQuestCatalog(input: unknown): SiteQuestCatalog;

export function hashEmailForGuestQuests(email: string): Promise<string | null>;

export interface GuestQuestStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PersistGuestQuestResult {
  quests: string[];
  persisted: boolean;
}

export interface SyncGuestQuestsDeps {
  storage?: GuestQuestStorageLike | null;
  fetchImpl?: typeof fetch;
  endpoint?: string;
  email?: string | null;
  isAuthenticated?: boolean;
  completeQuest?: (questId: string) => Promise<number | { ok?: boolean; status?: number }> | number | { ok?: boolean; status?: number };
}

export interface GuestQuestStore {
  readonly storageKey: string;
  readonly syncableQuestIds: readonly string[];
  isSyncableQuestId(id: string): boolean;
  readGuestQuests(storage?: GuestQuestStorageLike | null): string[];
  persistGuestQuest(questId: string, storage?: GuestQuestStorageLike | null): PersistGuestQuestResult;
  saveGuestQuest(questId: string, storage?: GuestQuestStorageLike | null): string[];
  removeGuestQuests(questIds: readonly string[], storage?: GuestQuestStorageLike | null): string[];
  bindGuestQuestsToEmail(email: string, questIds: readonly string[], storage?: GuestQuestStorageLike | null): Promise<boolean>;
  clearGuestQuests(storage?: GuestQuestStorageLike | null): void;
  syncGuestQuestsToAccount(deps?: SyncGuestQuestsDeps): Promise<{ synced: string[]; failed: string[]; unauthorized?: boolean }>;
}

export interface CreateGuestQuestStoreOptions {
  catalog?: Pick<SiteQuestCatalog, 'syncableIds' | 'storageKey'>;
  validQuestIds?: readonly string[];
  storageKey?: string;
  maxBoundIdentities?: number;
  defaultStorage?: GuestQuestStorageLike | null | (() => GuestQuestStorageLike | null);
}

export function createGuestQuestStore(options: CreateGuestQuestStoreOptions): GuestQuestStore;

export interface QuestEvidenceSigningKey {
  kid: string;
  privateKey: CryptoKey;
}

export interface QuestEvidenceVerifyKey {
  kid: string;
  publicKey: CryptoKey;
  issuers?: readonly string[];
}

export type QuestEvidenceKeyring =
  | readonly QuestEvidenceVerifyKey[]
  | { mlDsa65Keys: readonly QuestEvidenceVerifyKey[] };

export interface QuestEvidenceClaimsInput {
  quest_id: string;
  sub: string;
  iss: string;
  aud: string | readonly string[];
  evidence: string;
  jti?: string;
}

export interface QuestEvidenceClaims {
  typ: typeof QUEST_EVIDENCE_TOKEN_TYPE;
  quest_id: string;
  sub: string;
  iss: string;
  aud: string | string[];
  evidence: string;
  jti?: string;
  iat: number;
  exp: number;
}

export interface SignQuestEvidenceOptions {
  nowSeconds?: number;
  ttlSeconds?: number;
  maxTokenBytes?: number;
  catalog?: Pick<SiteQuestCatalog, 'getQuest'>;
}

export type QuestEvidenceErrorCode =
  | 'TOKEN_TOO_LARGE'
  | 'MALFORMED_TOKEN'
  | 'UNSUPPORTED_VERSION'
  | 'UNKNOWN_KID'
  | 'INVALID_SIGNATURE'
  | 'INVALID_PAYLOAD'
  | 'INVALID_TOKEN_TYPE'
  | 'INVALID_CLAIMS'
  | 'LIFETIME_EXCEEDED'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_FROM_FUTURE'
  | 'AUDIENCE_MISMATCH'
  | 'ISSUER_MISMATCH'
  | 'SUBJECT_MISMATCH'
  | 'QUEST_MISMATCH'
  | 'UNKNOWN_QUEST'
  | 'UNAUTHORIZED_ISSUER';

export interface VerifyQuestEvidenceOptions {
  expectedAud?: string | readonly string[];
  expectedIss?: string | readonly string[];
  expectedSub?: string;
  expectedQuestId?: string;
  catalog?: Pick<SiteQuestCatalog, 'getQuest'>;
  nowSeconds?: number;
  clockSkewSeconds?: number;
  maxTokenBytes?: number;
  maxLifetimeSeconds?: number;
}

export type VerifyQuestEvidenceResult =
  | {
      ok: true;
      version: typeof QUEST_EVIDENCE_TOKEN_VERSION;
      algorithm: typeof ML_DSA_65_ALGORITHM;
      kid: string;
      claims: QuestEvidenceClaims;
    }
  | {
      ok: false;
      code: QuestEvidenceErrorCode;
      message: string;
    };

export function isMlDsa65Supported(): boolean;
export function generateQuestEvidenceKeyPair(extractable?: boolean): Promise<CryptoKeyPair>;
export function importQuestEvidencePrivateKey(
  input: string | Uint8Array | JsonWebKey,
  options?: { format?: 'raw-seed' | 'pkcs8' | 'jwk'; extractable?: boolean },
): Promise<CryptoKey>;
export function importQuestEvidencePublicKey(
  input: string | Uint8Array | JsonWebKey,
  options?: { format?: 'raw-public' | 'spki' | 'jwk'; extractable?: boolean },
): Promise<CryptoKey>;
export function signQuestEvidence(
  claims: QuestEvidenceClaimsInput,
  signingKey: QuestEvidenceSigningKey,
  options?: SignQuestEvidenceOptions,
): Promise<string>;
export function verifyQuestEvidence(
  token: string,
  keyring: QuestEvidenceKeyring,
  options?: VerifyQuestEvidenceOptions,
): Promise<VerifyQuestEvidenceResult>;

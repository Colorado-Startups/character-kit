// SPDX-License-Identifier: Apache-2.0

export {
  DEFAULT_ASSERTION_TTL_SECONDS,
  DEFAULT_FEDERATION_CLOCK_SKEW_SECONDS,
  DEFAULT_JWKS_CACHE_TTL_MS,
  DEFAULT_JWKS_FETCH_TIMEOUT_MS,
  DEFAULT_JWKS_MIN_REFRESH_INTERVAL_MS,
  DEFAULT_MAX_VERIFY_LIFETIME_SECONDS,
  MAX_FEDERATION_JWKS_BYTES,
  MAX_FEDERATION_JWKS_KEYS,
  VERIFIED_SESSION_HEADER,
  attachVerifiedSessionHeader,
  buildFederationJwks,
  createFederationSigningKeyring,
  createMlDsa65KeyEntryFromSeed,
  createRemoteJwksVerifier,
  exportEs256PublicJwk,
  exportMlDsa65PublicJwk,
  extractVerifiedSessionToken,
  fetchFederationJwks,
  importKeyringFromJwks,
  issueVerifiedMemberAssertionV1Legacy,
  issueVerifiedMemberAssertionV2,
  requireVerifiedMember,
  signFederationIdToken,
  toDualVerifyKeyring,
  verifyFederationIdToken,
  verifyVerifiedMemberAssertion,
  verifyVerifiedSessionRequest,
  type CreateFederationSigningKeyringInput,
  type Es256PublicJwk,
  type Es256SigningKey,
  type Es256VerifyKey,
  type ExtractTokenOptions,
  type FederationCombinedKeyring,
  type FederationIdTokenAlg,
  type FederationIdTokenClaims,
  type FederationIdTokenSigningKey,
  type FederationJwksDocument,
  type FederationKeyEntry,
  type FederationPublicJwk,
  type FederationSigningKeyring,
  type FederationVerifyErrorCode,
  type FetchFederationJwksOptions,
  type IdTokenVerifyErrorCode,
  type IssueAssertionOptions,
  type IssueVerifiedMemberAssertionInput,
  type MlDsa65PublicJwk,
  type RemoteJwksVerifierOptions,
  type RequireVerifiedMemberResult,
  type SignIdTokenOptions,
  type VerifiedMemberAssertionClaims,
  type VerifyAssertionOptions,
  type VerifyAssertionResult,
  type VerifyIdTokenOptions,
  type VerifyIdTokenResult,
} from '@colorado-startups/post-quantum-encrypted-logins/federation';

import type {
  FederationCombinedKeyring,
  FederationIdTokenAlg,
  FederationJwksDocument,
  FederationSigningKeyring,
  RequireVerifiedMemberResult,
  VerifiedMemberAssertionClaims,
  VerifyAssertionOptions,
  VerifyAssertionResult,
  VerifyIdTokenOptions,
  VerifyIdTokenResult,
} from '@colorado-startups/post-quantum-encrypted-logins/federation';

export type EmbedSurfaceMode = 'iframe' | 'web-component' | 'fragment' | 'mcp-app';
export type EmbedAuthMode = 'none' | 'verified-session' | 'oauth2-pkce';
export type EmbedSandboxToken =
  | 'allow-scripts'
  | 'allow-forms'
  | 'allow-popups'
  | 'allow-popups-to-escape-sandbox'
  | 'allow-same-origin'
  | 'allow-downloads'
  | 'allow-top-navigation-by-user-activation';
export type QuestHookVerificationMode = 'self_report' | 'server_action' | 'signed_evidence';
export type NonDuplicatingDomainBoundary = 'directories' | 'leaderboards' | 'perks' | 'calendars' | 'forums';

export const FEDERATION_CONTRACT_VERSION: 'character-kit.federation/v1';
export const EMBED_CONTRACT_VERSION: 'character-kit.embed/v1';
export const QUEST_HOOK_CONTRACT_VERSION: 'character-kit.quest-hooks/v1';

export const EMBED_SURFACE_MODES: readonly EmbedSurfaceMode[];
export const EMBED_AUTH_MODES: readonly EmbedAuthMode[];
export const EMBED_ALLOWED_SANDBOX_TOKENS: readonly EmbedSandboxToken[];
export const QUEST_HOOK_VERIFICATION_MODES: readonly QuestHookVerificationMode[];
export const NON_DUPLICATING_DOMAIN_API_BOUNDARIES: readonly NonDuplicatingDomainBoundary[];

export interface EmbedSectionInput {
  readonly id: string;
  readonly title: string;
  readonly slot: string;
  readonly url: string;
  readonly mode?: EmbedSurfaceMode;
  readonly auth?: EmbedAuthMode;
  readonly sandbox?: readonly EmbedSandboxToken[];
  readonly aspectRatio?: string;
  readonly minHeightPx?: number;
}

export interface EmbedSectionNormalized {
  readonly id: string;
  readonly title: string;
  readonly slot: string;
  readonly url: string;
  readonly mode: EmbedSurfaceMode;
  readonly auth: EmbedAuthMode;
  readonly sandbox?: readonly EmbedSandboxToken[];
  readonly aspectRatio?: string;
  readonly minHeightPx?: number;
}

export interface EmbedContractInput {
  readonly contractVersion?: 'character-kit.embed/v1';
  readonly sections: readonly EmbedSectionInput[];
  readonly allowedParents?: readonly string[];
  readonly verifiedSessionHeader?: string;
}

export interface EmbedContractDocument {
  readonly contractVersion: 'character-kit.embed/v1';
  readonly sections: readonly EmbedSectionNormalized[];
  readonly allowedParents?: readonly string[];
  readonly verifiedSessionHeader?: string;
}

export interface QuestHooksInput {
  readonly contractVersion?: 'character-kit.quest-hooks/v1';
  readonly verificationModes?: readonly QuestHookVerificationMode[];
  readonly signedEvidenceAlg?: 'ML-DSA-65';
  readonly catalogUrl?: string;
  readonly jwksUrl?: string;
  readonly evidenceIssuer?: string;
  readonly questIds?: readonly string[];
}

export interface QuestHooksDocument {
  readonly contractVersion: 'character-kit.quest-hooks/v1';
  readonly verificationModes: readonly QuestHookVerificationMode[];
  readonly signedEvidenceAlg?: 'ML-DSA-65';
  readonly catalogUrl?: string;
  readonly jwksUrl?: string;
  readonly evidenceIssuer?: string;
  readonly questIds?: readonly string[];
}

export interface CardFederationInput {
  readonly issuer: string;
  readonly jwksUrl: string;
  readonly audience: string;
  readonly verifiedSessionHeader?: string;
  readonly signingAlgorithms?: readonly FederationIdTokenAlg[];
}

export interface CardFederationDocument {
  readonly contractVersion: 'character-kit.federation/v1';
  readonly issuer: string;
  readonly jwksUrl: string;
  readonly audience: string;
  readonly verifiedSessionHeader: string;
  readonly signingAlgorithms: readonly FederationIdTokenAlg[];
}

export interface SafeFederationUrlOptions {
  readonly forbidQueryAndHash?: boolean;
  readonly originOnly?: boolean;
}

export interface FederationVerifierConfig {
  readonly issuer: string;
  readonly audience: string | readonly string[];
  readonly jwksUrl?: string;
  readonly jwks?: FederationJwksDocument | Record<string, unknown>;
  readonly keyring?: FederationSigningKeyring | Record<string, unknown>;
  readonly hmacV1Keys?: readonly { kid: string; secret: string | Uint8Array | CryptoKey }[];
  readonly allowV1?: boolean;
  readonly requireEmailVerified?: boolean;
  readonly requiredScopes?: readonly string[];
  readonly headerName?: string;
  readonly acceptAuthorizationBearer?: boolean;
  readonly clockSkewSeconds?: number;
  readonly maxLifetimeSeconds?: number;
  readonly maxTokenBytes?: number;
  readonly nowSeconds?: number | (() => number);
  readonly fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly cacheTtlMs?: number;
  readonly minRefreshIntervalMs?: number;
  readonly nowMs?: () => number;
}

export interface FederationVerifierPrincipal extends VerifiedMemberAssertionClaims {
  readonly kid: string;
  readonly algorithm: 'ML-DSA-65' | 'HMAC-SHA256';
  readonly version: 'v1' | 'v2';
  readonly migratedFromV1: boolean;
}

export interface FederationVerifier {
  readonly issuer: string;
  readonly audience: string | readonly string[];
  readonly jwksUrl: string | null;
  readonly headerName: string;
  getKeyring(forceRefresh?: boolean): Promise<FederationCombinedKeyring>;
  verifyAssertion(token: string, overrides?: Partial<VerifyAssertionOptions>): Promise<VerifyAssertionResult>;
  verifyRequest(
    request: Request,
    overrides?: Partial<VerifyAssertionOptions> & { headerName?: string; acceptAuthorizationBearer?: boolean },
  ): Promise<VerifyAssertionResult>;
  requireMember(
    request: Request,
    overrides?: Partial<VerifyAssertionOptions> & { headerName?: string; acceptAuthorizationBearer?: boolean },
  ): Promise<RequireVerifiedMemberResult>;
  verifyIdToken(idToken: string, overrides?: Partial<VerifyIdTokenOptions>): Promise<VerifyIdTokenResult>;
  toAuthGateVerifyToken(
    overrides?: Partial<VerifyAssertionOptions>,
  ): (token: string, request?: Request) => Promise<FederationVerifierPrincipal | null>;
}

export function assertSafeFederationUrl(rawUrl: unknown, label?: string, opts?: SafeFederationUrlOptions): string;
export function normalizeEmbedContract(input: EmbedContractInput, label?: string): EmbedContractDocument;
export function normalizeQuestHooks(input: QuestHooksInput, label?: string): QuestHooksDocument;
export function normalizeCardFederation(input: CardFederationInput, label?: string): CardFederationDocument;
export function createFederationVerifier(config: FederationVerifierConfig): FederationVerifier;

// SPDX-License-Identifier: Apache-2.0

export type StarterArchetypeId = 'directory' | 'calendar' | 'community' | 'workflow' | 'custom';

export interface StarterArchetype {
  id: StarterArchetypeId;
  label: string;
  summary: string;
  defaultTools: readonly string[];
}

export const STARTER_ARCHETYPES: Readonly<Record<StarterArchetypeId, StarterArchetype>>;

export interface BlueprintQuest {
  id: string;
  title: string;
  xp: number;
}

export interface BlueprintBossAudit {
  id: string;
  title: string;
  shield: string;
  category: string;
  xp: number;
}

export interface WorkersAiBlueprintInput {
  enabled?: boolean;
  binding?: string;
  textModel?: string;
  embeddingModel?: string;
  imageModel?: string;
  asrModel?: string;
}

export interface WorkersAiBlueprintConfig {
  enabled: boolean;
  binding: string;
  textModel: string;
  embeddingModel: string;
  imageModel: string;
  asrModel: string;
}

export interface ArtifactsBlueprintInput {
  enabled?: boolean;
  binding?: string;
  namespace?: string;
}

export interface ArtifactsBlueprintConfig {
  enabled: boolean;
  binding: string;
  namespace: string;
}

export interface CharacterAppBlueprintInput {
  id: string;
  name: string;
  pronunciation?: string;
  tagline: string;
  disclosure: string;
  archetype?: StarterArchetypeId;
  repoOwner?: string;
  kitVersion?: string;
  kitCommitSha?: string | null;
  engineCommitSha?: string;
  aiClients?: string[];
  distribution?: {
    linuxFree?: boolean;
    storeApp?: boolean;
    /** @deprecated Use `storeApp`. */
    storePro?: boolean;
    storePriceUsd?: number;
  };
  assetPipelines?: {
    ossFirst?: boolean;
    models?: string[];
    optionalPaidAdapters?: {
      meshy3d?: boolean;
      riveEditor?: boolean;
      elevenLabs?: boolean;
      suno?: boolean;
      briaFibo2?: boolean;
    };
  };
  workersAi?: WorkersAiBlueprintInput;
  artifacts?: ArtifactsBlueprintInput;
  quests?: BlueprintQuest[];
  bossAudits?: BlueprintBossAudit[];
  domainTools?: string[];
  bundleIdPrefix?: string;
}

export interface CharacterAppBlueprint {
  id: string;
  name: string;
  pronunciation: string;
  tagline: string;
  disclosure: string;
  archetype: StarterArchetypeId;
  repoOwner: string;
  kitVersion: string;
  kitCommitSha: string | null;
  engineCommitSha: string;
  aiClients: readonly string[];
  distribution: {
    linuxFree: boolean;
    storeApp: boolean;
    /** @deprecated Use `storeApp`. */
    storePro: boolean;
    storePriceUsd: number;
  };
  assetPipelines: {
    ossFirst: boolean;
    models: readonly string[];
    optionalPaidAdapters: {
      meshy3d: boolean;
      riveEditor: boolean;
      elevenLabs: boolean;
      suno: boolean;
      briaFibo2: boolean;
    };
  };
  workersAi: WorkersAiBlueprintConfig;
  artifacts: ArtifactsBlueprintConfig;
  quests: readonly BlueprintQuest[];
  bossAudits: readonly BlueprintBossAudit[];
  domainTools: readonly string[];
  bundleIdPrefix: string;
}

export function validateBlueprint(input: unknown): {
  ok: boolean;
  errors: string[];
  blueprint: CharacterAppBlueprint | null;
};

export function generateBlueprintYaml(blueprint: CharacterAppBlueprint): string;
export function generateEngineFiles(blueprint: CharacterAppBlueprint): Record<string, string>;
export function generateStoreAppFiles(blueprint: CharacterAppBlueprint): Record<string, string>;
/** @deprecated Use `generateStoreAppFiles` (`-app` Store companion naming). */
export function generateStoreProFiles(blueprint: CharacterAppBlueprint): Record<string, string>;

export function scaffoldCharacterApp(input: CharacterAppBlueprintInput): {
  ok: true;
  blueprint: CharacterAppBlueprint;
  engineFiles: Record<string, string>;
  storeAppFiles: Record<string, string>;
  /** @deprecated Alias for `storeAppFiles`. */
  storeProFiles: Record<string, string>;
};

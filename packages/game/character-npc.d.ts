// SPDX-License-Identifier: Apache-2.0

export const CHARACTER_NPC_SCHEMA_ID = 'colorado-startups.character-npc/v1';
export const CHARACTER_NPC_SCHEMA_VERSION = 1;

export type CoreNpcPropId =
  | 'ocarina'
  | 'ledger'
  | 'astrolabe'
  | 'staff'
  | 'spyglass'
  | 'scroll'
  | 'trident'
  | 'prism'
  | 'scales'
  | 'coin';

export type CreativeNpcPropId =
  | 'prism_lens'
  | 'zoetrope'
  | 'tuning_fork'
  | 'cittern'
  | 'speaking_horn';

export type NpcPropId = CoreNpcPropId | CreativeNpcPropId;

export type NpcMovementMode = 'greeting' | 'dance' | 'battle';
export type NpcClipRef = string | readonly string[];
export type NpcMovementsMap = Partial<Readonly<Record<NpcMovementMode, NpcClipRef>>>;

export const CORE_NPC_PROP_IDS: readonly CoreNpcPropId[];
export const CREATIVE_NPC_PROP_IDS: readonly CreativeNpcPropId[];
export const NPC_PROP_IDS: readonly NpcPropId[];
export const NPC_MOVEMENT_MODES: readonly NpcMovementMode[];
export const DEFAULT_NPC_MOVEMENT: 'greeting';

export const CHARACTER_NPC_DEFAULTS: Readonly<{
  baseYaw: 0;
  cameraY: 1.02;
  cameraZ: 3.85;
}>;

export const CHARACTER_NPC_BOUNDS: Readonly<{
  baseYaw: Readonly<{ min: -6.2832; max: 6.2832 }>;
  cameraY: Readonly<{ min: 0.1; max: 5 }>;
  cameraZ: Readonly<{ min: 0.5; max: 15 }>;
}>;

export interface CharacterNpcInput {
  schema?: typeof CHARACTER_NPC_SCHEMA_ID;
  version?: typeof CHARACTER_NPC_SCHEMA_VERSION;
  slug: string;
  modelUrl: string;
  posterSrc: string;
  prop?: NpcPropId;
  baseYaw?: number;
  cameraY?: number;
  cameraZ?: number;
  defaultMovement?: NpcMovementMode;
  movements?: NpcMovementsMap;
  questTitle: string;
  questTask: string;
  questWhy: string;
  questReward: string;
  disclosure: string;
}

export interface ValidatedCharacterNpc {
  readonly schema: typeof CHARACTER_NPC_SCHEMA_ID;
  readonly version: typeof CHARACTER_NPC_SCHEMA_VERSION;
  readonly slug: string;
  readonly modelUrl: string;
  readonly posterSrc: string;
  readonly prop?: NpcPropId;
  readonly baseYaw: number;
  readonly cameraY: number;
  readonly cameraZ: number;
  readonly defaultMovement?: NpcMovementMode;
  readonly movements?: NpcMovementsMap;
  readonly questTitle: string;
  readonly questTask: string;
  readonly questWhy: string;
  readonly questReward: string;
  readonly disclosure: string;
}

export type CharacterNpcValidationResult =
  | { ok: true; npc: ValidatedCharacterNpc; errors: [] }
  | { ok: false; npc: null; errors: string[] };

export type CharacterNpcListValidationResult =
  | { ok: true; npcs: readonly ValidatedCharacterNpc[]; errors: [] }
  | { ok: false; npcs: null; errors: string[] };

export interface CharacterNpcCatalog {
  readonly schema: typeof CHARACTER_NPC_SCHEMA_ID;
  readonly version: typeof CHARACTER_NPC_SCHEMA_VERSION;
  readonly npcs: readonly ValidatedCharacterNpc[];
  readonly slugs: readonly string[];
  hasNpc(slug: string): boolean;
  getNpc(slug: string): ValidatedCharacterNpc | undefined;
}

export function isNpcPropId(value: unknown): value is NpcPropId;
export function isNpcMovementMode(value: unknown): value is NpcMovementMode;
export function validateCharacterNpc(input: unknown): CharacterNpcValidationResult;
export function createCharacterNpc(input: unknown): ValidatedCharacterNpc;
export function validateCharacterNpcList(inputs: unknown): CharacterNpcListValidationResult;
export function createCharacterNpcCatalog(inputs: unknown): CharacterNpcCatalog;

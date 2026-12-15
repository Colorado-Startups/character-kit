export interface CharacterAvatarFiles {
  readonly png512: string;
  readonly png1024: string;
}

export interface CharacterAvatarChecksums {
  readonly png512: string;
  readonly png1024: string;
}

export interface CharacterAvatarBytes {
  readonly png512: number;
  readonly png1024: number;
}

export interface CharacterAvatarEntry {
  readonly id: string;
  readonly name: string;
  readonly engineRepo: string;
  readonly storeRepo: string;
  readonly publicUrl: string;
  readonly githubRaw512Url: string;
  readonly githubRaw1024Url: string;
  readonly files: CharacterAvatarFiles;
  readonly sha256: CharacterAvatarChecksums;
  readonly bytes: CharacterAvatarBytes;
}

export declare const CHARACTER_AVATARS: readonly CharacterAvatarEntry[];
export declare const CHARACTER_AVATAR_BY_ID: Readonly<Record<string, CharacterAvatarEntry>>;
export declare function getCharacterAvatar(id: string): CharacterAvatarEntry | undefined;

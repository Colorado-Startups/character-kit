import { readFileSync } from "node:fs";

const manifest = JSON.parse(
  readFileSync(new URL("./manifest.json", import.meta.url), "utf8"),
);

/**
 * Frozen list of all 10 Colorado Startups character avatar descriptors.
 */
export const CHARACTER_AVATARS = Object.freeze(
  manifest.characters.map((entry) =>
    Object.freeze({
      ...entry,
      files: Object.freeze({ ...entry.files }),
      sha256: Object.freeze({ ...entry.sha256 }),
      bytes: Object.freeze({ ...entry.bytes }),
    }),
  ),
);

/**
 * Frozen lookup table mapping lowercase character id to its avatar descriptor.
 */
export const CHARACTER_AVATAR_BY_ID = Object.freeze(
  Object.assign(
    Object.create(null),
    Object.fromEntries(CHARACTER_AVATARS.map((entry) => [entry.id, entry])),
  ),
);

const LEGACY_AVATAR_ALIASES = Object.freeze(
  Object.assign(Object.create(null), {
    resourzeus: "knowstor",
  }),
);

/**
 * Returns the avatar descriptor for a character id or legacy alias (case-insensitive), or undefined.
 */
export function getCharacterAvatar(id) {
  if (typeof id !== "string") return undefined;
  const rawKey = id.trim().toLowerCase();
  const key = Object.hasOwn(LEGACY_AVATAR_ALIASES, rawKey) ? LEGACY_AVATAR_ALIASES[rawKey] : rawKey;
  return Object.hasOwn(CHARACTER_AVATAR_BY_ID, key) ? CHARACTER_AVATAR_BY_ID[key] : undefined;
}

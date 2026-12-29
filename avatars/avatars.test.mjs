import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CHARACTER_AVATARS,
  CHARACTER_AVATAR_BY_ID,
  getCharacterAvatar,
} from "./index.mjs";

const AVATARS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const EXPECTED_IDS = [
  "assistwen",
  "calendriel",
  "gameia",
  "guildalf",
  "knowstor",
  "leaderbeard",
  "legallas",
  "linken",
  "perkules",
  "webseidon",
];

test("manifest contains all 10 expected character IDs and no local PNG binaries remain", () => {
  const actualIds = CHARACTER_AVATARS.map((entry) => entry.id);
  assert.deepEqual(actualIds, EXPECTED_IDS);
  assert.equal(Object.keys(CHARACTER_AVATAR_BY_ID).length, 10);

  const localPngs = readdirSync(AVATARS_DIR).filter((name) => name.toLowerCase().endsWith(".png"));
  assert.deepEqual(localPngs, [], "canonical avatar PNG custody moved to Colorado-Startups/brand (BR-1)");
});

test("every avatar entry points to Colorado-Startups/brand with valid sha256, bytes, and canonical URLs", () => {
  for (const entry of CHARACTER_AVATARS) {
    assert.equal(
      entry.publicUrl,
      `https://coloradostartups.org/art/avatars/${entry.id}.png`,
    );
    assert.equal(
      entry.githubRaw512Url,
      `https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/${entry.id}-512.png`,
    );
    assert.equal(
      entry.githubRaw1024Url,
      `https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/${entry.id}-1024.png`,
    );
    assert.equal(entry.files.png512, `dist/avatars/${entry.id}-512.png`);
    assert.equal(entry.files.png1024, `dist/avatars/${entry.id}-1024.png`);
    assert.ok(Number.isInteger(entry.bytes.png512) && entry.bytes.png512 > 0);
    assert.ok(Number.isInteger(entry.bytes.png1024) && entry.bytes.png1024 > 0);
    assert.match(entry.sha256.png512, SHA256_HEX_RE);
    assert.match(entry.sha256.png1024, SHA256_HEX_RE);
  }
});

test("getCharacterAvatar supports case-insensitive lookups and rejects unknown ids", () => {
  const lower = getCharacterAvatar("guildalf");
  const mixed = getCharacterAvatar(" Guildalf ");
  assert.ok(lower);
  assert.equal(mixed, lower);
  assert.equal(lower.name, "Guildalf");
  const knowstor = getCharacterAvatar("knowstor");
  assert.ok(knowstor);
  assert.equal(knowstor.name, "Knowstor");
  assert.equal(getCharacterAvatar("resourzeus"), knowstor);
  assert.equal(getCharacterAvatar(" Resourzeus "), knowstor);
  assert.equal(getCharacterAvatar("unknown"), undefined);
  assert.equal(getCharacterAvatar("constructor"), undefined);
  assert.equal(getCharacterAvatar("__proto__"), undefined);
  assert.equal(getCharacterAvatar("toString"), undefined);
  assert.equal(getCharacterAvatar(null), undefined);
});

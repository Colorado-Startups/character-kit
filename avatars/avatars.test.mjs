import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CHARACTER_AVATARS,
  CHARACTER_AVATAR_BY_ID,
  getCharacterAvatar,
} from "./index.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXPECTED_IDS = [
  "assistwen",
  "calendriel",
  "gameia",
  "guildalf",
  "leaderbeard",
  "legallas",
  "linken",
  "perkules",
  "resourzeus",
  "webseidon",
];

function readPngDimensions(buf) {
  assert.ok(buf.length >= 24, "PNG file must include IHDR header");
  assert.deepEqual(buf.subarray(0, 8), PNG_SIGNATURE, "invalid PNG signature");
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR", "missing IHDR chunk");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

test("manifest contains all 10 expected character IDs", () => {
  const actualIds = CHARACTER_AVATARS.map((entry) => entry.id);
  assert.deepEqual(actualIds, EXPECTED_IDS);
  assert.equal(Object.keys(CHARACTER_AVATAR_BY_ID).length, 10);
});

test("every avatar PNG exists with exact dimensions, bytes, sha256, and canonical URLs", () => {
  for (const entry of CHARACTER_AVATARS) {
    assert.equal(
      entry.publicUrl,
      `https://coloradostartups.org/art/avatars/${entry.id}.png`,
    );
    assert.equal(
      entry.githubRaw512Url,
      `https://raw.githubusercontent.com/Colorado-Startups/character-kit/main/avatars/${entry.id}-512.png`,
    );
    assert.equal(
      entry.githubRaw1024Url,
      `https://raw.githubusercontent.com/Colorado-Startups/character-kit/main/avatars/${entry.id}-1024.png`,
    );

    const buf512 = readFileSync(path.join(REPO_ROOT, entry.files.png512));
    assert.deepEqual(readPngDimensions(buf512), { width: 512, height: 512 });
    assert.equal(buf512.length, entry.bytes.png512);
    assert.equal(
      createHash("sha256").update(buf512).digest("hex"),
      entry.sha256.png512,
    );

    const buf1024 = readFileSync(path.join(REPO_ROOT, entry.files.png1024));
    assert.deepEqual(readPngDimensions(buf1024), { width: 1024, height: 1024 });
    assert.equal(buf1024.length, entry.bytes.png1024);
    assert.equal(
      createHash("sha256").update(buf1024).digest("hex"),
      entry.sha256.png1024,
    );
  }
});

test("getCharacterAvatar supports case-insensitive lookups and rejects unknown ids", () => {
  const lower = getCharacterAvatar("guildalf");
  const mixed = getCharacterAvatar(" Guildalf ");
  assert.ok(lower);
  assert.equal(mixed, lower);
  assert.equal(lower.name, "Guildalf");
  assert.equal(getCharacterAvatar("unknown"), undefined);
  assert.equal(getCharacterAvatar("constructor"), undefined);
  assert.equal(getCharacterAvatar("__proto__"), undefined);
  assert.equal(getCharacterAvatar("toString"), undefined);
  assert.equal(getCharacterAvatar(null), undefined);
});

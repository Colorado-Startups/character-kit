// SPDX-License-Identifier: Apache-2.0
// Deterministic pure-JS ZIP writer using node:zlib (reproducible archives across OSes).

import { deflateRawSync } from 'node:zlib';

const DOS_EPOCH_TIME = 0;
const DOS_EPOCH_DATE = 0x0021; // 1980-01-01
const UTF8_FLAG = 0x0800;
const enc = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function normalizeZipPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new TypeError('ZIP entry path must be a non-empty string');
  }
  if (rawPath.includes('\0') || rawPath.includes('\\')) {
    throw new TypeError(`ZIP entry path contains invalid characters: ${rawPath}`);
  }
  if (rawPath.startsWith('/')) {
    throw new TypeError(`ZIP entry path must be relative: ${rawPath}`);
  }
  const parts = rawPath.split('/');
  const clean = [];
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..') {
      throw new TypeError(`ZIP entry path contains invalid segment: ${rawPath}`);
    }
    clean.push(seg);
  }
  const joined = clean.join('/');
  if (enc.encode(joined).length > 65535) {
    throw new RangeError(`ZIP entry path exceeds 65535 bytes: ${joined}`);
  }
  return joined;
}

function toBytes(content) {
  if (typeof content === 'string') return enc.encode(content);
  if (content instanceof Uint8Array) return content;
  if (ArrayBuffer.isView(content)) {
    return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
  }
  throw new TypeError('ZIP entry content must be a string or Uint8Array');
}

function u16(view, offset, val) {
  view.setUint16(offset, val & 0xffff, true);
}

function u32(view, offset, val) {
  view.setUint32(offset, val >>> 0, true);
}

export function buildZip(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new TypeError('buildZip requires a non-empty array of entries');
  }
  if (entries.length > 65535) {
    throw new RangeError('ZIP archive cannot contain more than 65535 entries');
  }

  const seen = new Set();
  const normalized = entries.map((entry) => {
    if (!entry || typeof entry !== 'object') {
      throw new TypeError('Each ZIP entry must be an object with path and content');
    }
    const cleanPath = normalizeZipPath(entry.path);
    if (seen.has(cleanPath)) {
      throw new TypeError(`Duplicate ZIP entry path: ${cleanPath}`);
    }
    seen.add(cleanPath);
    const raw = toBytes(entry.content);
    const deflated = raw.length > 0 ? deflateRawSync(raw) : raw;
    const useDeflate = raw.length > 0 && deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    return {
      path: cleanPath,
      nameBytes: enc.encode(cleanPath),
      method: useDeflate ? 8 : 0,
      crc: crc32(raw),
      rawSize: raw.length,
      compSize: payload.length,
      payload,
    };
  });

  normalized.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of normalized) {
    const localHeader = new Uint8Array(30 + item.nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    u32(lv, 0, 0x04034b50);
    u16(lv, 4, 20);
    u16(lv, 6, UTF8_FLAG);
    u16(lv, 8, item.method);
    u16(lv, 10, DOS_EPOCH_TIME);
    u16(lv, 12, DOS_EPOCH_DATE);
    u32(lv, 14, item.crc);
    u32(lv, 18, item.compSize);
    u32(lv, 22, item.rawSize);
    u16(lv, 26, item.nameBytes.length);
    u16(lv, 28, 0);
    localHeader.set(item.nameBytes, 30);

    const centralHeader = new Uint8Array(46 + item.nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    u32(cv, 0, 0x02014b50);
    u16(cv, 4, 0x031e);
    u16(cv, 6, 20);
    u16(cv, 8, UTF8_FLAG);
    u16(cv, 10, item.method);
    u16(cv, 12, DOS_EPOCH_TIME);
    u16(cv, 14, DOS_EPOCH_DATE);
    u32(cv, 16, item.crc);
    u32(cv, 20, item.compSize);
    u32(cv, 24, item.rawSize);
    u16(cv, 28, item.nameBytes.length);
    u16(cv, 30, 0);
    u16(cv, 32, 0);
    u16(cv, 34, 0);
    u16(cv, 36, 0);
    u32(cv, 38, 0o100644 << 16);
    u32(cv, 42, offset);
    centralHeader.set(item.nameBytes, 46);

    localParts.push(localHeader, item.payload);
    centralParts.push(centralHeader);
    offset += localHeader.length + item.payload.length;
  }

  let cdSize = 0;
  for (const part of centralParts) cdSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  u32(ev, 0, 0x06054b50);
  u16(ev, 4, 0);
  u16(ev, 6, 0);
  u16(ev, 8, normalized.length);
  u16(ev, 10, normalized.length);
  u32(ev, 12, cdSize);
  u32(ev, 16, offset);
  u16(ev, 20, 0);

  const totalSize = offset + cdSize + eocd.length;
  const archive = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  archive.set(eocd, cursor);
  return archive;
}

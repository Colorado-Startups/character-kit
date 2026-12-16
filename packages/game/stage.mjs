// SPDX-License-Identifier: Apache-2.0
// Pure Web Standards 3D glTF 2.0 (.glb) validator, procedural fallback builder, and stage controller.

export const DEFAULT_GLB_LIMITS = Object.freeze({
  maxBytes: 8 * 1024 * 1024,
  maxTriangles: 25_000,
  maxStartupJsBytes: 15_360,
});

export const DEFAULT_STAGE_CSP = Object.freeze(
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
);

const GLTF_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942;  // 'BIN\0'

const COMP_COUNT = Object.freeze({
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
});

const COMP_BYTES = Object.freeze({
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
});

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('Expected Uint8Array, ArrayBuffer, or TypedArray');
}

/**
 * Validates a glTF 2.0 binary (.glb) buffer for structural integrity and game-stage budgets.
 * Pure Web Standards implementation (works in Workers, browsers, and Node >=24).
 */
export function validateGlbBuffer(input, customLimits = {}) {
  const bytes = toUint8Array(input);
  const limits = {
    maxBytes: customLimits.maxBytes ?? DEFAULT_GLB_LIMITS.maxBytes,
    maxTriangles: customLimits.maxTriangles ?? DEFAULT_GLB_LIMITS.maxTriangles,
  };
  const errors = [];

  if (bytes.byteLength < 20) {
    errors.push('GLB shorter than 20 bytes');
    return { ok: false, errors, bytes: bytes.byteLength, triangles: 0, meshCount: 0, materialCount: 0 };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const totalLength = view.getUint32(8, true);

  if (magic !== GLTF_MAGIC) {
    errors.push('Not a glTF binary (missing glTF magic)');
  }
  if (version !== 2) {
    errors.push(`Unsupported glTF version ${version}, expected 2`);
  }
  if (totalLength !== bytes.byteLength) {
    errors.push(`Header length ${totalLength} does not match buffer size ${bytes.byteLength}`);
  }
  if (bytes.byteLength > limits.maxBytes) {
    errors.push(`GLB size ${bytes.byteLength} bytes exceeds ${limits.maxBytes} byte budget`);
  }

  let offset = 12;
  let doc = null;
  let binLength = 0;
  let hasBin = false;

  while (offset < bytes.byteLength && offset < totalLength) {
    if (offset + 8 > bytes.byteLength) {
      errors.push('Truncated chunk header');
      break;
    }
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    if (chunkLen % 4 !== 0) {
      errors.push(`Chunk at offset ${offset} is not 4-byte aligned`);
      break;
    }
    const bodyStart = offset + 8;
    const bodyEnd = bodyStart + chunkLen;
    if (bodyEnd > bytes.byteLength) {
      errors.push(`Chunk at offset ${offset} runs past buffer end`);
      break;
    }

    if (chunkType === CHUNK_JSON) {
      try {
        const jsonText = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(bodyStart, bodyEnd));
        doc = JSON.parse(jsonText);
      } catch (err) {
        errors.push(`Invalid JSON chunk: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (chunkType === CHUNK_BIN) {
      hasBin = true;
      binLength = chunkLen;
    }
    offset = bodyEnd;
  }

  if (!doc || typeof doc !== 'object') {
    errors.push('Missing JSON chunk');
    return { ok: false, errors, bytes: bytes.byteLength, triangles: 0, meshCount: 0, materialCount: 0 };
  }

  if (String(doc.asset?.version) !== '2.0') {
    errors.push('asset.version must be "2.0"');
  }

  const bufferViews = Array.isArray(doc.bufferViews) ? doc.bufferViews : [];
  for (let i = 0; i < bufferViews.length; i += 1) {
    const bv = bufferViews[i];
    const bvOffset = bv.byteOffset ?? 0;
    const bvLen = bv.byteLength ?? -1;
    if (!hasBin || (bv.buffer ?? 0) !== 0 || bvOffset < 0 || bvLen < 0 || bvOffset + bvLen > binLength) {
      errors.push(`bufferView ${i} lies outside binary chunk`);
    }
  }

  const accessors = Array.isArray(doc.accessors) ? doc.accessors : [];
  for (let i = 0; i < accessors.length; i += 1) {
    const acc = accessors[i];
    const compCount = COMP_COUNT[acc.type];
    const compBytes = COMP_BYTES[acc.componentType];
    if (!compCount || !compBytes || !Number.isInteger(acc.count) || acc.count < 0) {
      errors.push(`accessor ${i} has invalid type, componentType, or count`);
      continue;
    }
    if (acc.bufferView !== undefined) {
      const bv = bufferViews[acc.bufferView];
      if (!bv) {
        errors.push(`accessor ${i} references missing bufferView ${acc.bufferView}`);
        continue;
      }
      const stride = bv.byteStride || compCount * compBytes;
      const accOffset = acc.byteOffset ?? 0;
      const endByte = acc.count === 0 ? accOffset : accOffset + (acc.count - 1) * stride + compCount * compBytes;
      if (accOffset < 0 || endByte > (bv.byteLength ?? 0)) {
        errors.push(`accessor ${i} runs past bufferView ${acc.bufferView}`);
      }
    }
  }

  const meshes = Array.isArray(doc.meshes) ? doc.meshes : [];
  let triangles = 0;
  for (let mi = 0; mi < meshes.length; mi += 1) {
    const primitives = Array.isArray(meshes[mi]?.primitives) ? meshes[mi].primitives : [];
    for (const prim of primitives) {
      const mode = prim.mode ?? 4;
      if (mode !== 4) continue;
      const posIdx = prim.attributes?.POSITION;
      if (!Number.isInteger(posIdx) || !accessors[posIdx]) {
        errors.push(`mesh ${mi} primitive missing valid POSITION accessor`);
        continue;
      }
      const posAcc = accessors[posIdx];
      if (!Array.isArray(posAcc.min) || !Array.isArray(posAcc.max)) {
        errors.push(`mesh ${mi} POSITION accessor missing min/max bounds`);
      }
      if (prim.indices !== undefined) {
        const idxAcc = accessors[prim.indices];
        if (!idxAcc) {
          errors.push(`mesh ${mi} references missing indices accessor ${prim.indices}`);
          continue;
        }
        triangles += Math.floor(idxAcc.count / 3);
      } else {
        triangles += Math.floor(posAcc.count / 3);
      }
    }
  }

  if (triangles === 0) {
    errors.push('GLB contains zero triangles');
  } else if (triangles > limits.maxTriangles) {
    errors.push(`Triangle count ${triangles} exceeds ${limits.maxTriangles} triangle budget`);
  }

  const materialCount = Array.isArray(doc.materials) ? doc.materials.length : 0;
  return {
    ok: errors.length === 0,
    errors,
    bytes: bytes.byteLength,
    triangles,
    meshCount: meshes.length,
    materialCount,
  };
}

/**
 * Builds a valid minimal glTF 2.0 binary (.glb) octahedron beacon for sample stages and tests.
 */
export function buildMinimalGlb(options = {}) {
  const name = typeof options.name === 'string' && options.name.trim() ? options.name.trim() : 'CharacterBeacon';
  const radius = Number.isFinite(options.radius) && options.radius > 0 ? options.radius : 1;

  // 6 vertices of an octahedron (18 floats = 72 bytes)
  const positions = new Float32Array([
    0, radius, 0,
    radius, 0, 0,
    0, 0, radius,
    -radius, 0, 0,
    0, 0, -radius,
    0, -radius, 0,
  ]);
  // 8 triangles = 24 uint16 indices = 48 bytes
  const indices = new Uint16Array([
    0, 1, 2,
    0, 2, 3,
    0, 3, 4,
    0, 4, 1,
    5, 2, 1,
    5, 3, 2,
    5, 4, 3,
    5, 1, 4,
  ]);

  const binByteLength = positions.byteLength + indices.byteLength; // 120 bytes (4-byte aligned)
  const binBytes = new Uint8Array(binByteLength);
  binBytes.set(new Uint8Array(positions.buffer), 0);
  binBytes.set(new Uint8Array(indices.buffer), positions.byteLength);

  const gltfDoc = {
    asset: { version: '2.0', generator: '@colorado-startups/character-kit/game' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{
      name,
      primitives: [{
        attributes: { POSITION: 0 },
        indices: 1,
        material: 0,
      }],
    }],
    materials: [{
      name: 'BrandGold',
      pbrMetallicRoughness: {
        baseColorFactor: [0.95, 0.72, 0.22, 1.0],
        metallicFactor: 0.25,
        roughnessFactor: 0.45,
      },
    }],
    buffers: [{ byteLength: binByteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength, target: 34963 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 6,
        type: 'VEC3',
        min: [-radius, -radius, -radius],
        max: [radius, radius, radius],
      },
      {
        bufferView: 1,
        componentType: 5123,
        count: 24,
        type: 'SCALAR',
      },
    ],
  };

  const rawJson = new TextEncoder().encode(JSON.stringify(gltfDoc));
  const jsonPad = (4 - (rawJson.byteLength % 4)) % 4;
  const jsonChunkLen = rawJson.byteLength + jsonPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binByteLength;

  const out = new Uint8Array(totalLen);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, GLTF_MAGIC, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLen, true);

  outView.setUint32(12, jsonChunkLen, true);
  outView.setUint32(16, CHUNK_JSON, true);
  out.set(rawJson, 20);
  for (let i = 0; i < jsonPad; i += 1) {
    out[20 + rawJson.byteLength + i] = 0x20;
  }

  const binHeaderAt = 20 + jsonChunkLen;
  outView.setUint32(binHeaderAt, binByteLength, true);
  outView.setUint32(binHeaderAt + 4, CHUNK_BIN, true);
  out.set(binBytes, binHeaderAt + 8);

  return out;
}

/**
 * Checks an HTML document for inline <script> blocks or inline event handlers.
 */
export function assertStrictCspHtml(html) {
  if (typeof html !== 'string') {
    throw new TypeError('assertStrictCspHtml expects an HTML string');
  }
  const errors = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRe.exec(html)) !== null) {
    const attrs = match[1] || '';
    const body = (match[2] || '').trim();
    const hasSrc = /\bsrc\s*=/i.test(attrs);
    if (!hasSrc || body.length > 0) {
      errors.push('Inline <script> code is forbidden under script-src self CSP');
    }
  }
  if (/\son[a-z]+\s*=/i.test(html)) {
    errors.push('Inline on* event handler attributes are forbidden under strict CSP');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Creates a headless 3D stage state controller for character games (motion pause, audio mute, sample/live mode).
 */
export function createStageController(initialState = {}) {
  let motionPaused = Boolean(initialState.motionPaused);
  let muted = Boolean(initialState.muted);
  let mode = initialState.mode === 'live' ? 'live' : 'sample';
  let cameraAngleDeg = Number.isFinite(initialState.cameraAngleDeg) ? Number(initialState.cameraAngleDeg) : 0;
  let glbReport = initialState.glbReport ? { ...initialState.glbReport } : null;

  return {
    setMotionPaused(next) {
      motionPaused = Boolean(next);
      return motionPaused;
    },
    toggleMotion() {
      motionPaused = !motionPaused;
      return motionPaused;
    },
    setMuted(next) {
      muted = Boolean(next);
      return muted;
    },
    toggleMuted() {
      muted = !muted;
      return muted;
    },
    setMode(next) {
      if (next !== 'sample' && next !== 'live') {
        throw new TypeError(`Invalid stage mode: ${next}`);
      }
      mode = next;
      return mode;
    },
    setCameraAngle(deg) {
      if (!Number.isFinite(deg)) {
        throw new TypeError('cameraAngleDeg must be a finite number');
      }
      cameraAngleDeg = ((deg % 360) + 360) % 360;
      return cameraAngleDeg;
    },
    attachGlbReport(report) {
      glbReport = report ? { ...report } : null;
      return glbReport;
    },
    snapshot() {
      return {
        motionPaused,
        muted,
        mode,
        cameraAngleDeg,
        glbReport: glbReport ? { ...glbReport } : null,
      };
    },
  };
}

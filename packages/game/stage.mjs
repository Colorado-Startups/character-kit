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
  let chunkIndex = 0;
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
      if (chunkIndex !== 0 || doc !== null) {
        errors.push('JSON chunk must appear first and only once in GLB 2.0');
      } else {
        try {
          const jsonText = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(bodyStart, bodyEnd));
          doc = JSON.parse(jsonText);
        } catch (err) {
          errors.push(`Invalid JSON chunk: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } else if (chunkType === CHUNK_BIN) {
      if (chunkIndex !== 1 || hasBin) {
        errors.push('BIN chunk must appear second and at most once in GLB 2.0');
      } else {
        hasBin = true;
        binLength = chunkLen;
      }
    } else if (chunkIndex === 0) {
      errors.push('First chunk in GLB 2.0 must be JSON');
    }
    chunkIndex += 1;
    offset = bodyEnd;
  }

  if (!doc || typeof doc !== 'object') {
    errors.push('Missing JSON chunk');
    return { ok: false, errors, bytes: bytes.byteLength, triangles: 0, meshCount: 0, materialCount: 0 };
  }

  if (String(doc.asset?.version) !== '2.0') {
    errors.push('asset.version must be "2.0"');
  }

  const buffers = Array.isArray(doc.buffers) ? doc.buffers : [];
  const declaredBuf0Len = (() => {
    const b0 = buffers[0];
    if (!b0 || typeof b0 !== 'object' || Array.isArray(b0) || !Number.isInteger(b0.byteLength) || b0.byteLength < 0) {
      if (hasBin) errors.push('buffer 0 must declare a valid non-negative integer byteLength');
      return 0;
    }
    if (b0.byteLength > binLength) {
      errors.push(`buffer 0 byteLength ${b0.byteLength} exceeds BIN chunk length ${binLength}`);
      return binLength;
    }
    return b0.byteLength;
  })();

  const bufferViews = Array.isArray(doc.bufferViews) ? doc.bufferViews : [];
  for (let i = 0; i < bufferViews.length; i += 1) {
    const bv = bufferViews[i];
    if (!bv || typeof bv !== 'object' || Array.isArray(bv)) {
      errors.push(`bufferView ${i} must be an object`);
      continue;
    }
    const bvBuffer = bv.buffer === undefined ? 0 : bv.buffer;
    const bvOffset = bv.byteOffset === undefined ? 0 : bv.byteOffset;
    const bvLen = bv.byteLength;
    if (
      !hasBin
      || bvBuffer !== 0
      || !Number.isInteger(bvOffset)
      || !Number.isInteger(bvLen)
      || bvOffset < 0
      || bvLen < 0
      || bvOffset + bvLen > declaredBuf0Len
    ) {
      errors.push(`bufferView ${i} lies outside declared buffer 0`);
    }
  }

  const accessors = Array.isArray(doc.accessors) ? doc.accessors : [];
  for (let i = 0; i < accessors.length; i += 1) {
    const acc = accessors[i];
    if (!acc || typeof acc !== 'object' || Array.isArray(acc)) {
      errors.push(`accessor ${i} must be an object`);
      continue;
    }
    const compCount = COMP_COUNT[acc.type];
    const compBytes = COMP_BYTES[acc.componentType];
    if (!compCount || !compBytes || !Number.isInteger(acc.count) || acc.count < 0) {
      errors.push(`accessor ${i} has invalid type, componentType, or count`);
      continue;
    }
    if (acc.bufferView !== undefined) {
      if (!Number.isInteger(acc.bufferView) || acc.bufferView < 0 || acc.bufferView >= bufferViews.length) {
        errors.push(`accessor ${i} references missing bufferView ${String(acc.bufferView)}`);
        continue;
      }
      const bv = bufferViews[acc.bufferView];
      if (!bv || typeof bv !== 'object' || Array.isArray(bv)) {
        errors.push(`accessor ${i} references invalid bufferView ${acc.bufferView}`);
        continue;
      }
      const elemBytes = compCount * compBytes;
      const stride = bv.byteStride === undefined ? elemBytes : bv.byteStride;
      const accOffset = acc.byteOffset === undefined ? 0 : acc.byteOffset;
      const bvLen = Number.isInteger(bv.byteLength) ? bv.byteLength : 0;
      if (!Number.isInteger(stride) || stride < elemBytes) {
        errors.push(`bufferView ${acc.bufferView} has invalid byteStride ${String(bv.byteStride)}`);
        continue;
      }
      if (!Number.isInteger(accOffset) || accOffset < 0) {
        errors.push(`accessor ${i} has invalid byteOffset ${String(acc.byteOffset)}`);
        continue;
      }
      const endByte = acc.count === 0 ? accOffset : accOffset + (acc.count - 1) * stride + elemBytes;
      if (endByte > bvLen) {
        errors.push(`accessor ${i} runs past bufferView ${acc.bufferView}`);
      }
    }
  }

  const meshes = Array.isArray(doc.meshes) ? doc.meshes : [];
  let triangles = 0;
  for (let mi = 0; mi < meshes.length; mi += 1) {
    const mesh = meshes[mi];
    if (!mesh || typeof mesh !== 'object' || Array.isArray(mesh)) {
      errors.push(`mesh ${mi} must be an object`);
      continue;
    }
    const primitives = Array.isArray(mesh.primitives) ? mesh.primitives : [];
    for (const prim of primitives) {
      if (!prim || typeof prim !== 'object' || Array.isArray(prim)) {
        errors.push(`mesh ${mi} contains invalid primitive`);
        continue;
      }
      const mode = prim.mode === undefined ? 4 : prim.mode;
      if (!Number.isInteger(mode) || mode < 0 || mode > 6) {
        errors.push(`mesh ${mi} has unsupported primitive mode ${String(prim.mode)}`);
        continue;
      }
      if (mode < 4) continue; // points/lines contribute 0 triangles
      const attrs = prim.attributes && typeof prim.attributes === 'object' ? prim.attributes : null;
      const posIdx = attrs?.POSITION;
      if (!Number.isInteger(posIdx) || posIdx < 0 || posIdx >= accessors.length || !accessors[posIdx]) {
        errors.push(`mesh ${mi} primitive missing valid POSITION accessor`);
        continue;
      }
      const posAcc = accessors[posIdx];
      if (!Array.isArray(posAcc.min) || !Array.isArray(posAcc.max)) {
        errors.push(`mesh ${mi} POSITION accessor missing min/max bounds`);
      }
      let elemCount = Number.isInteger(posAcc.count) && posAcc.count >= 0 ? posAcc.count : 0;
      if (prim.indices !== undefined) {
        if (!Number.isInteger(prim.indices) || prim.indices < 0 || prim.indices >= accessors.length || !accessors[prim.indices]) {
          errors.push(`mesh ${mi} references missing indices accessor ${String(prim.indices)}`);
          continue;
        }
        const idxAcc = accessors[prim.indices];
        elemCount = Number.isInteger(idxAcc.count) && idxAcc.count >= 0 ? idxAcc.count : 0;
      }
      if (mode === 4) {
        triangles += Math.floor(elemCount / 3);
      } else if (elemCount >= 3) {
        triangles += elemCount - 2;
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
 * Checks an HTML document for inline <script> blocks, unclosed <script> tags, or inline event handlers.
 */
export function assertStrictCspHtml(html) {
  if (typeof html !== 'string') {
    throw new TypeError('assertStrictCspHtml expects an HTML string');
  }
  const errors = [];
  // ASCII-only lowercase fold keeps UTF-16 indices identical to `html` (avoids Turkish dotted I offset drift).
  const lower = html.replace(/[A-Z]/g, (char) => char.toLowerCase());
  let pos = 0;
  let svgDepth = 0;

  while (pos < lower.length) {
    const lt = lower.indexOf('<', pos);
    if (lt === -1) break;

    if (lower.startsWith('<script', lt)) {
      const boundary = lower[lt + 7];
      if (boundary === undefined || boundary === '>' || boundary === '/' || /\s/.test(boundary)) {
        const openEnd = lower.indexOf('>', lt + 7);
        if (openEnd === -1) {
          errors.push('Unclosed <script tag is forbidden under strict CSP');
          break;
        }
        const attrs = html.slice(lt + 7, openEnd);
        const hasSrc = /(?:^|[\s/])src\s*=/i.test(attrs);
        const closeStart = lower.indexOf('</script', openEnd + 1);
        if (closeStart === -1) {
          errors.push('Unclosed <script> element is forbidden under strict CSP');
          break;
        }
        const closeBoundary = lower[closeStart + 8];
        const closeEnd = lower.indexOf('>', closeStart + 8);
        if (
          closeEnd === -1
          || (closeBoundary !== '>' && !/\s/.test(closeBoundary || ''))
        ) {
          errors.push('Malformed </script> closing tag is forbidden under strict CSP');
          break;
        }
        const body = html.slice(openEnd + 1, closeStart).trim();
        if (!hasSrc || body.length > 0) {
          errors.push('Inline <script> code is forbidden under script-src self CSP');
        }
        if (/(?:^|[\s/])on[a-z]+\s*=/i.test(attrs)) {
          errors.push('Inline on* event handler attributes are forbidden under strict CSP');
        }
        pos = closeEnd + 1;
        continue;
      }
    }

    const gt = lower.indexOf('>', lt + 1);
    if (gt === -1) break;
    const tagContent = html.slice(lt + 1, gt);
    if (/(?:^|[\s/])on[a-z]+\s*=/i.test(tagContent)) {
      errors.push('Inline on* event handler attributes are forbidden under strict CSP');
    }
    const lowerTag = lower.slice(lt + 1, gt).trimStart();
    const isClosing = lowerTag.startsWith('/');
    const isSelfClosing = tagContent.trimEnd().endsWith('/');
    const tagName = (isClosing ? lowerTag.slice(1).trimStart() : lowerTag).split(/[\s/>]/, 1)[0];

    if (tagName === 'svg') {
      if (isClosing) {
        svgDepth = Math.max(0, svgDepth - 1);
      } else if (!isSelfClosing) {
        svgDepth += 1;
      }
      pos = gt + 1;
      continue;
    }

    if (!isClosing && !isSelfClosing && svgDepth === 0 && (tagName === 'textarea' || tagName === 'title' || tagName === 'style')) {
      const closeTag = `</${tagName}`;
      const rawCloseStart = lower.indexOf(closeTag, gt + 1);
      if (rawCloseStart === -1) {
        pos = gt + 1;
      } else {
        const rawCloseEnd = lower.indexOf('>', rawCloseStart + closeTag.length);
        pos = rawCloseEnd === -1 ? lower.length : rawCloseEnd + 1;
      }
      continue;
    }
    pos = gt + 1;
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
  let cameraAngleDeg = Number.isFinite(initialState.cameraAngleDeg)
    ? ((Number(initialState.cameraAngleDeg) % 360) + 360) % 360
    : 0;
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

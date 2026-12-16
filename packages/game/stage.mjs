// SPDX-License-Identifier: Apache-2.0
// Pure Web Standards 3D glTF 2.0 (.glb) validator, procedural fallback builder, and stage controller.

export const DEFAULT_GLB_LIMITS = Object.freeze({
  maxBytes: 8 * 1024 * 1024,
  maxTriangles: 25_000,
  maxStartupJsBytes: 15_360,
});

export const DEFAULT_STAGE_CSP = Object.freeze(
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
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
  if (doc.buffers !== undefined && !Array.isArray(doc.buffers)) {
    errors.push('buffers must be an array');
  }
  if (buffers.length > 1) {
    errors.push(`GLB must contain at most 1 buffer, found ${buffers.length}`);
  }
  for (let i = 0; i < buffers.length; i += 1) {
    const buf = buffers[i];
    if (buf && typeof buf === 'object' && !Array.isArray(buf) && buf.uri !== undefined) {
      errors.push(`buffer ${i} must not specify a uri in GLB`);
    }
  }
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

  if (doc.images !== undefined) {
    if (!Array.isArray(doc.images)) {
      errors.push('images must be an array');
    } else {
      for (let i = 0; i < doc.images.length; i += 1) {
        const img = doc.images[i];
        if (!img || typeof img !== 'object' || Array.isArray(img)) {
          errors.push(`image ${i} must be an object`);
          continue;
        }
        if (img.uri !== undefined) {
          errors.push(`image ${i} must not specify a uri in GLB`);
        }
        if (img.bufferView === undefined) {
          if (img.uri === undefined) {
            errors.push(`image ${i} must specify a valid bufferView`);
          }
        } else if (
          !Number.isInteger(img.bufferView)
          || img.bufferView < 0
          || img.bufferView >= bufferViews.length
          || !bufferViews[img.bufferView]
          || typeof bufferViews[img.bufferView] !== 'object'
          || Array.isArray(bufferViews[img.bufferView])
        ) {
          errors.push(`image ${i} references out-of-bounds bufferView ${String(img.bufferView)}`);
        }
      }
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

const URI_ATTRS = new Set([
  'href',
  'xlink:href',
  'src',
  'action',
  'formaction',
  'data',
  'poster',
  'cite',
  'background',
  'longdesc',
  'codebase',
  'usemap',
  'profile',
]);

const UNSAFE_SCRIPT_SRC_RE = /^(?:[/\\]{2}|[/\\]\\|https?:|data:|blob:|filesystem:|javascript:|vbscript:)/;
const UNSAFE_URI_RE = /^(?:javascript|vbscript):/;
const SVG_HTML_INTEGRATION_POINTS = new Set(['foreignobject', 'desc', 'title']);
const HTML_VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
const SVG_BREAKOUT_TAGS = new Set([
  'b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt',
  'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img',
  'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small',
  'span', 'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var',
]);

function isSvgBreakoutTag(tagName, attrs) {
  if (SVG_BREAKOUT_TAGS.has(tagName)) return true;
  if (tagName === 'font') {
    return attrs.some((a) => a.name === 'color' || a.name === 'face' || a.name === 'size');
  }
  return false;
}

function asciiLower(str) {
  return str.replace(/[A-Z]/g, (char) => char.toLowerCase());
}

function decodeHtmlEntities(value) {
  return value.replace(/&(?:#x([0-9a-f]+);?|#([0-9]+);?|(colon|tab|newline|amp|quot|apos|lt|gt);)/gi, (match, hex, dec, named) => {
    if (hex) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD';
    }
    if (dec) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD';
    }
    switch (named.toLowerCase()) {
      case 'colon': return ':';
      case 'tab': return '\t';
      case 'newline': return '\n';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'lt': return '<';
      case 'gt': return '>';
      default: return match;
    }
  });
}

function normalizeUriForSchemeCheck(raw) {
  const decoded = decodeHtmlEntities(raw);
  return asciiLower(
    decoded
      .replace(/[\u0009\u000a\u000d]/g, '')
      .replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, ''),
  );
}

function parseStartTag(html, startAfterName) {
  const len = html.length;
  const attrs = [];
  let i = startAfterName;
  let selfClosing = false;

  while (i < len) {
    while (i < len && /[\s/]/.test(html[i])) {
      selfClosing = html[i] === '/';
      i += 1;
    }
    if (i >= len) return null;
    if (html[i] === '>') {
      return { end: i, selfClosing, attrs };
    }

    selfClosing = false;
    const nameStart = i;
    if (i < len && html[i] === '=') {
      i += 1;
    }
    while (i < len && !/[\s=/>]/.test(html[i])) {
      i += 1;
    }
    const name = asciiLower(html.slice(nameStart, i));

    let j = i;
    while (j < len && /\s/.test(html[j])) {
      j += 1;
    }

    let hasValue = false;
    let value = '';
    if (j < len && html[j] === '=') {
      hasValue = true;
      i = j + 1;
      while (i < len && /\s/.test(html[i])) {
        i += 1;
      }
      if (i >= len) return null;
      const q = html[i];
      if (q === '"' || q === "'") {
        i += 1;
        const valStart = i;
        while (i < len && html[i] !== q) {
          i += 1;
        }
        if (i >= len) return null;
        value = html.slice(valStart, i);
        i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(html[i])) {
          i += 1;
        }
        if (i >= len) return null;
        value = html.slice(valStart, i);
      }
    }

    if (name) {
      attrs.push({ name, value, hasValue });
    }
  }
  return null;
}

function findClosingTag(lower, html, tagName, fromIndex) {
  const prefix = `</${tagName}`;
  let searchFrom = fromIndex;
  while (searchFrom < lower.length) {
    const idx = lower.indexOf(prefix, searchFrom);
    if (idx === -1) return null;
    const boundary = lower[idx + prefix.length];
    if (boundary === undefined) {
      return { start: idx, end: -1, malformed: true };
    }
    if (boundary === '>' || boundary === '/' || /\s/.test(boundary)) {
      const closeTag = parseStartTag(html, idx + prefix.length);
      if (!closeTag) {
        return { start: idx, end: -1, malformed: true };
      }
      return { start: idx, end: closeTag.end, malformed: false };
    }
    searchFrom = idx + prefix.length;
  }
  return null;
}

function checkTagAttributes(tagName, attrs, inSvg, errors) {
  let httpEquiv = '';
  let metaContent = '';

  for (const attr of attrs) {
    if (attr.hasValue && /^on[a-z]+$/.test(attr.name)) {
      errors.push('Inline on* event handler attributes are forbidden under strict CSP');
    }

    if (tagName === 'script' && attr.hasValue && (attr.name === 'src' || (inSvg && (attr.name === 'href' || attr.name === 'xlink:href')))) {
      if (UNSAFE_SCRIPT_SRC_RE.test(normalizeUriForSchemeCheck(attr.value))) {
        errors.push('External or unsafe <script> source URI is forbidden under strict CSP');
      }
      continue;
    }

    if (attr.hasValue && URI_ATTRS.has(attr.name)) {
      if (UNSAFE_URI_RE.test(normalizeUriForSchemeCheck(attr.value))) {
        errors.push('javascript: and vbscript: URIs are forbidden under strict CSP');
      }
    } else if (attr.hasValue && attr.name === 'ping') {
      for (const token of attr.value.trim().split(/\s+/)) {
        if (token && UNSAFE_URI_RE.test(normalizeUriForSchemeCheck(token))) {
          errors.push('javascript: and vbscript: URIs are forbidden under strict CSP');
          break;
        }
      }
    } else if (attr.hasValue && attr.name === 'srcset') {
      for (const candidate of attr.value.split(',')) {
        const urlToken = candidate.trim().split(/\s+/, 1)[0];
        if (urlToken && UNSAFE_URI_RE.test(normalizeUriForSchemeCheck(urlToken))) {
          errors.push('javascript: and vbscript: URIs are forbidden under strict CSP');
          break;
        }
      }
    }

    if (tagName === 'meta' && attr.hasValue) {
      if (attr.name === 'http-equiv') httpEquiv = asciiLower(attr.value.trim());
      if (attr.name === 'content') metaContent = attr.value;
    }
  }

  if (tagName === 'meta' && httpEquiv === 'refresh' && metaContent) {
    const match = metaContent.match(/[;,]\s*url\s*=\s*(.+)$/i);
    if (match) {
      let target = match[1].trim();
      if ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'"))) {
        target = target.slice(1, -1);
      }
      if (UNSAFE_URI_RE.test(normalizeUriForSchemeCheck(target))) {
        errors.push('javascript: and vbscript: URIs are forbidden under strict CSP');
      }
    }
  }
}

/**
 * Checks an HTML document for inline <script> blocks, unclosed <script> tags, unsafe URIs, or inline event handlers.
 */
export function assertStrictCspHtml(html) {
  if (typeof html !== 'string') {
    throw new TypeError('assertStrictCspHtml expects an HTML string');
  }
  const errors = [];
  // ASCII-only lowercase fold keeps UTF-16 indices identical to `html` (avoids Turkish dotted I offset drift).
  const lower = asciiLower(html);
  let pos = 0;
  const contextStack = [];
  const topContext = () => (contextStack.length > 0 ? contextStack[contextStack.length - 1] : null);
  const isSvgContext = () => topContext()?.kind === 'svg';
  const allowsCdata = () => {
    const top = topContext();
    return top !== null && (top.kind === 'svg' || top.kind === 'integration');
  };
  const findLastIndex = (predicate) => {
    for (let idx = contextStack.length - 1; idx >= 0; idx -= 1) {
      if (predicate(contextStack[idx])) return idx;
    }
    return -1;
  };

  while (pos < lower.length) {
    const lt = lower.indexOf('<', pos);
    if (lt === -1) break;

    if (allowsCdata() && html.startsWith('<![CDATA[', lt)) {
      const cdataEnd = html.indexOf(']]>', lt + 9);
      if (cdataEnd === -1) break;
      pos = cdataEnd + 3;
      continue;
    }

    if (html.startsWith('<!--', lt)) {
      if (html.startsWith('<!-->', lt)) {
        pos = lt + 5;
        continue;
      }
      if (html.startsWith('<!--->', lt)) {
        pos = lt + 6;
        continue;
      }
      const endA = html.indexOf('-->', lt + 4);
      const endB = html.indexOf('--!>', lt + 4);
      if (endA === -1 && endB === -1) break;
      if (endA !== -1 && (endB === -1 || endA < endB)) {
        pos = endA + 3;
      } else {
        pos = endB + 4;
      }
      continue;
    }

    const nextCh = html[lt + 1];
    if (nextCh === '!' || nextCh === '?') {
      const gt = html.indexOf('>', lt + 2);
      if (gt === -1) break;
      pos = gt + 1;
      continue;
    }

    if (nextCh === '/') {
      const afterSlash = html[lt + 2];
      if (!afterSlash || !/[a-z]/i.test(afterSlash)) {
        const gt = html.indexOf('>', lt + 2);
        if (gt === -1) break;
        pos = gt + 1;
        continue;
      }
      let cursor = lt + 2;
      while (cursor < lower.length && !/[\s/>]/.test(lower[cursor])) {
        cursor += 1;
      }
      const tagName = lower.slice(lt + 2, cursor);
      const tag = parseStartTag(html, cursor);
      if (!tag) break;
      if (tagName === 'svg') {
        const idx = findLastIndex((entry) => entry.kind === 'svg');
        if (idx !== -1) contextStack.length = idx;
      } else if (SVG_HTML_INTEGRATION_POINTS.has(tagName)) {
        const lastSvg = findLastIndex((entry) => entry.kind === 'svg');
        const idx = findLastIndex((entry) => entry.kind === 'integration' && entry.tagName === tagName);
        if (idx > lastSvg) contextStack.length = idx;
      } else if (contextStack.length > 0 && !isSvgContext()) {
        const lastIntegration = findLastIndex((entry) => entry.kind === 'integration');
        for (let idx = contextStack.length - 1; idx > lastIntegration; idx -= 1) {
          if (contextStack[idx].kind === 'html' && contextStack[idx].tagName === tagName) {
            contextStack.length = idx;
            break;
          }
        }
      }
      pos = tag.end + 1;
      continue;
    }

    if (!nextCh || !/[a-z]/i.test(nextCh)) {
      pos = lt + 1;
      continue;
    }

    let cursor = lt + 1;
    while (cursor < lower.length && !/[\s/>]/.test(lower[cursor])) {
      cursor += 1;
    }
    const tagName = lower.slice(lt + 1, cursor);
    const tag = parseStartTag(html, cursor);
    if (!tag) {
      if (tagName === 'script') {
        errors.push('Unclosed <script tag is forbidden under strict CSP');
      }
      break;
    }

    const inSvg = isSvgContext();
    checkTagAttributes(tagName, tag.attrs, inSvg, errors);

    if (tagName === 'script') {
      const hasSrc = tag.attrs.some((a) => (
        (a.name === 'src' || (inSvg && (a.name === 'href' || a.name === 'xlink:href')))
        && a.hasValue
        && a.value.trim().length > 0
      ));
      if (inSvg && tag.selfClosing) {
        if (!hasSrc) {
          errors.push('Inline <script> code is forbidden under script-src self CSP');
        }
        pos = tag.end + 1;
        continue;
      }
      const close = findClosingTag(lower, html, 'script', tag.end + 1);
      if (!close) {
        errors.push('Unclosed <script> element is forbidden under strict CSP');
        break;
      }
      if (close.malformed) {
        errors.push('Malformed </script> closing tag is forbidden under strict CSP');
        break;
      }
      const body = html.slice(tag.end + 1, close.start).trim();
      if (!hasSrc || body.length > 0) {
        errors.push('Inline <script> code is forbidden under script-src self CSP');
      }
      pos = close.end + 1;
      continue;
    }

    if (tagName === 'svg') {
      if (!tag.selfClosing) {
        contextStack.push({ kind: 'svg', tagName: 'svg' });
      }
      pos = tag.end + 1;
      continue;
    }

    if (inSvg && SVG_HTML_INTEGRATION_POINTS.has(tagName)) {
      if (!tag.selfClosing) {
        contextStack.push({ kind: 'integration', tagName });
      }
      pos = tag.end + 1;
      continue;
    }

    if (!inSvg && (tagName === 'textarea' || tagName === 'title' || tagName === 'style')) {
      const close = findClosingTag(lower, html, tagName, tag.end + 1);
      if (!close || close.malformed) {
        pos = tag.end + 1;
      } else {
        pos = close.end + 1;
      }
      continue;
    }

    if (inSvg && isSvgBreakoutTag(tagName, tag.attrs)) {
      const lastIntegration = findLastIndex((entry) => entry.kind === 'integration');
      contextStack.length = lastIntegration === -1 ? 0 : lastIntegration + 1;
      if (contextStack.length > 0 && !HTML_VOID_ELEMENTS.has(tagName)) {
        contextStack.push({ kind: 'html', tagName });
      }
      pos = tag.end + 1;
      continue;
    }

    if (!inSvg && contextStack.length > 0 && !HTML_VOID_ELEMENTS.has(tagName)) {
      contextStack.push({ kind: 'html', tagName });
    }

    pos = tag.end + 1;
  }

  return { ok: errors.length === 0, errors };
}

const CAMERA_ZOOM_MIN = 0.5;
const CAMERA_ZOOM_MAX = 3;
const DEFAULT_CAMERA_ZOOM = 1;
const CAMERA_PITCH_MIN = -45;
const CAMERA_PITCH_MAX = 60;
const DEFAULT_CAMERA_PITCH_DEG = 12;

const CAMERA_PRESETS = Object.freeze({
  hero: Object.freeze({ cameraAngleDeg: 0, cameraZoom: 1, cameraPitchDeg: 12 }),
  orbit: Object.freeze({ cameraAngleDeg: 45, cameraZoom: 1.2, cameraPitchDeg: 20 }),
  inspect: Object.freeze({ cameraAngleDeg: 15, cameraZoom: 2, cameraPitchDeg: 6 }),
});

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeAngleDeg(deg) {
  return ((deg % 360) + 360) % 360;
}

/**
 * Validates a glTF 2.0 binary (.glb) buffer and computes byte and triangle budget percentages.
 */
export function inspectGlbSummary(input, customLimits = {}) {
  const limits = {
    maxBytes: customLimits.maxBytes ?? DEFAULT_GLB_LIMITS.maxBytes,
    maxTriangles: customLimits.maxTriangles ?? DEFAULT_GLB_LIMITS.maxTriangles,
  };
  const report = validateGlbBuffer(input, limits);
  const byteBudgetPct = limits.maxBytes > 0
    ? Math.round((report.bytes / limits.maxBytes) * 10000) / 100
    : (report.bytes > 0 ? 100 : 0);
  const triangleBudgetPct = limits.maxTriangles > 0
    ? Math.round((report.triangles / limits.maxTriangles) * 10000) / 100
    : (report.triangles > 0 ? 100 : 0);
  return {
    ...report,
    limits,
    byteBudgetPct,
    triangleBudgetPct,
  };
}

/**
 * Creates a headless 3D stage state controller for character games (motion pause, audio mute, sample/live mode).
 */
export function createStageController(initialState = {}) {
  let motionPaused = Boolean(initialState.motionPaused);
  let muted = Boolean(initialState.muted);
  let mode = initialState.mode === 'live' ? 'live' : 'sample';
  let cameraAngleDeg = Number.isFinite(initialState.cameraAngleDeg)
    ? normalizeAngleDeg(Number(initialState.cameraAngleDeg))
    : 0;
  let cameraZoom = Number.isFinite(initialState.cameraZoom)
    ? clamp(Number(initialState.cameraZoom), CAMERA_ZOOM_MIN, CAMERA_ZOOM_MAX)
    : DEFAULT_CAMERA_ZOOM;
  let cameraPitchDeg = Number.isFinite(initialState.cameraPitchDeg)
    ? clamp(Number(initialState.cameraPitchDeg), CAMERA_PITCH_MIN, CAMERA_PITCH_MAX)
    : DEFAULT_CAMERA_PITCH_DEG;
  let glbReport = initialState.glbReport ? { ...initialState.glbReport } : null;

  const snapshot = () => ({
    motionPaused,
    muted,
    mode,
    cameraAngleDeg,
    cameraZoom,
    cameraPitchDeg,
    glbReport: glbReport ? { ...glbReport } : null,
  });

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
      cameraAngleDeg = normalizeAngleDeg(deg);
      return cameraAngleDeg;
    },
    setCameraZoom(zoom) {
      if (!Number.isFinite(zoom)) {
        throw new TypeError('cameraZoom must be a finite number');
      }
      cameraZoom = clamp(zoom, CAMERA_ZOOM_MIN, CAMERA_ZOOM_MAX);
      return cameraZoom;
    },
    setCameraPitch(deg) {
      if (!Number.isFinite(deg)) {
        throw new TypeError('cameraPitchDeg must be a finite number');
      }
      cameraPitchDeg = clamp(deg, CAMERA_PITCH_MIN, CAMERA_PITCH_MAX);
      return cameraPitchDeg;
    },
    applyPreset(preset) {
      const config = typeof preset === 'string' && Object.hasOwn(CAMERA_PRESETS, preset)
        ? CAMERA_PRESETS[preset]
        : null;
      if (!config) {
        throw new TypeError(`Invalid camera preset: ${preset}`);
      }
      cameraAngleDeg = config.cameraAngleDeg;
      cameraZoom = config.cameraZoom;
      cameraPitchDeg = config.cameraPitchDeg;
      return snapshot();
    },
    attachGlbReport(report) {
      glbReport = report ? { ...report } : null;
      return glbReport;
    },
    snapshot,
  };
}

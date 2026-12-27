// SPDX-License-Identifier: Apache-2.0
// Pure Web Standards stdio JSON-RPC 2.0 MCP wrapper re-exporting @colorado-startups/cloudflare-free-tier-guard/edge.

import {
  createMcpWorkerHandler,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_PROTOCOL_VERSION,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  LEGACY_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@colorado-startups/cloudflare-free-tier-guard/edge';

export {
  createMcpWorkerHandler,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_PROTOCOL_VERSION,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  LEGACY_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
};

export const STDIO_DEFAULT_ORIGIN = 'https://stdio.local';
export const STDIO_DEFAULT_MCP_PATH = '/mcp';
export const DEFAULT_MAX_LINE_BYTES = DEFAULT_MAX_BODY_BYTES;

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_INTERNAL_ERROR = -32603;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function makeRpcError(id, code, message) {
  return {
    jsonrpc: '2.0',
    id: id === undefined ? null : id,
    error: { code, message },
  };
}

function normalizeOrigin(rawOrigin) {
  const candidate = rawOrigin === undefined ? STDIO_DEFAULT_ORIGIN : rawOrigin;
  if (typeof candidate !== 'string' || !candidate.trim()) {
    throw new TypeError('origin must be a non-empty http(s) URL string');
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new TypeError(`Invalid origin URL: ${candidate}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TypeError(`origin must use http: or https:, got ${parsed.protocol}`);
  }
  return parsed.origin;
}

function normalizeMcpPath(rawPath) {
  const candidate = rawPath === undefined ? STDIO_DEFAULT_MCP_PATH : rawPath;
  if (typeof candidate !== 'string' || !candidate.trim()) {
    throw new TypeError('mcpPath must be a non-empty string');
  }
  return candidate.startsWith('/') ? candidate : `/${candidate}`;
}

function concatChunks(chunks, totalBytes) {
  if (chunks.length === 1) {
    return chunks[0];
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function serializeSingleLineJson(payload) {
  return JSON.stringify(payload)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Serialize a JSON-RPC payload as a single NDJSON line terminated with '\n'.
 */
export function encodeStdioMessage(payload) {
  if (payload === undefined) {
    throw new TypeError('encodeStdioMessage payload must be JSON-serializable');
  }
  const json = serializeSingleLineJson(payload);
  if (json === undefined) {
    throw new TypeError('encodeStdioMessage payload must be JSON-serializable');
  }
  return `${json}\n`;
}

/**
 * Create a byte-bounded newline-delimited UTF-8 line framer with lossless chunk splitting.
 */
export function createStdioLineFramer(options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('createStdioLineFramer expects a config object');
  }
  const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  if (!Number.isInteger(maxLineBytes) || maxLineBytes <= 0) {
    throw new RangeError('maxLineBytes must be a positive integer');
  }
  if (typeof options.onLine !== 'function') {
    throw new TypeError('createStdioLineFramer requires an onLine callback');
  }
  const onLine = options.onLine;
  const onError = typeof options.onError === 'function' ? options.onError : null;

  let chunks = [];
  let bufferedBytes = 0;
  let discarding = false;

  function resetBuffer() {
    chunks = [];
    bufferedBytes = 0;
  }

  function emitLineBytes(rawBytes) {
    let end = rawBytes.byteLength;
    if (end > 0 && rawBytes[end - 1] === 0x0d) {
      end -= 1;
    }
    if (end === 0) {
      return;
    }
    const line = textDecoder.decode(rawBytes.subarray(0, end));
    if (!line.trim()) {
      return;
    }
    onLine(line);
  }

  function pushSegment(segment) {
    if (segment.byteLength === 0 || discarding) {
      return;
    }
    if (bufferedBytes + segment.byteLength > maxLineBytes) {
      resetBuffer();
      discarding = true;
      const err = new RangeError(`Stdio line exceeds maxLineBytes (${maxLineBytes})`);
      if (onError) {
        onError(err);
      }
      return;
    }
    chunks.push(new Uint8Array(segment));
    bufferedBytes += segment.byteLength;
  }

  function push(chunk) {
    let bytes;
    if (typeof chunk === 'string') {
      bytes = textEncoder.encode(chunk);
    } else if (chunk instanceof Uint8Array) {
      bytes = chunk;
    } else {
      throw new TypeError('framer.push expects a string or Uint8Array');
    }

    let start = 0;
    while (start < bytes.byteLength) {
      const nlIndex = bytes.indexOf(0x0a, start);
      if (nlIndex === -1) {
        pushSegment(bytes.subarray(start));
        return;
      }

      if (discarding) {
        discarding = false;
        start = nlIndex + 1;
        continue;
      }

      const segment = bytes.subarray(start, nlIndex);
      if (bufferedBytes + segment.byteLength > maxLineBytes) {
        resetBuffer();
        const err = new RangeError(`Stdio line exceeds maxLineBytes (${maxLineBytes})`);
        if (onError) {
          onError(err);
        }
        start = nlIndex + 1;
        continue;
      }

      if (bufferedBytes === 0) {
        emitLineBytes(segment);
      } else {
        chunks.push(segment);
        const total = bufferedBytes + segment.byteLength;
        const merged = concatChunks(chunks, total);
        resetBuffer();
        emitLineBytes(merged);
      }
      start = nlIndex + 1;
    }
  }

  function end() {
    if (discarding) {
      discarding = false;
      resetBuffer();
      return;
    }
    if (bufferedBytes === 0) {
      return;
    }
    const merged = concatChunks(chunks, bufferedBytes);
    resetBuffer();
    emitLineBytes(merged);
  }

  return { push, end };
}

function detachListener(emitter, event, fn) {
  if (typeof emitter.off === 'function') {
    emitter.off(event, fn);
  } else if (typeof emitter.removeListener === 'function') {
    emitter.removeListener(event, fn);
  }
}

/**
 * Create a reusable line-delimited JSON-RPC 2.0 stdio MCP server wrapper.
 */
export function createStdioMcpServer(options) {
  if (!isPlainObject(options)) {
    throw new TypeError('createStdioMcpServer expects a config object');
  }

  const hasServer = options.server !== undefined;
  const hasHandler = options.handler !== undefined;
  const hasHandleMessage = options.handleMessage !== undefined;
  const modeCount = Number(hasServer) + Number(hasHandler) + Number(hasHandleMessage);
  if (modeCount !== 1) {
    throw new TypeError(
      'createStdioMcpServer requires exactly one of: server, handler, or handleMessage',
    );
  }

  const origin = normalizeOrigin(options.origin);
  const mcpPath = normalizeMcpPath(options.mcpPath);
  const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  if (!Number.isInteger(maxLineBytes) || maxLineBytes <= 0) {
    throw new RangeError('maxLineBytes must be a positive integer');
  }
  const allowedProtocolVersions = Array.isArray(options.protocolVersions)
    ? new Set(options.protocolVersions.filter((v) => typeof v === 'string' && v.trim()))
    : null;
  const baseRuntimeCtx = isPlainObject(options.runtimeCtx) ? options.runtimeCtx : {};
  const extraHeaders = isPlainObject(options.headers) ? options.headers : {};

  let workerHandler = null;
  let customHandleMessage = null;

  if (hasServer) {
    workerHandler = createMcpWorkerHandler({
      ...options,
      mcpPath,
      auth: options.auth ?? { mode: 'none' },
      rateLimit: options.rateLimit ?? false,
      maxBodyBytes: options.maxBodyBytes ?? maxLineBytes,
    });
  } else if (hasHandler) {
    if (typeof options.handler !== 'function') {
      throw new TypeError('options.handler must be a function');
    }
    workerHandler = options.handler;
  } else {
    if (typeof options.handleMessage !== 'function') {
      throw new TypeError('options.handleMessage must be a function');
    }
    customHandleMessage = options.handleMessage;
  }

  async function handleLine(rawLine, runtimeCtx = {}) {
    if (typeof rawLine !== 'string') {
      throw new TypeError('handleLine expects a string');
    }
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return null;
    }
    if (textEncoder.encode(trimmed).byteLength > maxLineBytes) {
      return serializeSingleLineJson(
        makeRpcError(null, JSONRPC_INVALID_REQUEST, 'Message exceeds maximum byte length'),
      );
    }

    const mergedCtx = { ...baseRuntimeCtx, ...(isPlainObject(runtimeCtx) ? runtimeCtx : {}) };

    if (customHandleMessage) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return serializeSingleLineJson(makeRpcError(null, JSONRPC_PARSE_ERROR, 'Parse error'));
      }
      const isNotification = isPlainObject(parsed)
        && parsed.jsonrpc === '2.0'
        && typeof parsed.method === 'string'
        && !Object.hasOwn(parsed, 'id');
      try {
        const reply = await customHandleMessage(parsed, mergedCtx);
        if (isNotification || reply === null || reply === undefined) {
          return null;
        }
        return serializeSingleLineJson(reply);
      } catch (err) {
        if (isNotification) {
          return null;
        }
        const hasId = isPlainObject(parsed) && Object.hasOwn(parsed, 'id');
        if (isPlainObject(parsed) && !hasId) {
          return null;
        }
        const rawCode = err && typeof err === 'object' ? err.rpcCode : undefined;
        const code = typeof rawCode === 'number' && Number.isInteger(rawCode)
          ? rawCode
          : JSONRPC_INTERNAL_ERROR;
        const message = err instanceof Error && err.message ? err.message : 'Internal error';
        return serializeSingleLineJson(makeRpcError(hasId ? parsed.id : null, code, message));
      }
    }

    let requestParsed = null;
    try {
      requestParsed = JSON.parse(trimmed);
    } catch {
      requestParsed = null;
    }
    const isSingleObj = isPlainObject(requestParsed);
    const isNotification = isSingleObj
      && requestParsed.jsonrpc === '2.0'
      && typeof requestParsed.method === 'string'
      && !Object.hasOwn(requestParsed, 'id');
    const reqId = isSingleObj && Object.hasOwn(requestParsed, 'id') ? requestParsed.id : null;

    const headers = {
      'content-type': 'application/json',
      ...extraHeaders,
    };
    const request = new Request(`${origin}${mcpPath}`, {
      method: 'POST',
      headers,
      body: trimmed,
    });
    const response = await workerHandler(request, mergedCtx);
    if (response.status === 202 || response.status === 204) {
      return null;
    }
    const text = (await response.text()).trim();
    if (!text) {
      return null;
    }

    let parsedResp;
    try {
      parsedResp = JSON.parse(text);
    } catch {
      if (isNotification) {
        return null;
      }
      return serializeSingleLineJson(
        makeRpcError(reqId, JSONRPC_INTERNAL_ERROR, 'Invalid JSON response from MCP handler'),
      );
    }

    if (Array.isArray(parsedResp)) {
      return serializeSingleLineJson(parsedResp);
    }

    if (!isPlainObject(parsedResp) || parsedResp.jsonrpc !== '2.0') {
      if (isNotification) {
        return null;
      }
      const code = response.status >= 500 ? JSONRPC_INTERNAL_ERROR : JSONRPC_INVALID_REQUEST;
      const errMsg = isPlainObject(parsedResp) && typeof parsedResp.error === 'string' && parsedResp.error
        ? parsedResp.error
        : 'Request failed';
      return serializeSingleLineJson(makeRpcError(reqId, code, errMsg));
    }

    if (
      allowedProtocolVersions
      && isPlainObject(requestParsed)
      && requestParsed.method === 'initialize'
      && isPlainObject(requestParsed.params)
      && typeof requestParsed.params.protocolVersion === 'string'
      && allowedProtocolVersions.has(requestParsed.params.protocolVersion)
      && isPlainObject(parsedResp.result)
      && typeof parsedResp.result.protocolVersion === 'string'
      && parsedResp.result.protocolVersion !== requestParsed.params.protocolVersion
    ) {
      parsedResp.result.protocolVersion = requestParsed.params.protocolVersion;
    }

    return serializeSingleLineJson(parsedResp);
  }

  function attach(streamOptions = {}) {
    if (!isPlainObject(streamOptions)) {
      throw new TypeError('attach expects a config object');
    }
    const proc = globalThis.process;
    const stdin = streamOptions.stdin ?? proc?.stdin;
    const stdout = streamOptions.stdout ?? proc?.stdout;
    if (!stdin || typeof stdin.on !== 'function') {
      throw new TypeError('attach requires a readable stdin stream with .on()');
    }
    if (!stdout || typeof stdout.write !== 'function') {
      throw new TypeError('attach requires a writable stdout stream with .write()');
    }
    const onStreamError = typeof streamOptions.onError === 'function' ? streamOptions.onError : null;

    let queue = Promise.resolve();
    let closed = false;
    let resolveDone;
    const done = new Promise((resolve) => {
      resolveDone = resolve;
    });

    function enqueue(task) {
      queue = queue.then(task, task).catch((err) => {
        if (onStreamError) {
          onStreamError(err);
        }
      });
    }

    const framer = createStdioLineFramer({
      maxLineBytes,
      onLine(line) {
        enqueue(async () => {
          const reply = await handleLine(line);
          if (reply !== null) {
            stdout.write(`${reply}\n`);
          }
        });
      },
      onError(err) {
        enqueue(async () => {
          stdout.write(
            encodeStdioMessage(
              makeRpcError(null, JSONRPC_INVALID_REQUEST, 'Message exceeds maximum byte length'),
            ),
          );
          if (onStreamError) {
            onStreamError(err);
          }
        });
      },
    });

    function onData(chunk) {
      if (closed) return;
      framer.push(chunk);
    }

    function onEnd() {
      if (closed) return;
      framer.end();
      close();
    }

    function onError(err) {
      if (onStreamError) {
        onStreamError(err);
      }
    }

    function close() {
      if (closed) return;
      closed = true;
      detachListener(stdin, 'data', onData);
      detachListener(stdin, 'end', onEnd);
      detachListener(stdin, 'error', onError);
      queue.then(() => resolveDone(), () => resolveDone());
    }

    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.on('error', onError);

    return { close, done };
  }

  return { handleLine, attach };
}

/**
 * Create and immediately attach a stdio JSON-RPC 2.0 MCP server to stdin/stdout.
 */
export function startStdioMcpServer(options) {
  const server = createStdioMcpServer(options);
  const attached = server.attach({
    stdin: options.stdin,
    stdout: options.stdout,
    onError: options.onError,
  });
  return { server, close: attached.close, done: attached.done };
}

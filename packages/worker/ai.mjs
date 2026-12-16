// SPDX-License-Identifier: Apache-2.0
// Guarded Cloudflare Workers AI free-tier client (imports only ../../registry/workers-ai.mjs).

import {
  getWorkersAiModel,
  validateWorkersAiModelId,
  validateWorkersAiRegistry,
  WORKERS_AI_MODELS,
  WORKERS_AI_REGISTRY,
} from '../../registry/workers-ai.mjs';

export {
  getWorkersAiModel,
  validateWorkersAiModelId,
  validateWorkersAiRegistry,
  WORKERS_AI_MODELS,
  WORKERS_AI_REGISTRY,
};

export const DEFAULT_WORKERS_AI_MAX_INPUT_CHARS = 16_000;
export const DEFAULT_WORKERS_AI_MAX_TOKENS = 1024;
export const HARD_MAX_WORKERS_AI_TOKENS = 4096;
export const DEFAULT_WORKERS_AI_TIMEOUT_MS = 15_000;
export const DEFAULT_WORKERS_AI_AUDIO_BYTES = 10 * 1024 * 1024;
export const WORKERS_AI_RETRY_AT_UTC = `${WORKERS_AI_REGISTRY.freeTier.resetUtc}Z`;
export const MIN_WORKERS_AI_IMAGE_DIM = 256;
export const MAX_WORKERS_AI_IMAGE_DIM = 1920;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_TASKS = new Set(['text', 'multimodal', 'embedding', 'image', 'speech']);
const QUOTA_CODE_RE = /\b(?:429|3036|4006)\b/;
const QUOTA_PHRASE_RE = /10,?000\s+neurons|daily\s+free\s+allocation|rate[\s_-]?limit|quota\s+exceeded/i;
const MAX_EMBED_BATCH = 100;
const BASE64_STRICT_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const REASONING_BLOCK_TYPES = new Set(['reasoning', 'reasoning_text']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasUnsafeKeys(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (UNSAFE_KEYS.has(key)) {
        return true;
      }
    }
    for (let i = 0; i < value.length; i += 1) {
      if (hasUnsafeKeys(value[i], seen)) {
        return true;
      }
    }
    return false;
  }

  if (!isPlainObject(value)) {
    return true;
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (UNSAFE_KEYS.has(key)) {
      return true;
    }
    if (hasUnsafeKeys(value[key], seen)) {
      return true;
    }
  }
  return false;
}

function assertCleanPlainContainer(value, label, skipKeys = null) {
  if (!isPlainObject(value)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (UNSAFE_KEYS.has(key)) {
      throw new TypeError(`${label} contains unsafe property key: ${key}`);
    }
    if (skipKeys && skipKeys.has(key)) {
      continue;
    }
    if (hasUnsafeKeys(value[key])) {
      throw new TypeError(`${label}.${key} contains unsafe keys or unsupported prototype`);
    }
  }
}

function hasDisallowedControlChars(text, allowNewlinesAndTabs = false) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowNewlinesAndTabs && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function requireIntInRange(value, label, min, max) {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new TypeError(`${label} must be an integer`);
  }
  if (value < min || value > max) {
    throw new RangeError(`${label} must be between ${min} and ${max}`);
  }
  return value;
}

function requirePositiveInt(value, label, max = Number.MAX_SAFE_INTEGER) {
  return requireIntInRange(value, label, 1, max);
}

function validateSignal(signal) {
  if (signal === undefined) {
    return undefined;
  }
  if (!signal || typeof signal !== 'object' || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function') {
    throw new TypeError('signal must be an AbortSignal');
  }
  return signal;
}

function cleanErrorMessage(err) {
  let raw = '';
  if (typeof err === 'string') {
    raw = err;
  } else if (err && typeof err === 'object' && typeof err.message === 'string') {
    raw = err.message;
  }
  if (!raw) {
    return 'Workers AI request failed';
  }
  let sanitized = '';
  for (let i = 0; i < raw.length && sanitized.length < 240; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      sanitized += ' ';
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = raw.charCodeAt(i + 1);
      if (!Number.isNaN(next) && next >= 0xdc00 && next <= 0xdfff) {
        sanitized += raw[i] + raw[i + 1];
        i += 1;
      }
    } else if (code < 0xdc00 || code > 0xdfff) {
      sanitized += raw[i];
    }
  }
  const compact = sanitized.trim().replace(/\s+/g, ' ');
  return compact || 'Workers AI request failed';
}

function matchesQuotaValue(value) {
  if (typeof value === 'number') {
    return value === 429 || value === 3036 || value === 4006;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return false;
    }
    return QUOTA_CODE_RE.test(trimmed) || QUOTA_PHRASE_RE.test(trimmed);
  }
  return false;
}

/** Recursively inspects an error or upstream envelope for Cloudflare Workers AI daily quota exhaustion. */
export function isWorkersAiQuotaError(err, seen = new WeakSet(), depth = 0) {
  if (err === null || err === undefined || depth > 8) {
    return false;
  }
  if (typeof err === 'number' || typeof err === 'string') {
    return matchesQuotaValue(err);
  }
  if (typeof err !== 'object') {
    return false;
  }
  if (seen.has(err)) {
    return false;
  }
  seen.add(err);

  if (Array.isArray(err)) {
    return err.some((item) => isWorkersAiQuotaError(item, seen, depth + 1));
  }

  if (
    matchesQuotaValue(err.status) ||
    matchesQuotaValue(err.statusCode) ||
    matchesQuotaValue(err.code) ||
    matchesQuotaValue(err.message) ||
    matchesQuotaValue(err.error)
  ) {
    return true;
  }

  if (err.cause !== undefined && isWorkersAiQuotaError(err.cause, seen, depth + 1)) {
    return true;
  }
  if (Array.isArray(err.errors) && isWorkersAiQuotaError(err.errors, seen, depth + 1)) {
    return true;
  }
  if (err.response !== undefined && isWorkersAiQuotaError(err.response, seen, depth + 1)) {
    return true;
  }
  if (err.data !== undefined && isWorkersAiQuotaError(err.data, seen, depth + 1)) {
    return true;
  }
  return false;
}

function stripJsonMarkdownFence(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('```') || !trimmed.endsWith('```')) {
    return trimmed;
  }
  const firstNewline = trimmed.indexOf('\n');
  if (firstNewline === -1) {
    return trimmed;
  }
  const header = trimmed.slice(3, firstNewline).trim().toLowerCase();
  if (header && header !== 'json' && header !== 'jsonc') {
    return trimmed;
  }
  const closingIndex = trimmed.lastIndexOf('```');
  if (closingIndex <= firstNewline) {
    return trimmed;
  }
  return trimmed.slice(firstNewline + 1, closingIndex).trim();
}

function extractTextFromOutputArray(output) {
  const parts = [];
  for (const item of output) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const itemType = typeof item.type === 'string' ? item.type.trim().toLowerCase() : '';
    if (REASONING_BLOCK_TYPES.has(itemType)) {
      continue;
    }
    if (typeof item.text === 'string' && item.text) {
      parts.push(item.text);
      continue;
    }
    if (Array.isArray(item.content)) {
      for (const block of item.content) {
        if (!block || typeof block !== 'object') {
          continue;
        }
        const blockType = typeof block.type === 'string' ? block.type.trim().toLowerCase() : '';
        if (REASONING_BLOCK_TYPES.has(blockType)) {
          continue;
        }
        if (typeof block.text === 'string' && block.text) {
          parts.push(block.text);
        }
      }
    }
  }
  return parts.length > 0 ? parts.join('') : null;
}

function extractTextResponse(raw) {
  if (typeof raw === 'string') {
    return raw;
  }
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  if (typeof raw.response === 'string') {
    return raw.response;
  }
  if (typeof raw.output_text === 'string') {
    return raw.output_text;
  }
  if (Array.isArray(raw.choices) && raw.choices.length > 0) {
    const first = raw.choices[0];
    if (first && typeof first === 'object') {
      if (first.message && typeof first.message === 'object' && typeof first.message.content === 'string') {
        return first.message.content;
      }
      if (typeof first.text === 'string') {
        return first.text;
      }
    }
  }
  if (Array.isArray(raw.output)) {
    const joined = extractTextFromOutputArray(raw.output);
    if (joined !== null) {
      return joined;
    }
  }
  if (raw.result && typeof raw.result === 'object' && typeof raw.result.response === 'string') {
    return raw.result.response;
  }
  return null;
}

function validatePromptText(value, label, maxChars) {
  if (typeof value !== 'string') {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  if (!value.trim() || hasDisallowedControlChars(value, true)) {
    throw new TypeError(`${label} must be a non-empty string without disallowed control characters or lone surrogates`);
  }
  if (value.length > maxChars) {
    throw new RangeError(`${label} exceeds maxInputChars (${maxChars})`);
  }
  return value;
}

function validateOptionalSystem(system, maxChars, usedChars) {
  if (system === undefined) {
    return undefined;
  }
  if (typeof system !== 'string') {
    throw new TypeError('system must be a string');
  }
  if (hasDisallowedControlChars(system, true)) {
    throw new TypeError('system contains disallowed control characters or lone surrogates');
  }
  if (system.length + usedChars > maxChars) {
    throw new RangeError(`Combined prompt and system length exceeds maxInputChars (${maxChars})`);
  }
  return system.trim() ? system : undefined;
}

function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') {
    return bytes.toBase64();
  }
  if (typeof globalThis.Buffer?.from === 'function') {
    return globalThis.Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function validateAudioInput(audio, maxAudioBytes) {
  if (typeof audio === 'string') {
    let start = 0;
    let end = audio.length;
    while (start < end && audio.charCodeAt(start) <= 0x20) {
      const code = audio.charCodeAt(start);
      if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
        throw new TypeError('audio string must be valid base64 without control characters or lone surrogates');
      }
      start += 1;
    }
    while (end > start && audio.charCodeAt(end - 1) <= 0x20) {
      const code = audio.charCodeAt(end - 1);
      if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
        throw new TypeError('audio string must be valid base64 without control characters or lone surrogates');
      }
      end -= 1;
    }

    if (audio.slice(start, start + 5).toLowerCase() === 'data:') {
      const metaWindow = audio.slice(start, Math.min(end, start + 2048));
      const relCommaIdx = metaWindow.indexOf(',');
      if (relCommaIdx === -1) {
        throw new TypeError('audio data URL must include valid metadata ending with ;base64,');
      }
      const meta = metaWindow.slice(0, relCommaIdx);
      if (!meta.toLowerCase().endsWith(';base64') || hasDisallowedControlChars(meta, false)) {
        throw new TypeError('audio data URL must use ;base64, encoding');
      }
      start += relCommaIdx + 1;
    }

    const cleanLen = end - start;
    if (cleanLen === 0) {
      throw new TypeError('audio string must be a valid non-empty base64 string');
    }
    const maxBase64Chars = Math.ceil(maxAudioBytes / 3) * 4;
    if (cleanLen > maxBase64Chars) {
      throw new RangeError(`audio payload exceeds limit (${maxAudioBytes} bytes)`);
    }

    const clean = audio.slice(start, end);
    if (clean.length % 4 !== 0 || !BASE64_STRICT_RE.test(clean)) {
      throw new TypeError('audio string must be a valid non-empty base64 string');
    }
    const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    const decodedBytes = Math.floor((clean.length * 3) / 4) - padding;
    if (decodedBytes <= 0) {
      throw new TypeError('audio base64 payload must decode to at least 1 byte');
    }
    if (decodedBytes > maxAudioBytes) {
      throw new RangeError(`audio payload exceeds limit (${maxAudioBytes} bytes)`);
    }
    return clean;
  }
  if (audio instanceof Uint8Array) {
    if (audio.byteLength === 0) {
      throw new TypeError('audio Uint8Array must be non-empty');
    }
    if (audio.byteLength > maxAudioBytes) {
      throw new RangeError(`audio payload exceeds limit (${maxAudioBytes} bytes)`);
    }
    return bytesToBase64(audio);
  }
  if (audio instanceof ArrayBuffer) {
    if (audio.byteLength === 0) {
      throw new TypeError('audio ArrayBuffer must be non-empty');
    }
    if (audio.byteLength > maxAudioBytes) {
      throw new RangeError(`audio payload exceeds limit (${maxAudioBytes} bytes)`);
    }
    return bytesToBase64(new Uint8Array(audio));
  }
  if (Array.isArray(audio)) {
    for (const key of Object.getOwnPropertyNames(audio)) {
      if (UNSAFE_KEYS.has(key)) {
        throw new TypeError(`audio contains unsafe property key: ${key}`);
      }
    }
    if (audio.length === 0) {
      throw new TypeError('audio byte array must be non-empty');
    }
    if (audio.length > maxAudioBytes) {
      throw new RangeError(`audio payload exceeds limit (${maxAudioBytes} bytes)`);
    }
    const bytes = new Uint8Array(audio.length);
    for (let i = 0; i < audio.length; i += 1) {
      const byte = audio[i];
      if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) {
        throw new TypeError(`audio[${i}] must be an integer byte (0..255)`);
      }
      bytes[i] = byte;
    }
    return bytesToBase64(bytes);
  }
  throw new TypeError('audio must be a non-empty base64 string, Uint8Array, ArrayBuffer, or byte array');
}

function extractEmbeddingVectors(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.data) || raw.data.length === 0) {
    return null;
  }
  const vectors = [];
  for (const entry of raw.data) {
    const candidate = Array.isArray(entry)
      ? entry
      : entry && typeof entry === 'object'
        ? entry.embedding
        : null;
    if (!Array.isArray(candidate) || candidate.length === 0) {
      return null;
    }
    for (let i = 0; i < candidate.length; i += 1) {
      if (typeof candidate[i] !== 'number' || !Number.isFinite(candidate[i])) {
        return null;
      }
    }
    vectors.push(candidate);
  }
  return vectors;
}

function extractTranscriptWords(raw) {
  if (Array.isArray(raw?.words) && raw.words.length > 0) {
    return raw.words;
  }
  if (Array.isArray(raw?.segments)) {
    const words = [];
    for (const segment of raw.segments) {
      if (segment && typeof segment === 'object' && Array.isArray(segment.words)) {
        words.push(...segment.words);
      }
    }
    if (words.length > 0) {
      return words;
    }
  }
  return null;
}

/** Creates a guarded, zero-retry Cloudflare Workers AI client over `env.AI`. */
export function createWorkersAiClient(envAi, options = {}) {
  if (options !== undefined) {
    assertCleanPlainContainer(options, 'options');
  }

  const maxInputChars = options.maxInputChars === undefined
    ? DEFAULT_WORKERS_AI_MAX_INPUT_CHARS
    : requirePositiveInt(options.maxInputChars, 'options.maxInputChars');
  const defaultMaxTokens = options.maxTokens === undefined
    ? DEFAULT_WORKERS_AI_MAX_TOKENS
    : requirePositiveInt(options.maxTokens, 'options.maxTokens', HARD_MAX_WORKERS_AI_TOKENS);
  const timeoutMs = options.timeoutMs === undefined
    ? DEFAULT_WORKERS_AI_TIMEOUT_MS
    : requirePositiveInt(options.timeoutMs, 'options.timeoutMs');
  const maxAudioBytes = options.maxAudioBytes === undefined
    ? DEFAULT_WORKERS_AI_AUDIO_BYTES
    : requirePositiveInt(options.maxAudioBytes, 'options.maxAudioBytes');

  const defaultModelIds = { ...WORKERS_AI_REGISTRY.defaultModelIds };
  if (options.defaultModels !== undefined) {
    assertCleanPlainContainer(options.defaultModels, 'options.defaultModels');
    for (const [task, modelId] of Object.entries(options.defaultModels)) {
      if (!VALID_TASKS.has(task)) {
        throw new TypeError(`options.defaultModels has invalid task: ${task}`);
      }
      const entry = validateWorkersAiModelId(modelId);
      if (entry.task !== task && !(task === 'text' && entry.task === 'multimodal')) {
        throw new TypeError(`options.defaultModels.${task} model ${entry.id} has mismatched task: ${entry.task}`);
      }
      defaultModelIds[task] = entry.id;
    }
  }

  function resolveModel(modelId, allowedTasks, defaultTask) {
    const candidate = modelId === undefined ? defaultModelIds[defaultTask] : modelId;
    const entry = validateWorkersAiModelId(candidate);
    if (!allowedTasks.includes(entry.task)) {
      throw new TypeError(
        `Workers AI model ${entry.id} has task "${entry.task}", expected ${allowedTasks.join(' or ')}`,
      );
    }
    return entry;
  }

  async function invokeModel(modelEntry, payload, callerSignal) {
    if (!envAi || typeof envAi.run !== 'function') {
      return {
        ok: false,
        fallback: true,
        rateLimited: false,
        reason: 'binding_unavailable',
        model: modelEntry.id,
      };
    }

    if (callerSignal && callerSignal.aborted) {
      return {
        ok: false,
        fallback: true,
        rateLimited: false,
        reason: 'aborted',
        model: modelEntry.id,
        error: cleanErrorMessage(callerSignal.reason || 'Workers AI request aborted'),
      };
    }

    const controller = new AbortController();
    let timeoutId;
    let timedOut = false;
    let callerAborted = false;
    let onCallerAbort;

    if (callerSignal) {
      onCallerAbort = () => {
        callerAborted = true;
        controller.abort(callerSignal.reason);
      };
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    try {
      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          const timeoutErr = new Error(`Workers AI request timed out after ${timeoutMs}ms`);
          timeoutErr.name = 'TimeoutError';
          timeoutErr.code = 'ETIMEDOUT';
          controller.abort(timeoutErr);
          reject(timeoutErr);
        }, timeoutMs);
      });

      const abortPromise = new Promise((_, reject) => {
        if (controller.signal.aborted) {
          reject(controller.signal.reason || new Error('Workers AI request aborted'));
          return;
        }
        controller.signal.addEventListener(
          'abort',
          () => reject(controller.signal.reason || new Error('Workers AI request aborted')),
          { once: true },
        );
      });

      // Prevent unhandled rejection warnings if timeout/abort settles the race first.
      timeoutPromise.catch(() => {});
      abortPromise.catch(() => {});

      const runPromise = Promise.resolve().then(() =>
        envAi.run(modelEntry.id, payload, { signal: controller.signal }),
      );
      runPromise.catch(() => {});

      const raw = await Promise.race([runPromise, timeoutPromise, abortPromise]);
      return { ok: true, raw };
    } catch (err) {
      if (isWorkersAiQuotaError(err)) {
        return {
          ok: false,
          fallback: true,
          rateLimited: true,
          reason: 'daily_neuron_limit',
          retryAtUtc: WORKERS_AI_RETRY_AT_UTC,
          model: modelEntry.id,
        };
      }
      if (timedOut) {
        return {
          ok: false,
          fallback: true,
          rateLimited: false,
          reason: 'timeout',
          model: modelEntry.id,
          error: cleanErrorMessage(err),
        };
      }
      if (callerAborted) {
        return {
          ok: false,
          fallback: true,
          rateLimited: false,
          reason: 'aborted',
          model: modelEntry.id,
          error: cleanErrorMessage(err),
        };
      }
      return {
        ok: false,
        fallback: true,
        rateLimited: false,
        reason: 'upstream_error',
        model: modelEntry.id,
        error: cleanErrorMessage(err),
      };
    } finally {
      clearTimeout(timeoutId);
      if (callerSignal && onCallerAbort) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  function prepareTextRequest(params, label) {
    assertCleanPlainContainer(params, label, new Set(['signal']));
    const signal = validateSignal(params.signal);
    const modelEntry = resolveModel(params.model, ['text', 'multimodal'], 'text');
    const prompt = validatePromptText(params.prompt, `${label}.prompt`, maxInputChars);
    const system = validateOptionalSystem(params.system, maxInputChars, prompt.length);
    const maxTokens = params.maxTokens === undefined
      ? defaultMaxTokens
      : requirePositiveInt(params.maxTokens, `${label}.maxTokens`, HARD_MAX_WORKERS_AI_TOKENS);

    const messages = [];
    if (system !== undefined) {
      messages.push({ role: 'system', content: system });
    }
    messages.push({ role: 'user', content: prompt });
    return { modelEntry, messages, maxTokens, signal };
  }

  return Object.freeze({
    async runText(params) {
      const { modelEntry, messages, maxTokens, signal } = prepareTextRequest(params, 'runText');
      const outcome = await invokeModel(
        modelEntry,
        { messages, max_tokens: maxTokens },
        signal,
      );
      if (!outcome.ok) {
        return outcome;
      }
      const text = extractTextResponse(outcome.raw);
      if (text === null) {
        return {
          ok: false,
          fallback: true,
          rateLimited: false,
          reason: 'upstream_error',
          model: modelEntry.id,
          error: 'Empty or unrecognized text response from Workers AI',
        };
      }
      return {
        ok: true,
        fallback: false,
        rateLimited: false,
        model: modelEntry.id,
        text,
      };
    },

    async runJson(params) {
      const { modelEntry, messages, maxTokens, signal } = prepareTextRequest(params, 'runJson');
      if (params.schemaName !== undefined) {
        if (typeof params.schemaName !== 'string' || !params.schemaName.trim() || hasDisallowedControlChars(params.schemaName, false)) {
          throw new TypeError('runJson.schemaName must be a non-empty string without control characters');
        }
        const schemaHint = `Respond with valid JSON matching schema "${params.schemaName.trim()}".`;
        if (messages[0]?.role === 'system') {
          messages[0] = { role: 'system', content: `${messages[0].content}\n${schemaHint}` };
        } else {
          messages.unshift({ role: 'system', content: schemaHint });
        }
        const totalChars = messages.reduce((sum, message) => sum + message.content.length, 0);
        if (totalChars > maxInputChars) {
          throw new RangeError(`Combined prompt, system, and schemaName length exceeds maxInputChars (${maxInputChars})`);
        }
      }
      const outcome = await invokeModel(
        modelEntry,
        {
          messages,
          max_tokens: maxTokens,
          response_format: { type: 'json_object' },
        },
        signal,
      );
      if (!outcome.ok) {
        return outcome;
      }

      const raw = outcome.raw;
      if (raw && typeof raw === 'object' && (isPlainObject(raw.response) || Array.isArray(raw.response))) {
        if (hasUnsafeKeys(raw.response)) {
          return {
            ok: false,
            fallback: true,
            rateLimited: false,
            reason: 'invalid_json',
            model: modelEntry.id,
            error: 'Model JSON output contained unsafe keys',
          };
        }
        return {
          ok: true,
          fallback: false,
          rateLimited: false,
          model: modelEntry.id,
          data: raw.response,
          text: JSON.stringify(raw.response),
        };
      }

      const rawText = extractTextResponse(raw);
      if (rawText === null) {
        return {
          ok: false,
          fallback: true,
          rateLimited: false,
          reason: 'invalid_json',
          model: modelEntry.id,
          error: 'Empty or unrecognized JSON response from Workers AI',
        };
      }

      const cleaned = stripJsonMarkdownFence(rawText);
      let parsed;
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        return {
          ok: false,
          fallback: true,
          rateLimited: false,
          reason: 'invalid_json',
          model: modelEntry.id,
          error: 'Model output was not valid JSON',
        };
      }

      if (hasUnsafeKeys(parsed)) {
        return {
          ok: false,
          fallback: true,
          rateLimited: false,
          reason: 'invalid_json',
          model: modelEntry.id,
          error: 'Model JSON output contained unsafe keys',
        };
      }

      return {
        ok: true,
        fallback: false,
        rateLimited: false,
        model: modelEntry.id,
        data: parsed,
        text: cleaned,
      };
    },

    async embed(params) {
      assertCleanPlainContainer(params, 'embed', new Set(['signal']));
      const signal = validateSignal(params.signal);
      const modelEntry = resolveModel(params.model, ['embedding'], 'embedding');

      let normalizedText;
      if (typeof params.text === 'string') {
        normalizedText = validatePromptText(params.text, 'embed.text', maxInputChars);
      } else if (Array.isArray(params.text)) {
        if (params.text.length === 0 || params.text.length > MAX_EMBED_BATCH) {
          throw new RangeError(`embed.text array length must be between 1 and ${MAX_EMBED_BATCH}`);
        }
        let totalChars = 0;
        normalizedText = params.text.map((entry, idx) => {
          const item = validatePromptText(entry, `embed.text[${idx}]`, maxInputChars);
          totalChars += item.length;
          return item;
        });
        if (totalChars > maxInputChars) {
          throw new RangeError(`embed.text total characters exceed maxInputChars (${maxInputChars})`);
        }
      } else {
        throw new TypeError('embed.text must be a non-empty string or array of strings');
      }

      const outcome = await invokeModel(modelEntry, { input: normalizedText }, signal);
      if (!outcome.ok) {
        return outcome;
      }

      const vectors = extractEmbeddingVectors(outcome.raw);
      if (!vectors) {
        return {
          ok: false,
          fallback: true,
          rateLimited: false,
          reason: 'upstream_error',
          model: modelEntry.id,
          error: 'Invalid embedding response from Workers AI',
        };
      }
      return {
        ok: true,
        fallback: false,
        rateLimited: false,
        model: modelEntry.id,
        embeddings: vectors,
        shape: Array.isArray(outcome.raw.shape) ? outcome.raw.shape : [vectors.length, vectors[0].length],
      };
    },

    async generateImage(params) {
      assertCleanPlainContainer(params, 'generateImage', new Set(['signal']));
      const signal = validateSignal(params.signal);
      const modelEntry = resolveModel(params.model, ['image'], 'image');
      const prompt = validatePromptText(params.prompt, 'generateImage.prompt', maxInputChars);

      const steps = params.steps !== undefined
        ? requireIntInRange(params.steps, 'generateImage.steps', 1, 50)
        : undefined;
      const width = params.width !== undefined
        ? requireIntInRange(params.width, 'generateImage.width', MIN_WORKERS_AI_IMAGE_DIM, MAX_WORKERS_AI_IMAGE_DIM)
        : undefined;
      const height = params.height !== undefined
        ? requireIntInRange(params.height, 'generateImage.height', MIN_WORKERS_AI_IMAGE_DIM, MAX_WORKERS_AI_IMAGE_DIM)
        : undefined;

      const form = new FormData();
      form.set('prompt', prompt);
      if (width !== undefined) {
        form.set('width', String(width));
      }
      if (height !== undefined) {
        form.set('height', String(height));
      }
      if (steps !== undefined && modelEntry.id !== '@cf/black-forest-labs/flux-2-klein-4b') {
        form.set('steps', String(steps));
      }
      const formRes = new Response(form);
      const contentType = formRes.headers.get('content-type');
      const payload = {
        multipart: {
          body: formRes.body,
          contentType,
        },
      };

      const outcome = await invokeModel(modelEntry, payload, signal);
      if (!outcome.ok) {
        return outcome;
      }

      const raw = outcome.raw;
      if (raw instanceof Uint8Array) {
        return {
          ok: true,
          fallback: false,
          rateLimited: false,
          model: modelEntry.id,
          image: raw,
          format: 'bytes',
        };
      }
      if (raw instanceof ArrayBuffer) {
        return {
          ok: true,
          fallback: false,
          rateLimited: false,
          model: modelEntry.id,
          image: new Uint8Array(raw),
          format: 'bytes',
        };
      }
      if (typeof ReadableStream !== 'undefined' && raw instanceof ReadableStream) {
        return {
          ok: true,
          fallback: false,
          rateLimited: false,
          model: modelEntry.id,
          image: raw,
          format: 'stream',
        };
      }
      const b64Image = typeof raw?.image === 'string'
        ? raw.image
        : typeof raw?.result?.image === 'string'
          ? raw.result.image
          : null;
      if (b64Image) {
        return {
          ok: true,
          fallback: false,
          rateLimited: false,
          model: modelEntry.id,
          image: b64Image,
          format: 'base64',
        };
      }

      return {
        ok: false,
        fallback: true,
        rateLimited: false,
        reason: 'upstream_error',
        model: modelEntry.id,
        error: 'Invalid image response from Workers AI',
      };
    },

    async transcribe(params) {
      assertCleanPlainContainer(params, 'transcribe', new Set(['signal', 'audio']));
      const signal = validateSignal(params.signal);
      const modelEntry = resolveModel(params.model, ['speech'], 'speech');
      const audio = validateAudioInput(params.audio, maxAudioBytes);

      const outcome = await invokeModel(modelEntry, { audio }, signal);
      if (!outcome.ok) {
        return outcome;
      }

      const raw = outcome.raw;
      const text = typeof raw === 'string'
        ? raw
        : typeof raw?.text === 'string'
          ? raw.text
          : typeof raw?.result?.text === 'string'
            ? raw.result.text
            : null;
      if (text === null) {
        return {
          ok: false,
          fallback: true,
          rateLimited: false,
          reason: 'upstream_error',
          model: modelEntry.id,
          error: 'Invalid transcription response from Workers AI',
        };
      }

      return {
        ok: true,
        fallback: false,
        rateLimited: false,
        model: modelEntry.id,
        text,
        words: extractTranscriptWords(raw),
        vtt: typeof raw?.vtt === 'string' ? raw.vtt : null,
      };
    },

    listModels(task) {
      if (task === undefined) {
        return WORKERS_AI_MODELS;
      }
      if (typeof task !== 'string' || !VALID_TASKS.has(task)) {
        throw new TypeError(`Invalid Workers AI task filter: ${task}`);
      }
      return WORKERS_AI_MODELS.filter((model) => model.task === task);
    },
  });
}

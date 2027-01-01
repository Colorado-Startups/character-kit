// SPDX-License-Identifier: Apache-2.0
// Pure Web Standards click-to-load 3D stage adapter with Canvas 2D / reduced-motion fallback.

import { createStageController, inspectGlbSummary } from './stage.mjs';

export const RECOMMENDED_GLB_MAX_BYTES = 3.5 * 1024 * 1024;

const VALID_ANIMATIONS = new Set(['idle', 'greeting', 'dance', 'battle', 'questComplete', 'shieldHit', 'victory']);
const VALID_THEMES = new Set(['light', 'dark']);
const UNSAFE_URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertSafeSameOriginPath(rawUrl, label = 'glbUrl') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new TypeError(`${label} must be a non-empty relative path`);
  }
  const value = rawUrl.trim();
  if (/[\u0000-\u001f\u007f\\]/.test(value)) {
    throw new TypeError(`${label} contains unsafe characters`);
  }
  if (value.startsWith('//') || UNSAFE_URL_SCHEME_RE.test(value)) {
    throw new TypeError(`${label} must be a same-origin relative URL`);
  }
  const pathPart = value.split(/[?#]/, 1)[0];
  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    throw new TypeError(`${label} contains malformed percent-encoding`);
  }
  if (decoded.includes('\\')) {
    throw new TypeError(`${label} must not contain backslashes`);
  }
  const segments = decoded.split('/');
  if (segments.some((seg) => seg === '..')) {
    throw new TypeError(`${label} must not contain ".." path traversal`);
  }
  return value;
}

function resolveReducedMotion(option) {
  if (typeof option === 'function') {
    try {
      return Boolean(option());
    } catch {
      return false;
    }
  }
  if (typeof option === 'boolean') {
    return option;
  }
  if (typeof globalThis.matchMedia === 'function') {
    try {
      return Boolean(globalThis.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  }
  return false;
}

async function normalizeGlbBytes(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (raw && typeof raw.arrayBuffer === 'function') {
    if ('ok' in raw && raw.ok === false) {
      throw new Error(`GLB fetch returned HTTP ${raw.status ?? 'error'}`);
    }
    const buf = await raw.arrayBuffer();
    return new Uint8Array(buf);
  }
  throw new TypeError('GLB loader must return Uint8Array, ArrayBuffer, TypedArray, or Response');
}

function defaultRenderFallback2d(canvas, payload) {
  if (!canvas || typeof canvas.getContext !== 'function') return false;
  try {
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return false;
    if (typeof ctx2d.clearRect === 'function' && Number.isFinite(canvas.width) && Number.isFinite(canvas.height)) {
      ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    }
    if ('fillStyle' in ctx2d) {
      ctx2d.fillStyle = payload.theme === 'light' ? '#f8fafc' : '#0f172a';
      if (typeof ctx2d.fillRect === 'function' && Number.isFinite(canvas.width) && Number.isFinite(canvas.height)) {
        ctx2d.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a click-to-load 3D stage adapter with strict GLB budget validation,
 * WebGL/WebGPU fallback to Canvas 2D, and reduced-motion awareness.
 * Zero 3D assets or renderer initializers run until load() is explicitly invoked.
 */
export function createStageViewerAdapter(options = {}) {
  if (options !== undefined && !isPlainObject(options)) {
    throw new TypeError('createStageViewerAdapter expects an options object');
  }

  const stage = options.stage ?? options.controller ?? createStageController(options.initialStage);
  if (!stage || typeof stage.snapshot !== 'function' || typeof stage.attachGlbReport !== 'function') {
    throw new TypeError('stage must be a StageController instance');
  }

  if (options.fetchGlb !== undefined && options.fetchGlb !== null && typeof options.fetchGlb !== 'function') {
    throw new TypeError('fetchGlb must be a function');
  }
  if (options.loadRenderer !== undefined && options.loadRenderer !== null && typeof options.loadRenderer !== 'function') {
    throw new TypeError('loadRenderer must be a function');
  }
  if (options.onStateChange !== undefined && typeof options.onStateChange !== 'function') {
    throw new TypeError('onStateChange must be a function');
  }

  const safeGlbUrl = options.glbUrl !== undefined && options.glbUrl !== null
    ? assertSafeSameOriginPath(options.glbUrl, 'glbUrl')
    : null;

  const initialTheme = options.theme ?? 'dark';
  if (!VALID_THEMES.has(initialTheme)) {
    throw new TypeError(`Invalid theme: ${String(initialTheme)}`);
  }

  const initialAnimation = options.animation ?? 'idle';
  if (!VALID_ANIMATIONS.has(initialAnimation)) {
    throw new TypeError(`Invalid animation: ${String(initialAnimation)}`);
  }

  let state = 'idle';
  let renderMode = 'none';
  let theme = initialTheme;
  let animation = initialAnimation;
  let fallbackReason = null;
  let warnings = [];
  let glbReport = null;
  let renderer = null;
  let disposed = false;
  let inFlightLoad = null;

  const emitChange = () => {
    if (typeof options.onStateChange === 'function') {
      try {
        options.onStateChange(snapshot());
      } catch {
        // Keep stage viewer state transitions resilient to listener errors.
      }
    }
  };

  const renderFallbackSurface = () => {
    if (typeof options.onFallbackRender === 'function') {
      try {
        options.onFallbackRender(snapshot());
      } catch {
        // Ignore user fallback hook errors.
      }
      return;
    }
    defaultRenderFallback2d(options.canvas, { theme, animation, reason: fallbackReason });
  };

  const disposeRenderer = async (target) => {
    if (!target || typeof target.dispose !== 'function') return;
    try {
      await Promise.resolve(target.dispose());
    } catch {
      // Ensure renderer disposal errors never break adapter cleanup or fallback transitions.
    }
  };

  const enterFallback = (reason) => {
    state = 'fallback';
    renderMode = 'canvas2d';
    fallbackReason = String(reason || '3D stage unavailable');
    renderer = null;
    renderFallbackSurface();
    emitChange();
    return snapshot();
  };

  const snapshot = () => ({
    state,
    renderMode,
    theme,
    animation,
    prefersReducedMotion: resolveReducedMotion(options.prefersReducedMotion),
    fallbackReason,
    warnings: [...warnings],
    glbReport: glbReport ? { ...glbReport, errors: [...glbReport.errors], limits: { ...glbReport.limits } } : null,
    stage: stage.snapshot(),
    disposed,
  });

  const performLoad = async () => {
    if (disposed) {
      return snapshot();
    }

    const previousRenderer = renderer;
    renderer = null;
    if (previousRenderer) {
      await disposeRenderer(previousRenderer);
      if (disposed) return snapshot();
    }

    if (resolveReducedMotion(options.prefersReducedMotion)) {
      return enterFallback('prefers-reduced-motion');
    }

    state = 'loading';
    fallbackReason = null;
    warnings = [];
    emitChange();

    let bytes;
    try {
      let rawGlb;
      if (typeof options.fetchGlb === 'function') {
        rawGlb = await options.fetchGlb({ glbUrl: safeGlbUrl, stage });
      } else if (options.glbBytes !== undefined) {
        rawGlb = options.glbBytes;
      } else if (safeGlbUrl) {
        const fetchFn = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch;
        if (typeof fetchFn !== 'function') {
          return enterFallback('fetch is unavailable in this environment');
        }
        rawGlb = await fetchFn(safeGlbUrl);
      } else {
        return enterFallback('No GLB source configured');
      }

      if (disposed) return snapshot();
      bytes = await normalizeGlbBytes(rawGlb);
    } catch (err) {
      if (disposed) return snapshot();
      return enterFallback(err instanceof Error ? err.message : String(err));
    }

    let summary;
    try {
      summary = inspectGlbSummary(bytes, options.glbLimits);
    } catch (err) {
      if (disposed) return snapshot();
      return enterFallback(err instanceof Error ? err.message : String(err));
    }

    glbReport = summary;
    stage.attachGlbReport(summary);

    if (summary.bytes > RECOMMENDED_GLB_MAX_BYTES) {
      warnings.push(
        `GLB size (${summary.bytes} bytes) exceeds 3.5 MiB recommended target (${RECOMMENDED_GLB_MAX_BYTES} bytes)`,
      );
    }

    if (!summary.ok) {
      return enterFallback(`GLB validation failed: ${summary.errors.join('; ')}`);
    }

    if (typeof options.loadRenderer !== 'function') {
      return enterFallback('WebGL/WebGPU renderer loader is unavailable');
    }

    let handle = null;
    try {
      handle = await options.loadRenderer({
        bytes,
        summary,
        stage,
        theme,
        animation,
        canvas: options.canvas ?? null,
      });

      if (disposed) {
        await disposeRenderer(handle);
        return snapshot();
      }

      if (!handle || typeof handle !== 'object' || handle.ok === false) {
        await disposeRenderer(handle);
        return enterFallback(handle?.error || 'WebGL/WebGPU renderer initialization failed');
      }

      if (typeof handle.setTheme === 'function') {
        handle.setTheme(theme);
      }
      if (typeof handle.triggerAnimation === 'function') {
        handle.triggerAnimation(animation);
      }

      renderer = handle;
      state = 'ready';
      renderMode = '3d';
      fallbackReason = null;

      emitChange();
      return snapshot();
    } catch (err) {
      await disposeRenderer(handle);
      if (disposed) return snapshot();
      return enterFallback(err instanceof Error ? err.message : String(err));
    }
  };

  return {
    get stage() {
      return stage;
    },

    load(loadOpts = {}) {
      if (disposed) {
        return Promise.resolve(snapshot());
      }
      const force = Boolean(loadOpts && loadOpts.force);
      if (inFlightLoad) {
        return inFlightLoad;
      }
      if (!force && (state === 'ready' || state === 'fallback')) {
        return Promise.resolve(snapshot());
      }
      inFlightLoad = performLoad().finally(() => {
        inFlightLoad = null;
      });
      return inFlightLoad;
    },

    triggerAnimation(name) {
      if (!VALID_ANIMATIONS.has(name)) {
        throw new TypeError(`Invalid stage animation: ${String(name)}`);
      }
      animation = name;
      if (!disposed) {
        if (state === 'ready' && renderer && typeof renderer.triggerAnimation === 'function') {
          renderer.triggerAnimation(name);
        } else if (state === 'fallback') {
          renderFallbackSurface();
        }
        emitChange();
      }
      return snapshot();
    },

    setTheme(nextTheme) {
      if (!VALID_THEMES.has(nextTheme)) {
        throw new TypeError(`Invalid stage theme: ${String(nextTheme)}`);
      }
      theme = nextTheme;
      if (!disposed) {
        if (state === 'ready' && renderer && typeof renderer.setTheme === 'function') {
          renderer.setTheme(nextTheme);
        } else if (state === 'fallback') {
          renderFallbackSurface();
        }
        emitChange();
      }
      return snapshot();
    },

    snapshot,

    async dispose() {
      if (disposed) return snapshot();
      disposed = true;
      const activeRenderer = renderer;
      renderer = null;
      await disposeRenderer(activeRenderer);
      emitChange();
      return snapshot();
    },
  };
}

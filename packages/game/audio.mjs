// SPDX-License-Identifier: Apache-2.0
// Pure W3C WebAudio procedural sound-effects synthesizer (zero external assets, mute and headless safe).

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_CLIP_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const PROCEDURAL_ALIASES = new Map([
  ['click', 'click'],
  ['quest', 'questComplete'],
  ['questComplete', 'questComplete'],
  ['boss', 'bossCleared'],
  ['bossCleared', 'bossCleared'],
  ['shield', 'shieldBlocked'],
  ['shieldHit', 'shieldBlocked'],
  ['shieldBlocked', 'shieldBlocked'],
  ['levelUp', 'levelUp'],
  ['victory', 'levelUp'],
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertNoUnsafeKeys(obj, label) {
  for (const key of Object.keys(obj)) {
    if (UNSAFE_KEYS.has(key)) {
      throw new TypeError(`${label} contains forbidden property "${key}"`);
    }
  }
}

function assertSafeClipUrl(rawUrl, cueId) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new TypeError(`Audio clip "${cueId}" URL must be a non-empty string`);
  }
  const value = rawUrl.trim();
  if (/[\u0000-\u001f\u007f\\]/.test(value)) {
    throw new TypeError(`Audio clip "${cueId}" URL contains unsafe characters`);
  }
  if (value.startsWith('//') || UNSAFE_CLIP_SCHEME_RE.test(value)) {
    throw new TypeError(`Audio clip "${cueId}" URL must be same-origin relative (external/data/javascript URIs rejected)`);
  }
  const pathPart = value.split(/[?#]/, 1)[0];
  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    throw new TypeError(`Audio clip "${cueId}" URL contains malformed percent-encoding`);
  }
  if (decoded.includes('\\')) {
    throw new TypeError(`Audio clip "${cueId}" URL must not contain backslashes`);
  }
  if (decoded.split('/').some((seg) => seg === '..')) {
    throw new TypeError(`Audio clip "${cueId}" URL must not contain ".." path traversal`);
  }
  return value;
}

function setAudioParam(param, value, atTime) {
  if (!param) return;
  if (typeof param.setValueAtTime === 'function') {
    param.setValueAtTime(value, atTime);
  }
  if ('value' in param) {
    try {
      param.value = value;
    } catch {
      // Some WebAudio mocks expose read-only or method-only AudioParams.
    }
  }
}

const PRESETS = Object.freeze({
  click: Object.freeze([
    Object.freeze({ type: 'triangle', freq: 880, endFreq: 440, delay: 0, duration: 0.035, gain: 0.07 }),
  ]),
  questComplete: Object.freeze([
    Object.freeze({ type: 'triangle', freq: 523.25, delay: 0, duration: 0.09, gain: 0.09 }),
    Object.freeze({ type: 'triangle', freq: 659.25, delay: 0.075, duration: 0.14, gain: 0.1 }),
  ]),
  bossCleared: Object.freeze([
    Object.freeze({ type: 'triangle', freq: 523.25, delay: 0, duration: 0.1, gain: 0.1 }),
    Object.freeze({ type: 'triangle', freq: 783.99, delay: 0.085, duration: 0.11, gain: 0.11 }),
    Object.freeze({ type: 'sine', freq: 1046.5, delay: 0.175, duration: 0.22, gain: 0.12 }),
  ]),
  shieldBlocked: Object.freeze([
    Object.freeze({ type: 'sawtooth', freq: 210, endFreq: 130, delay: 0, duration: 0.14, gain: 0.08 }),
  ]),
  levelUp: Object.freeze([
    Object.freeze({ type: 'sine', freq: 523.25, delay: 0, duration: 0.08, gain: 0.09 }),
    Object.freeze({ type: 'sine', freq: 659.25, delay: 0.07, duration: 0.08, gain: 0.09 }),
    Object.freeze({ type: 'sine', freq: 783.99, delay: 0.14, duration: 0.09, gain: 0.1 }),
    Object.freeze({ type: 'triangle', freq: 1046.5, delay: 0.21, duration: 0.24, gain: 0.12 }),
  ]),
});

function defaultAudioContextFactory() {
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  return new Ctor();
}

function scheduleRamp(param, value, atTime) {
  if (!param) return;
  if (typeof param.exponentialRampToValueAtTime === 'function' && value > 0) {
    param.exponentialRampToValueAtTime(value, atTime);
  } else if (typeof param.linearRampToValueAtTime === 'function') {
    param.linearRampToValueAtTime(value, atTime);
  } else if (typeof param.setValueAtTime === 'function') {
    param.setValueAtTime(value, atTime);
  }
}

/**
 * Creates a procedural WebAudio sound-effects player with mute and headless no-op safety.
 */
export function createProceduralSfx(options = {}) {
  if (options !== undefined && !isPlainObject(options)) {
    throw new TypeError('createProceduralSfx expects an options object');
  }
  if (
    options.audioContextFactory !== undefined
    && options.audioContextFactory !== null
    && typeof options.audioContextFactory !== 'function'
  ) {
    throw new TypeError('audioContextFactory must be a function');
  }

  let muted = Boolean(options.muted);
  let closed = false;
  let ctx = null;

  const factory = options.audioContextFactory ?? defaultAudioContextFactory;
  const destinationNode = options.destinationNode ?? null;
  const destinationResolver = typeof options.destinationResolver === 'function'
    ? options.destinationResolver
    : null;
  const ownsAudioContext = options.ownsAudioContext !== false;

  const resolveContext = () => {
    if (muted || closed) return null;
    if (!ctx) {
      try {
        ctx = factory();
      } catch {
        ctx = null;
        return null;
      }
      if (!ctx || typeof ctx.createOscillator !== 'function' || typeof ctx.createGain !== 'function') {
        ctx = null;
        return null;
      }
    }
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      Promise.resolve(ctx.resume()).catch(() => {});
    }
    return ctx;
  };

  const playPreset = (name, playOpts = {}) => {
    const audioCtx = resolveContext();
    if (!audioCtx) return false;

    const steps = PRESETS[name];
    const baseTime = Number.isFinite(audioCtx.currentTime) ? audioCtx.currentTime : 0;
    const resolvedDest = playOpts.destinationNode
      ?? (destinationResolver ? destinationResolver(playOpts) : null)
      ?? destinationNode
      ?? audioCtx.destination;
    const cueGain = playOpts.gain === undefined ? 1 : clampGain(Number(playOpts.gain));
    let outputNode = resolvedDest;

    if (cueGain < 1 && resolvedDest) {
      const cueGainNode = audioCtx.createGain();
      setAudioParam(cueGainNode.gain, cueGain, baseTime);
      if (typeof cueGainNode.connect === 'function') {
        cueGainNode.connect(resolvedDest);
      }
      outputNode = cueGainNode;
    }

    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const osc = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      const startTime = baseTime + step.delay;
      const attackEnd = startTime + Math.min(0.015, step.duration * 0.25);
      const endTime = startTime + step.duration;

      osc.type = step.type;
      if (osc.frequency && typeof osc.frequency.setValueAtTime === 'function') {
        osc.frequency.setValueAtTime(step.freq, startTime);
        if (Number.isFinite(step.endFreq) && step.endFreq > 0) {
          scheduleRamp(osc.frequency, step.endFreq, endTime);
        }
      }

      if (gainNode.gain && typeof gainNode.gain.setValueAtTime === 'function') {
        gainNode.gain.setValueAtTime(0.0001, startTime);
        scheduleRamp(gainNode.gain, step.gain, attackEnd);
        scheduleRamp(gainNode.gain, 0.0001, endTime);
      }

      osc.connect(gainNode);
      if (outputNode) {
        gainNode.connect(outputNode);
      }
      if (i === steps.length - 1 && typeof playOpts.onEnded === 'function') {
        osc.onended = playOpts.onEnded;
      }
      osc.start(startTime);
      osc.stop(endTime + 0.01);
    }
    return true;
  };

  return {
    questComplete(playOpts) {
      return playPreset('questComplete', playOpts);
    },
    bossCleared(playOpts) {
      return playPreset('bossCleared', playOpts);
    },
    shieldBlocked(playOpts) {
      return playPreset('shieldBlocked', playOpts);
    },
    levelUp(playOpts) {
      return playPreset('levelUp', playOpts);
    },
    click(playOpts) {
      return playPreset('click', playOpts);
    },
    setMuted(next) {
      muted = Boolean(next);
      return muted;
    },
    isMuted() {
      return muted;
    },
    async close() {
      closed = true;
      const active = ctx;
      ctx = null;
      if (ownsAudioContext && active && typeof active.close === 'function') {
        await active.close();
      }
    },
  };
}

function clampGain(value) {
  return Math.min(1, Math.max(0, value));
}

function isVoiceCueId(cueId, voiceCuesSet) {
  if (voiceCuesSet && voiceCuesSet.has(cueId)) return true;
  return cueId === 'voice'
    || cueId.startsWith('voice:')
    || cueId.startsWith('voice_')
    || cueId.startsWith('voice-');
}

/**
 * Creates a WebAudio voice + SFX asset audio bus with same-origin URL enforcement,
 * voice-over-SFX ducking, master gain, and automatic fallback to createProceduralSfx.
 */
export function createGameAudioBus(options = {}) {
  if (options !== undefined && !isPlainObject(options)) {
    throw new TypeError('createGameAudioBus expects an options object');
  }
  assertNoUnsafeKeys(options, 'createGameAudioBus options');

  if (
    options.audioContextFactory !== undefined
    && options.audioContextFactory !== null
    && typeof options.audioContextFactory !== 'function'
  ) {
    throw new TypeError('audioContextFactory must be a function');
  }
  if (
    options.fetchImpl !== undefined
    && options.fetchImpl !== null
    && typeof options.fetchImpl !== 'function'
  ) {
    throw new TypeError('fetchImpl must be a function');
  }

  let muted = Boolean(options.muted);
  let masterGain = options.masterGain === undefined ? 1 : Number(options.masterGain);
  if (!Number.isFinite(masterGain) || masterGain < 0) {
    throw new TypeError('masterGain must be a non-negative finite number');
  }
  masterGain = clampGain(masterGain);

  let duckGain = options.duckGain === undefined ? 0.25 : Number(options.duckGain);
  if (!Number.isFinite(duckGain) || duckGain < 0) {
    throw new TypeError('duckGain must be a non-negative finite number');
  }
  duckGain = clampGain(duckGain);

  const voiceCuesSet = Array.isArray(options.voiceCues) || options.voiceCues instanceof Set
    ? new Set(options.voiceCues)
    : null;

  const clips = new Map();
  if (options.clips !== undefined) {
    if (!isPlainObject(options.clips)) {
      throw new TypeError('clips must be a plain object mapping cueId to relative URL or clip config');
    }
    assertNoUnsafeKeys(options.clips, 'clips');
    for (const [cueId, spec] of Object.entries(options.clips)) {
      if (!cueId.trim() || UNSAFE_KEYS.has(cueId)) {
        throw new TypeError(`Invalid audio cueId: "${cueId}"`);
      }
      if (typeof spec === 'string') {
        clips.set(cueId, {
          url: assertSafeClipUrl(spec, cueId),
          channel: isVoiceCueId(cueId, voiceCuesSet) ? 'voice' : 'sfx',
          gain: 1,
        });
      } else if (isPlainObject(spec)) {
        assertNoUnsafeKeys(spec, `clips.${cueId}`);
        const channel = spec.channel ?? (isVoiceCueId(cueId, voiceCuesSet) ? 'voice' : 'sfx');
        if (channel !== 'sfx' && channel !== 'voice') {
          throw new TypeError(`clips.${cueId}.channel must be "sfx" or "voice"`);
        }
        const gain = spec.gain === undefined ? 1 : Number(spec.gain);
        if (!Number.isFinite(gain) || gain < 0) {
          throw new TypeError(`clips.${cueId}.gain must be a non-negative finite number`);
        }
        clips.set(cueId, {
          url: assertSafeClipUrl(spec.url, cueId),
          channel,
          gain: clampGain(gain),
        });
      } else {
        throw new TypeError(`clips.${cueId} must be a URL string or plain config object`);
      }
    }
  }

  let closed = false;
  let unlocked = false;
  let ctx = null;
  let masterGainNode = null;
  let sfxGainNode = null;
  let voiceGainNode = null;
  let activeVoiceCount = 0;
  let lastCue = null;
  let lastMode = null;

  const decodedBuffers = new Map();
  const inFlightLoads = new Map();
  const failedLoads = new Set();

  const factory = options.audioContextFactory ?? defaultAudioContextFactory;
  const fetchFn = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);

  const syncGainNodes = () => {
    if (!ctx) return;
    const now = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
    if (masterGainNode?.gain) {
      setAudioParam(masterGainNode.gain, muted ? 0 : masterGain, now);
    }
    if (sfxGainNode?.gain) {
      setAudioParam(sfxGainNode.gain, activeVoiceCount > 0 ? duckGain : 1, now);
    }
    if (voiceGainNode?.gain) {
      setAudioParam(voiceGainNode.gain, 1, now);
    }
  };

  const resolveContext = ({ allowMuted = false } = {}) => {
    if (closed) return null;
    if (muted && !allowMuted) return null;
    if (!ctx) {
      try {
        ctx = factory();
      } catch {
        ctx = null;
        return null;
      }
      if (!ctx || typeof ctx.createGain !== 'function') {
        ctx = null;
        return null;
      }
      try {
        masterGainNode = ctx.createGain();
        sfxGainNode = ctx.createGain();
        voiceGainNode = ctx.createGain();
        if (ctx.destination && typeof masterGainNode.connect === 'function') {
          masterGainNode.connect(ctx.destination);
        }
        if (typeof sfxGainNode.connect === 'function') {
          sfxGainNode.connect(masterGainNode);
        }
        if (typeof voiceGainNode.connect === 'function') {
          voiceGainNode.connect(masterGainNode);
        }
      } catch {
        masterGainNode = null;
        sfxGainNode = null;
        voiceGainNode = null;
      }
      syncGainNodes();
    }
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      Promise.resolve(ctx.resume()).catch(() => {});
    }
    return ctx;
  };

  const procedural = createProceduralSfx({
    muted,
    ownsAudioContext: false,
    audioContextFactory: () => resolveContext(),
    destinationResolver: (playOpts) => {
      if (!ctx) return null;
      return playOpts?.channel === 'voice'
        ? (voiceGainNode ?? masterGainNode ?? ctx.destination)
        : (sfxGainNode ?? masterGainNode ?? ctx.destination);
    },
  });

  const loadClip = async (cueId) => {
    if (closed || !clips.has(cueId)) return null;
    if (decodedBuffers.has(cueId)) return decodedBuffers.get(cueId);
    if (failedLoads.has(cueId)) return null;
    if (inFlightLoads.has(cueId)) return inFlightLoads.get(cueId);

    const clip = clips.get(cueId);
    const loadPromise = (async () => {
      if (typeof fetchFn !== 'function') {
        failedLoads.add(cueId);
        return null;
      }
      const audioCtx = resolveContext({ allowMuted: true });
      if (!audioCtx || typeof audioCtx.decodeAudioData !== 'function') {
        return null;
      }
      try {
        const targetUrl = options.baseUrl ? new URL(clip.url, options.baseUrl).href : clip.url;
        if (options.baseUrl && new URL(targetUrl).origin !== new URL(options.baseUrl).origin) {
          throw new TypeError(`Audio clip "${cueId}" crossed origin boundary`);
        }
        const res = await fetchFn(targetUrl);
        if (!res || (typeof res.ok === 'boolean' && !res.ok)) {
          failedLoads.add(cueId);
          return null;
        }
        const rawBytes = typeof res.arrayBuffer === 'function' ? await res.arrayBuffer() : res;
        if (closed) return null;
        const decoded = await audioCtx.decodeAudioData(rawBytes);
        if (closed) return null;
        if (!decoded) {
          failedLoads.add(cueId);
          return null;
        }
        decodedBuffers.set(cueId, decoded);
        return decoded;
      } catch {
        failedLoads.add(cueId);
        return null;
      }
    })().finally(() => {
      inFlightLoads.delete(cueId);
    });

    inFlightLoads.set(cueId, loadPromise);
    return loadPromise;
  };

  const beginVoiceDuck = () => {
    activeVoiceCount += 1;
    syncGainNodes();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      activeVoiceCount = Math.max(0, activeVoiceCount - 1);
      syncGainNodes();
    };
  };

  const playProceduralFallback = (cueId, opts = {}, channel = 'sfx', cueGainValue = 1) => {
    const presetName = PROCEDURAL_ALIASES.get(cueId)
      ?? (typeof opts.fallbackPreset === 'string' ? PROCEDURAL_ALIASES.get(opts.fallbackPreset) : undefined)
      ?? 'click';
    let endVoiceDuck = null;
    if (channel === 'voice') {
      endVoiceDuck = beginVoiceDuck();
    }
    const played = procedural[presetName]({
      channel,
      gain: cueGainValue,
      ...(endVoiceDuck ? { onEnded: endVoiceDuck } : {}),
    });
    if (!played && endVoiceDuck) {
      endVoiceDuck();
    }
    lastCue = cueId;
    lastMode = played ? 'procedural' : 'headless';
    return played;
  };

  if (options.preload === true && clips.size > 0) {
    Promise.resolve().then(() => preload()).catch(() => {});
  }

  async function preload(cueIds) {
    if (closed) return { loaded: [], failed: [] };
    const targets = Array.isArray(cueIds)
      ? cueIds.filter((id) => typeof id === 'string' && clips.has(id))
      : [...clips.keys()];
    const loaded = [];
    const failed = [];
    await Promise.all(targets.map(async (cueId) => {
      const buf = await loadClip(cueId);
      if (buf) {
        loaded.push(cueId);
      } else {
        failed.push(cueId);
      }
    }));
    return { loaded, failed };
  }

  return {
    async unlock() {
      if (closed) return false;
      const audioCtx = resolveContext({ allowMuted: true });
      if (!audioCtx) return false;
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        try {
          await audioCtx.resume();
        } catch {
          return false;
        }
      }
      unlocked = true;
      syncGainNodes();
      return true;
    },

    preload,

    async playCue(name, opts = {}) {
      if (typeof name !== 'string' || !name.trim()) {
        throw new TypeError('playCue requires a non-empty cue name');
      }
      if (opts !== undefined) {
        if (!isPlainObject(opts)) {
          throw new TypeError('playCue options must be a plain object');
        }
        assertNoUnsafeKeys(opts, 'playCue options');
      }
      const cueId = name.trim();
      if (closed || muted) {
        lastCue = cueId;
        lastMode = 'muted';
        return false;
      }

      const clip = clips.get(cueId);
      const channel = opts.channel ?? clip?.channel ?? (isVoiceCueId(cueId, voiceCuesSet) ? 'voice' : 'sfx');
      if (channel !== 'sfx' && channel !== 'voice') {
        throw new TypeError(`Invalid audio channel: ${String(channel)}`);
      }

      if (opts.gain !== undefined && (!Number.isFinite(opts.gain) || opts.gain < 0)) {
        throw new TypeError('gain must be a non-negative finite number');
      }
      const cueGainValue = opts.gain === undefined ? (clip?.gain ?? 1) : clampGain(Number(opts.gain));

      if (clip) {
        const audioCtx = resolveContext();
        const buffer = await loadClip(cueId);
        if (closed || muted) {
          lastCue = cueId;
          lastMode = 'muted';
          return false;
        }
        if (audioCtx && buffer && typeof audioCtx.createBufferSource === 'function') {
          const source = audioCtx.createBufferSource();
          source.buffer = buffer;
          const targetBus = channel === 'voice'
            ? (voiceGainNode ?? masterGainNode ?? audioCtx.destination)
            : (sfxGainNode ?? masterGainNode ?? audioCtx.destination);

          if (cueGainValue < 1 && typeof audioCtx.createGain === 'function') {
            const cueGainNode = audioCtx.createGain();
            const now = Number.isFinite(audioCtx.currentTime) ? audioCtx.currentTime : 0;
            setAudioParam(cueGainNode.gain, cueGainValue, now);
            source.connect(cueGainNode);
            if (targetBus) cueGainNode.connect(targetBus);
          } else if (targetBus) {
            source.connect(targetBus);
          }

          if (channel === 'voice') {
            const endVoiceDuck = beginVoiceDuck();
            const prevOnEnded = typeof source.onended === 'function' ? source.onended : null;
            source.onended = () => {
              endVoiceDuck();
              if (prevOnEnded) prevOnEnded();
            };
          }

          source.start(0);
          lastCue = cueId;
          lastMode = 'clip';
          return true;
        }
      }

      if (closed || muted) {
        lastCue = cueId;
        lastMode = 'muted';
        return false;
      }
      return playProceduralFallback(cueId, opts, channel, cueGainValue);
    },

    setMuted(next) {
      muted = Boolean(next);
      procedural.setMuted(muted);
      syncGainNodes();
      return muted;
    },

    isMuted() {
      return muted;
    },

    setMasterGain(nextGain) {
      if (!Number.isFinite(nextGain) || nextGain < 0) {
        throw new TypeError('masterGain must be a non-negative finite number');
      }
      masterGain = clampGain(nextGain);
      syncGainNodes();
      return masterGain;
    },

    getMasterGain() {
      return masterGain;
    },

    snapshot() {
      return {
        muted,
        masterGain,
        duckGain,
        unlocked,
        closed,
        ducked: activeVoiceCount > 0,
        activeVoiceCount,
        configuredCues: [...clips.keys()],
        loadedCues: [...decodedBuffers.keys()],
        lastCue,
        lastMode,
      };
    },

    async close() {
      if (closed) return;
      closed = true;
      activeVoiceCount = 0;
      const activeCtx = ctx;
      ctx = null;
      masterGainNode = null;
      sfxGainNode = null;
      voiceGainNode = null;
      decodedBuffers.clear();
      inFlightLoads.clear();
      await procedural.close();
      if (activeCtx && typeof activeCtx.close === 'function') {
        await activeCtx.close();
      }
    },
  };
}

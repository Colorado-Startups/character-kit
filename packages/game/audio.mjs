// SPDX-License-Identifier: Apache-2.0
// Pure W3C WebAudio procedural sound-effects synthesizer (zero external assets, mute and headless safe).

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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

  const playPreset = (name) => {
    const audioCtx = resolveContext();
    if (!audioCtx) return false;

    const steps = PRESETS[name];
    const baseTime = Number.isFinite(audioCtx.currentTime) ? audioCtx.currentTime : 0;

    for (const step of steps) {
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
      if (audioCtx.destination) {
        gainNode.connect(audioCtx.destination);
      }
      osc.start(startTime);
      osc.stop(endTime + 0.01);
    }
    return true;
  };

  return {
    questComplete() {
      return playPreset('questComplete');
    },
    bossCleared() {
      return playPreset('bossCleared');
    },
    shieldBlocked() {
      return playPreset('shieldBlocked');
    },
    levelUp() {
      return playPreset('levelUp');
    },
    click() {
      return playPreset('click');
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
      if (active && typeof active.close === 'function') {
        await active.close();
      }
    },
  };
}

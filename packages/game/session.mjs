// SPDX-License-Identifier: Apache-2.0
// Unified headless game session combining quests, Boss Audit shields, stage controller, and JSON hydration.

import { createQuestEngine, levelFromXp } from '../app/quests.mjs';
import { createBossAuditEngine } from './bosses.mjs';
import { createStageController } from './stage.mjs';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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

function validateStageState(rawStage) {
  if (!isPlainObject(rawStage)) {
    throw new TypeError('stage must be a plain object');
  }
  assertNoUnsafeKeys(rawStage, 'stage');
  if (rawStage.mode !== undefined && rawStage.mode !== 'sample' && rawStage.mode !== 'live') {
    throw new TypeError(`Invalid stage.mode: ${String(rawStage.mode)}`);
  }
  if (rawStage.muted !== undefined && typeof rawStage.muted !== 'boolean') {
    throw new TypeError('stage.muted must be a boolean');
  }
  if (rawStage.motionPaused !== undefined && typeof rawStage.motionPaused !== 'boolean') {
    throw new TypeError('stage.motionPaused must be a boolean');
  }
  if (rawStage.cameraAngleDeg !== undefined && !Number.isFinite(rawStage.cameraAngleDeg)) {
    throw new TypeError('stage.cameraAngleDeg must be a finite number');
  }
  if (rawStage.cameraZoom !== undefined && !Number.isFinite(rawStage.cameraZoom)) {
    throw new TypeError('stage.cameraZoom must be a finite number');
  }
  if (rawStage.cameraPitchDeg !== undefined && !Number.isFinite(rawStage.cameraPitchDeg)) {
    throw new TypeError('stage.cameraPitchDeg must be a finite number');
  }
  if (rawStage.glbReport !== undefined && rawStage.glbReport !== null && !isPlainObject(rawStage.glbReport)) {
    throw new TypeError('stage.glbReport must be null or a plain object');
  }
  return rawStage;
}

function validateCompletedMap(completed) {
  if (!isPlainObject(completed)) {
    throw new TypeError('quests.completed must be a plain object');
  }
  assertNoUnsafeKeys(completed, 'quests.completed');
  const clean = {};
  for (const [questId, entry] of Object.entries(completed)) {
    if (!isPlainObject(entry)) {
      throw new TypeError(`Quest "${questId}" entry must be a plain object`);
    }
    assertNoUnsafeKeys(entry, `quests.completed.${questId}`);
    if (typeof entry.evidence !== 'string' || !entry.evidence.trim()) {
      throw new TypeError(`Quest "${questId}" entry requires non-empty evidence`);
    }
    if (entry.completedAt !== undefined && (typeof entry.completedAt !== 'string' || !entry.completedAt.trim())) {
      throw new TypeError(`Quest "${questId}" completedAt must be a non-empty string`);
    }
    clean[questId] = {
      evidence: entry.evidence.trim(),
      ...(entry.completedAt !== undefined ? { completedAt: entry.completedAt.trim() } : {}),
    };
  }
  return clean;
}

function validateShieldsMap(shields) {
  if (!isPlainObject(shields)) {
    throw new TypeError('bosses.shields must be a plain object');
  }
  assertNoUnsafeKeys(shields, 'bosses.shields');
  const clean = {};
  for (const [bossId, entry] of Object.entries(shields)) {
    if (!isPlainObject(entry)) {
      throw new TypeError(`Boss "${bossId}" entry must be a plain object`);
    }
    assertNoUnsafeKeys(entry, `bosses.shields.${bossId}`);
    if (entry.status !== 'pending' && entry.status !== 'defeated' && entry.status !== 'failed') {
      throw new TypeError(`Boss "${bossId}" has invalid status: ${String(entry.status)}`);
    }
    if (entry.status === 'defeated' || entry.status === 'failed') {
      if (typeof entry.evidence !== 'string' || !entry.evidence.trim()) {
        throw new TypeError(`Boss "${bossId}" requires non-empty evidence`);
      }
    }
    if (entry.auditedAt !== undefined && entry.auditedAt !== null && typeof entry.auditedAt !== 'string') {
      throw new TypeError(`Boss "${bossId}" auditedAt must be a string or null`);
    }
    if (entry.details !== undefined && !isPlainObject(entry.details)) {
      throw new TypeError(`Boss "${bossId}" details must be a plain object`);
    }
    if (entry.status === 'defeated' || entry.status === 'failed') {
      clean[bossId] = {
        status: entry.status,
        evidence: entry.evidence.trim(),
        ...(entry.auditedAt ? { auditedAt: entry.auditedAt } : {}),
        ...(entry.details ? { details: { ...entry.details } } : {}),
      };
    }
  }
  return clean;
}

function parseSessionState(raw, defaultXpPerLevel, baseStage) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new TypeError('Malformed session JSON');
    }
  }
  if (!isPlainObject(parsed)) {
    throw new TypeError('Session state must be a plain object or valid JSON string');
  }
  assertNoUnsafeKeys(parsed, 'session');

  if (parsed.version !== undefined && parsed.version !== 1) {
    throw new TypeError(`Unsupported session version: ${String(parsed.version)}`);
  }

  const xpPerLevel = parsed.xpPerLevel ?? defaultXpPerLevel;
  if (!Number.isFinite(xpPerLevel) || xpPerLevel <= 0) {
    throw new TypeError('xpPerLevel must be a positive number');
  }

  let questsRaw = {};
  if (parsed.quests !== undefined) {
    if (!isPlainObject(parsed.quests)) {
      throw new TypeError('session.quests must be a plain object');
    }
    assertNoUnsafeKeys(parsed.quests, 'session.quests');
    if (parsed.quests.demoMode !== undefined && typeof parsed.quests.demoMode !== 'boolean') {
      throw new TypeError('quests.demoMode must be a boolean');
    }
    if (parsed.quests.muted !== undefined && typeof parsed.quests.muted !== 'boolean') {
      throw new TypeError('quests.muted must be a boolean');
    }
    questsRaw = {
      ...(parsed.quests.demoMode !== undefined ? { demoMode: parsed.quests.demoMode } : {}),
      ...(parsed.quests.muted !== undefined ? { muted: parsed.quests.muted } : {}),
      ...(parsed.quests.completed !== undefined ? { completed: validateCompletedMap(parsed.quests.completed) } : {}),
    };
  }
  if (parsed.completed !== undefined) {
    questsRaw.completed = validateCompletedMap(parsed.completed);
  }
  if (parsed.demoMode !== undefined) {
    if (typeof parsed.demoMode !== 'boolean') {
      throw new TypeError('demoMode must be a boolean');
    }
    questsRaw.demoMode = parsed.demoMode;
  }
  if (parsed.muted !== undefined) {
    if (typeof parsed.muted !== 'boolean') {
      throw new TypeError('muted must be a boolean');
    }
    questsRaw.muted = parsed.muted;
  }

  let bossesRaw = {};
  if (parsed.bosses !== undefined) {
    if (!isPlainObject(parsed.bosses)) {
      throw new TypeError('session.bosses must be a plain object');
    }
    assertNoUnsafeKeys(parsed.bosses, 'session.bosses');
    if (parsed.bosses.shields !== undefined) {
      bossesRaw.shields = validateShieldsMap(parsed.bosses.shields);
    }
  }
  if (parsed.shields !== undefined) {
    bossesRaw.shields = validateShieldsMap(parsed.shields);
  }

  const stageOverrides = parsed.stage !== undefined ? validateStageState(parsed.stage) : {};
  const mergedStage = { ...baseStage, ...stageOverrides };
  if (stageOverrides.mode === undefined && typeof questsRaw.demoMode === 'boolean' && baseStage.mode === undefined) {
    mergedStage.mode = questsRaw.demoMode ? 'sample' : 'live';
  }
  if (stageOverrides.muted === undefined && typeof questsRaw.muted === 'boolean' && baseStage.muted === undefined) {
    mergedStage.muted = questsRaw.muted;
  }

  return {
    xpPerLevel,
    quests: questsRaw,
    bosses: bossesRaw,
    stage: mergedStage,
  };
}

/**
 * Creates a unified headless game session combining quests, Boss Audit shields, stage controls, and JSON hydration.
 */
export function createGameSession(options = {}) {
  if (options !== undefined && !isPlainObject(options)) {
    throw new TypeError('createGameSession expects an options object');
  }

  const questDefs = options.quests ?? [];
  const bossDefs = options.bosses ?? [];
  const baseStage = options.stage === undefined ? {} : validateStageState(options.stage);
  const defaultXpPerLevel = options.xpPerLevel ?? 100;
  if (!Number.isFinite(defaultXpPerLevel) || defaultXpPerLevel <= 0) {
    throw new TypeError('xpPerLevel must be a positive number');
  }

  // Reject reserved prototype keys on quest/boss definitions so definition, snapshot, and hydration IDs align.
  if (Array.isArray(questDefs)) {
    for (const def of questDefs) {
      const id = typeof def?.id === 'string' ? def.id.trim() : '';
      if (UNSAFE_KEYS.has(id)) {
        throw new TypeError(`Quest id "${id}" is reserved`);
      }
    }
  }
  if (Array.isArray(bossDefs)) {
    for (const def of bossDefs) {
      const id = typeof def?.id === 'string' ? def.id.trim() : '';
      if (UNSAFE_KEYS.has(id)) {
        throw new TypeError(`Boss id "${id}" is reserved`);
      }
    }
  }

  // Capture normalized quest metadata.
  const normalizedQuestDefs = Array.isArray(questDefs)
    ? questDefs.map((def) => ({
        id: typeof def?.id === 'string' ? def.id.trim() : '',
        title: typeof def?.title === 'string' && def.title.trim()
          ? def.title.trim()
          : (typeof def?.id === 'string' ? def.id.trim() : ''),
        xp: Number(def?.xp ?? 0),
      }))
    : [];

  function buildEngines(stateInput) {
    const parsed = stateInput === undefined
      ? {
          xpPerLevel: defaultXpPerLevel,
          quests: {},
          bosses: {},
          stage: { ...baseStage },
        }
      : parseSessionState(stateInput, defaultXpPerLevel, baseStage);

    const stageController = createStageController(parsed.stage);
    const stageSnap = stageController.snapshot();

    const questEngine = createQuestEngine(questDefs, {
      xpPerLevel: parsed.xpPerLevel,
      demoMode: stageSnap.mode === 'sample',
      muted: stageSnap.muted,
      completed: parsed.quests.completed || {},
    });

    const bossEngine = createBossAuditEngine(bossDefs, {
      xpPerLevel: parsed.xpPerLevel,
      shields: parsed.bosses.shields || {},
    });

    return {
      xpPerLevel: parsed.xpPerLevel,
      questEngine,
      bossEngine,
      stageController,
    };
  }

  let active = buildEngines(options.initialState);

  const combinedSnapshot = () => {
    const q = active.questEngine.snapshot();
    const b = active.bossEngine.snapshot();
    const s = active.stageController.snapshot();
    const xp = q.xp + b.xp;
    const level = levelFromXp(xp, active.xpPerLevel);
    return {
      mode: s.mode,
      muted: s.muted,
      xp,
      level,
      xpPerLevel: active.xpPerLevel,
      questDefinitions: normalizedQuestDefs.map((d) => ({ ...d })),
      quests: q,
      bosses: b,
      stage: s,
    };
  };

  const session = {
    get quests() {
      return active.questEngine;
    },
    get bosses() {
      return active.bossEngine;
    },
    get stage() {
      return active.stageController;
    },

    completeQuest(id, evidence, completedAt) {
      const res = active.questEngine.completeQuest(id, evidence, completedAt);
      const bossXp = active.bossEngine.snapshot().xp;
      const xp = res.xp + bossXp;
      return {
        questId: res.questId,
        newlyCompleted: res.newlyCompleted,
        xp,
        level: levelFromXp(xp, active.xpPerLevel),
        questXp: res.xp,
        bossXp,
      };
    },

    recordBossAudit(id, result) {
      const res = active.bossEngine.recordAudit(id, result);
      const questXp = active.questEngine.snapshot().xp;
      const xp = questXp + res.xp;
      return {
        id: res.id,
        status: res.status,
        newlyDefeated: res.newlyDefeated,
        xp,
        level: levelFromXp(xp, active.xpPerLevel),
        questXp,
        bossXp: res.xp,
      };
    },

    toggleSampleMode(next) {
      let nextMode;
      if (next === undefined) {
        nextMode = active.stageController.snapshot().mode === 'sample' ? 'live' : 'sample';
      } else if (typeof next === 'boolean') {
        nextMode = next ? 'sample' : 'live';
      } else if (next === 'sample' || next === 'live') {
        nextMode = next;
      } else {
        throw new TypeError(`Invalid sample mode argument: ${String(next)}`);
      }
      active.stageController.setMode(nextMode);
      active.questEngine.setDemoMode(nextMode === 'sample');
      return nextMode;
    },

    setMuted(next) {
      const muted = active.stageController.setMuted(next);
      active.questEngine.setMuted(muted);
      return muted;
    },

    toggleMuted() {
      const muted = active.stageController.toggleMuted();
      active.questEngine.setMuted(muted);
      return muted;
    },

    setMotionPaused(next) {
      return active.stageController.setMotionPaused(next);
    },

    toggleMotion() {
      return active.stageController.toggleMotion();
    },

    setCameraAngle(deg) {
      return active.stageController.setCameraAngle(deg);
    },

    setCameraZoom(zoom) {
      return active.stageController.setCameraZoom(zoom);
    },

    setCameraPitch(deg) {
      return active.stageController.setCameraPitch(deg);
    },

    applyPreset(preset) {
      return active.stageController.applyPreset(preset);
    },

    attachGlbReport(report) {
      return active.stageController.attachGlbReport(report);
    },

    snapshot: combinedSnapshot,

    toJSON() {
      const q = active.questEngine.snapshot();
      const b = active.bossEngine.snapshot();
      const s = active.stageController.snapshot();
      const shields = {};
      for (const entry of b.shields) {
        if (entry.status === 'defeated' || entry.status === 'failed') {
          shields[entry.id] = {
            status: entry.status,
            evidence: entry.evidence,
            auditedAt: entry.auditedAt,
            details: { ...entry.details },
          };
        }
      }
      return {
        version: 1,
        xpPerLevel: active.xpPerLevel,
        quests: {
          completed: q.completed,
        },
        bosses: {
          shields,
        },
        stage: s,
      };
    },

    fromJSON(raw) {
      const next = buildEngines(raw);
      active = next;
      return session;
    },
  };

  return session;
}

createGameSession.fromJSON = function hydrateGameSession(raw, options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('createGameSession.fromJSON expects an options object');
  }
  return createGameSession({ ...options, initialState: raw });
};

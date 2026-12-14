// SPDX-License-Identifier: Apache-2.0
// Headless quest, XP, sample/demo mode, and mute state engine (Q1: zero art/copy/themes).

export function levelFromXp(xp, xpPerLevel = 100) {
  if (!Number.isFinite(xp) || xp < 0) return 1;
  if (!Number.isFinite(xpPerLevel) || xpPerLevel <= 0) {
    throw new TypeError('xpPerLevel must be a positive number');
  }
  return Math.floor(xp / xpPerLevel) + 1;
}

export function createQuestEngine(definitions, initialState = {}) {
  if (!Array.isArray(definitions)) {
    throw new TypeError('createQuestEngine expects an array of quest definitions');
  }
  const byId = new Map();
  for (const def of definitions) {
    if (!def || typeof def.id !== 'string' || !def.id.trim()) {
      throw new TypeError('Each quest requires a non-empty string id');
    }
    const id = def.id.trim();
    if (byId.has(id)) {
      throw new TypeError(`Duplicate quest id: ${id}`);
    }
    const xp = Number(def.xp ?? 0);
    if (!Number.isFinite(xp) || xp < 0) {
      throw new TypeError(`Quest ${id} xp must be a non-negative finite number`);
    }
    byId.set(id, { id, xp });
  }

  const xpPerLevel = initialState.xpPerLevel ?? 100;
  let demoMode = Boolean(initialState.demoMode);
  let muted = Boolean(initialState.muted);
  const completed = new Map();

  if (initialState.completed && typeof initialState.completed === 'object') {
    for (const [questId, entry] of Object.entries(initialState.completed)) {
      if (byId.has(questId) && entry && typeof entry === 'object' && typeof entry.evidence === 'string' && entry.evidence.trim()) {
        completed.set(questId, {
          questId,
          completedAt: String(entry.completedAt || new Date(0).toISOString()),
          evidence: entry.evidence.trim(),
        });
      }
    }
  }

  const totalXp = () => {
    let sum = 0;
    for (const id of completed.keys()) {
      sum += byId.get(id)?.xp ?? 0;
    }
    return sum;
  };

  return {
    completeQuest(id, evidence, completedAt = new Date().toISOString()) {
      const def = byId.get(id);
      if (!def) {
        throw new TypeError(`Unknown quest id: ${id}`);
      }
      if (typeof evidence !== 'string' || !evidence.trim()) {
        throw new TypeError(`Quest ${id} requires non-empty verified result evidence`);
      }
      const alreadyDone = completed.has(id);
      if (!alreadyDone) {
        completed.set(id, {
          questId: id,
          completedAt: String(completedAt),
          evidence: evidence.trim(),
        });
      }
      const xp = totalXp();
      return {
        questId: id,
        newlyCompleted: !alreadyDone,
        xp,
        level: levelFromXp(xp, xpPerLevel),
      };
    },
    isCompleted(id) {
      return completed.has(id);
    },
    setDemoMode(next) {
      demoMode = Boolean(next);
      return demoMode;
    },
    setMuted(next) {
      muted = Boolean(next);
      return muted;
    },
    snapshot() {
      const xp = totalXp();
      const record = {};
      for (const [k, v] of completed.entries()) {
        record[k] = { ...v };
      }
      return {
        demoMode,
        muted,
        xp,
        level: levelFromXp(xp, xpPerLevel),
        completedCount: completed.size,
        totalQuests: byId.size,
        completed: record,
      };
    },
  };
}

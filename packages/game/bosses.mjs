// SPDX-License-Identifier: Apache-2.0
// Headless Boss Audit Shield engine for character app verification gates.

import { levelFromXp } from '../app/quests.mjs';

export const DEFAULT_SHIELD_CATEGORIES = Object.freeze([
  'secrets-csp',
  'bundle-budget',
  'free-edge',
  'glb-budget',
  'mcp-conformance',
  'policy-naming',
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Creates a deterministic Boss Audit Shield engine.
 * A boss shield is defeated only by an explicit `passed: true` audit result with non-empty evidence.
 */
export function createBossAuditEngine(definitions, initialState = {}) {
  if (!Array.isArray(definitions)) {
    throw new TypeError('createBossAuditEngine expects an array of boss definitions');
  }

  const byId = new Map();
  const order = [];
  for (const def of definitions) {
    if (!def || typeof def.id !== 'string' || !def.id.trim()) {
      throw new TypeError('Each boss audit requires a non-empty string id');
    }
    const id = def.id.trim();
    if (byId.has(id)) {
      throw new TypeError(`Duplicate boss audit id: ${id}`);
    }
    if (typeof def.title !== 'string' || !def.title.trim()) {
      throw new TypeError(`Boss "${id}" requires a non-empty title`);
    }
    if (typeof def.shield !== 'string' || !def.shield.trim()) {
      throw new TypeError(`Boss "${id}" requires a non-empty shield label`);
    }
    const xp = Number(def.xp ?? 0);
    if (!Number.isFinite(xp) || xp < 0) {
      throw new TypeError(`Boss "${id}" xp must be a non-negative finite number`);
    }
    const category = typeof def.category === 'string' && def.category.trim()
      ? def.category.trim()
      : 'general';
    const rule = typeof def.rule === 'string' ? def.rule.trim() : '';

    byId.set(id, Object.freeze({
      id,
      title: def.title.trim(),
      shield: def.shield.trim(),
      category,
      xp,
      rule,
    }));
    order.push(id);
  }

  const xpPerLevel = initialState.xpPerLevel ?? 100;
  if (!Number.isFinite(xpPerLevel) || xpPerLevel <= 0) {
    throw new TypeError('xpPerLevel must be a positive number');
  }

  const state = new Map();
  if (isPlainObject(initialState.shields)) {
    for (const [id, entry] of Object.entries(initialState.shields)) {
      if (!byId.has(id) || !isPlainObject(entry)) continue;
      if (entry.status === 'defeated' && typeof entry.evidence === 'string' && entry.evidence.trim()) {
        state.set(id, {
          id,
          status: 'defeated',
          evidence: entry.evidence.trim(),
          auditedAt: String(entry.auditedAt || new Date(0).toISOString()),
          details: isPlainObject(entry.details) ? { ...entry.details } : {},
        });
      } else if (entry.status === 'failed' && typeof entry.evidence === 'string' && entry.evidence.trim()) {
        state.set(id, {
          id,
          status: 'failed',
          evidence: entry.evidence.trim(),
          auditedAt: String(entry.auditedAt || new Date(0).toISOString()),
          details: isPlainObject(entry.details) ? { ...entry.details } : {},
        });
      }
    }
  }

  const totalXp = () => {
    let sum = 0;
    for (const [id, entry] of state.entries()) {
      if (entry.status === 'defeated') {
        sum += byId.get(id)?.xp ?? 0;
      }
    }
    return sum;
  };

  return {
    recordAudit(id, result) {
      const def = byId.get(id);
      if (!def) {
        throw new TypeError(`Unknown boss audit id: ${id}`);
      }
      if (!isPlainObject(result) || typeof result.passed !== 'boolean') {
        throw new TypeError(`Boss "${id}" audit result must include boolean passed`);
      }
      if (typeof result.evidence !== 'string' || !result.evidence.trim()) {
        throw new TypeError(`Boss "${id}" audit result requires non-empty evidence`);
      }

      const prev = state.get(id);
      const auditedAt = String(result.auditedAt || new Date().toISOString());
      const details = isPlainObject(result.details) ? { ...result.details } : {};

      if (result.passed) {
        const newlyDefeated = prev?.status !== 'defeated';
        state.set(id, {
          id,
          status: 'defeated',
          evidence: result.evidence.trim(),
          auditedAt,
          details,
        });
        const xp = totalXp();
        return {
          id,
          status: 'defeated',
          newlyDefeated,
          xp,
          level: levelFromXp(xp, xpPerLevel),
        };
      }

      state.set(id, {
        id,
        status: 'failed',
        evidence: result.evidence.trim(),
        auditedAt,
        details,
      });
      const xp = totalXp();
      return {
        id,
        status: 'failed',
        newlyDefeated: false,
        xp,
        level: levelFromXp(xp, xpPerLevel),
      };
    },

    isDefeated(id) {
      return state.get(id)?.status === 'defeated';
    },

    allDefeated() {
      return order.length > 0 && order.every((id) => state.get(id)?.status === 'defeated');
    },

    snapshot() {
      const xp = totalXp();
      const shields = order.map((id) => {
        const def = byId.get(id);
        const rec = state.get(id);
        return {
          id: def.id,
          title: def.title,
          shield: def.shield,
          category: def.category,
          xp: def.xp,
          rule: def.rule,
          status: rec?.status || 'pending',
          evidence: rec?.evidence || null,
          auditedAt: rec?.auditedAt || null,
          details: rec ? { ...rec.details } : {},
        };
      });
      const defeatedCount = shields.filter((s) => s.status === 'defeated').length;
      return {
        xp,
        level: levelFromXp(xp, xpPerLevel),
        defeatedCount,
        totalBosses: order.length,
        allDefeated: order.length > 0 && defeatedCount === order.length,
        shields,
      };
    },
  };
}
